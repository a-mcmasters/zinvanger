import Dexie from 'dexie';
import type { EntityTable, Table } from 'dexie';
import type { DictionaryArchive } from '@project/common/term-dictionary/archive';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { DictionaryIndex, FrequencyEntry, TermEntry } from '@project/common/term-dictionary/format';
import type { TermRow, TermSource } from '@project/common/term-dictionary/lookup';

/** One imported revision of a dictionary. The `title` is its identity across revisions. */
export interface DictionaryRecord extends Omit<DictionaryIndex, 'sourceLanguage'> {
    readonly id: number;
    readonly sourceLanguage: string;
    /** `staging` is importing, or was left by an import that stopped; `retired` waits for its database to be deleted. */
    readonly state: 'staging' | 'ready' | 'retired';
    readonly termCount: number;
    /** Missing on a record from an importer that predates the count. */
    readonly maxTermWords?: number;
    readonly importedAt: number;
    /** The IndexedDB database holding this revision's rows. */
    readonly database: string;
}

export interface FrequencyRow extends FrequencyEntry {
    readonly dictionary: string;
}

/** The importer's view of a revision database. Readers open it without a schema, so they never create one. */
class RevisionDatabase extends Dexie {
    terms!: Table<TermEntry, number>;
    frequencies!: Table<FrequencyEntry, number>;

    constructor(name: string) {
        super(name);
        this.version(1).stores({ terms: '++, term', frequencies: '++, term' });
    }
}

/**
 * The catalog of imported revisions. Each revision's rows live in their own database, so dropping one is a
 * database delete that never blocks lookups in the others. Separate from the learner's vocabulary `DictionaryDB`.
 */
export class TermDictionaryDatabase extends Dexie {
    dictionaries!: EntityTable<DictionaryRecord, 'id'>;
    constructor(name = 'TermDictionary') {
        super(name);
        this.version(1).stores({ dictionaries: '++id, title' });
    }

    titleLock(title: string) {
        return JSON.stringify([this.name, 'title', title]);
    }

    get importLock() {
        return JSON.stringify([this.name, 'import']);
    }

    get catalogLock() {
        return JSON.stringify([this.name, 'catalog']);
    }

    /** Hold one snapshot across all reads, including redirects. Publication and deletion wait for readers. */
    readReady<T>(
        language: string,
        titles: readonly string[],
        read: (ready: DictionaryRecord[]) => Promise<T>
    ): Promise<T> {
        return navigator.locks.request(this.catalogLock, { mode: 'shared' }, async () => {
            const rows = await this.dictionaries.where('title').anyOf(titles).toArray();
            return read(rows.filter((d) => d.state === 'ready' && d.sourceLanguage === language));
        });
    }

    /** Callers hold the title lock and not the catalog lock: a connection that blocks a delete stalls only that title. */
    async drop(records: readonly DictionaryRecord[]) {
        for (const { id, database } of records) {
            await Dexie.delete(database);
            await this.dictionaries.delete(id);
        }
    }
}

export interface ImportOptions {
    /** Used only when the archive's index.json has no `sourceLanguage`. */
    readonly language?: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (banksDone: number, bankCount: number) => void;
}

/** The archive names no source language and the import gave none: ask the learner, then import again with it. */
export class MissingLanguageError extends Error {
    constructor(readonly title: string) {
        super(`${title} does not say which language it defines; choose its language to import it`);
        this.name = 'MissingLanguageError';
    }
}

const BATCH_SIZE = 5000;

async function addInBatches<T>(table: Table<T, number>, entries: readonly T[], signal: AbortSignal | undefined) {
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        signal?.throwIfAborted();
        await table.bulkAdd(entries.slice(i, i + BATCH_SIZE));
    }
}

/**
 * Writes the archive into a new staging revision database, then publishes it by flipping catalog states in one
 * small transaction and drops the previous revision's database. Failure or abort leaves the previous revision in place.
 */
export async function importDictionary(
    db: TermDictionaryDatabase,
    archive: DictionaryArchive,
    options: ImportOptions = {}
): Promise<DictionaryRecord> {
    return navigator.locks.request(db.titleLock(archive.index.title), { signal: options.signal }, () =>
        importLocked(db, archive, options)
    );
}

async function importLocked(
    db: TermDictionaryDatabase,
    archive: DictionaryArchive,
    { language, signal, onProgress }: ImportOptions
): Promise<DictionaryRecord> {
    const { index } = archive;
    const sourceLanguage = index.sourceLanguage ?? language;
    if (!sourceLanguage) throw new MissingLanguageError(index.title);
    const existing = await dropUnfinished(db, index.title);
    const same = existing.find((d) => d.state === 'ready' && d.revision === index.revision);
    // A record from an older importer lacks maxTermWords, so it is rewritten.
    if (same && same.maxTermWords !== undefined && (await Dexie.exists(same.database))) {
        return same;
    }
    signal?.throwIfAborted();

    const staged = await db.transaction('rw', db.dictionaries, async () => {
        const fields = {
            ...index,
            sourceLanguage,
            state: 'staging' as const,
            termCount: 0,
            maxTermWords: 0,
            importedAt: Date.now(),
        };
        const id = await db.dictionaries.add({ ...fields, database: '' });
        const record: DictionaryRecord = { ...fields, id, database: `${db.name}-${id}` };
        await db.dictionaries.put(record);
        return record;
    });
    const revision = new RevisionDatabase(staged.database);
    try {
        // Chromium shares the IndexedDB backing store across revision databases. Keep bank writes serial,
        // but release this lock before publishing or deleting revisions, which can wait for readers.
        const ready = await navigator.locks.request(db.importLock, { signal }, async () => {
            try {
                // Created up front, so a dictionary whose banks are all empty still has a database to read.
                await revision.open();
                let maxTermWords = 0;
                let termCount = 0;
                let banksDone = 0;
                for (const bank of archive.banks()) {
                    if (bank.kind === 'terms') {
                        await addInBatches(revision.terms, bank.entries, signal);
                        termCount += bank.entries.length;
                        for (const { term } of bank.entries) {
                            maxTermWords = Math.max(maxTermWords, term.split(' ').length);
                        }
                    } else {
                        await addInBatches(revision.frequencies, bank.entries, signal);
                    }
                    onProgress?.(++banksDone, archive.bankCount);
                }
                signal?.throwIfAborted();
                return { ...staged, state: 'ready' as const, termCount, maxTermWords };
            } finally {
                revision.close();
            }
        });
        // Async callbacks: Node's Web Locks release at once when a callback returns a Dexie promise, a non-native thenable.
        const retired = await navigator.locks.request(db.catalogLock, { signal }, async () => {
            signal?.throwIfAborted();
            return db.transaction('rw', db.dictionaries, async () => {
                const previous = await db.dictionaries.where('title').equals(index.title).toArray();
                if (!previous.some((d) => d.id === staged.id && d.state === 'staging')) {
                    throw new Error('Dictionary import was superseded');
                }
                const retired = previous
                    .filter((d) => d.state === 'ready')
                    .map((d) => ({ ...d, state: 'retired' as const }));
                await db.dictionaries.bulkPut([...retired, ready]);
                return retired;
            });
        });
        // The next import of this title, or recover(), drops a retired revision if this fails.
        await db.drop(retired).catch(() => undefined);
        return ready;
    } catch (e) {
        // The next import of this title also drops it, so a failed cleanup loses nothing.
        await db.drop([staged]).catch(() => undefined);
        throw e;
    }
}

/** Drops a title's staging and retired revisions. The caller holds the title lock, so none of them is in use. */
async function dropUnfinished(db: TermDictionaryDatabase, title: string) {
    const records = await db.dictionaries.where('title').equals(title).toArray();
    await db.drop(records.filter((d) => d.state !== 'ready'));
    return records;
}

/**
 * Drops revisions left by stopped imports or unfinished deletes, skipping titles an import or removal holds. Each
 * title is cleaned on its own, so a delete blocked by an open connection stalls only that title.
 */
export async function recoverDictionaries(db: TermDictionaryDatabase) {
    const unfinished = (await db.dictionaries.toArray()).filter((d) => d.state !== 'ready');
    const settled = await Promise.allSettled(
        [...new Set(unfinished.map((d) => d.title))].map((title) =>
            navigator.locks.request(db.titleLock(title), { ifAvailable: true }, async (lock) => {
                if (lock) {
                    await dropUnfinished(db, title);
                }
            })
        )
    );
    const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (failed) {
        throw failed.reason;
    }
}

export async function removeDictionary(db: TermDictionaryDatabase, title: string) {
    await navigator.locks.request(db.titleLock(title), async () => {
        const retired = await navigator.locks.request(db.catalogLock, async () =>
            db.transaction('rw', db.dictionaries, async () => {
                const records = await db.dictionaries.where('title').equals(title).toArray();
                const retired = records.map((d) => ({ ...d, state: 'retired' as const }));
                await db.dictionaries.bulkPut(retired);
                return retired;
            })
        );
        await db.drop(retired);
    });
}

/**
 * Reads each revision. On a failure it still waits for the other reads, so no read outlives the caller's catalog lock.
 * A missing revision database is a storage error, not a miss.
 */
async function readRevisions<T>(
    ready: readonly DictionaryRecord[],
    read: (revision: Dexie, record: DictionaryRecord) => Promise<T[]>
): Promise<T[]> {
    const settled = await Promise.allSettled(
        ready.map(async (record) => {
            // No declared schema: opening a missing database fails instead of creating an empty one.
            const revision = new Dexie(record.database);
            try {
                await revision.open().catch((e: unknown) => {
                    throw e instanceof Dexie.NoSuchDatabaseError
                        ? new Error(`The stored rows of ${record.title} are missing; import it again`)
                        : e;
                });
                return await read(revision, record);
            } finally {
                revision.close();
            }
        })
    );
    const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    if (failed) throw failed.reason;
    return settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));
}

const TERM_READ_BATCH_SIZE = 64;

function readTermBatches(table: Table<TermEntry, number>, keys: readonly string[]) {
    return table.db.transaction('r', table, async () => {
        const index = table.where('term');
        const requestedRange = index.between(keys[0], keys[keys.length - 1], true, true);
        const [firstTermId] = await requestedRange.limit(1).primaryKeys();
        if (firstTermId === undefined) return [];

        const rows: TermEntry[] = [];
        for (let i = 0; i < keys.length; i += TERM_READ_BATCH_SIZE) {
            const batch = keys.slice(i, i + TERM_READ_BATCH_SIZE);
            const groups = await Promise.all(batch.map((key) => index.equals(key).toArray()));
            for (const entries of groups) {
                for (const entry of entries) rows.push(entry);
            }
        }
        return rows;
    });
}

export function termSource(ready: readonly DictionaryRecord[], usage: 'lookup' | 'analysis' = 'lookup'): TermSource {
    return {
        // A record without a count allows phrases up to lookup's cap.
        maxTermWords: ready.reduce((most, d) => Math.max(most, d.maxTermWords ?? Infinity), 0),
        async get(terms) {
            const found = new Map<string, TermRow[]>();
            if (terms.length === 0) return found;
            const keys =
                usage === 'analysis' && terms.length > TERM_READ_BATCH_SIZE ? [...new Set(terms)].sort() : undefined;
            const rows = await readRevisions(ready, async (r, d) => {
                const table = r.table<TermEntry, number>('terms');
                const entries = keys
                    ? await readTermBatches(table, keys)
                    : await table.where('term').anyOf(terms).toArray();
                return entries.map((entry) => ({ ...entry, dictionary: d.title }));
            });
            for (const row of rows) {
                const rows = found.get(row.term) ?? [];
                rows.push(row);
                found.set(row.term, rows);
            }
            return found;
        },
    };
}

export async function readFrequencies(
    db: TermDictionaryDatabase,
    terms: readonly string[],
    dictionaries: readonly string[],
    language: string
): Promise<FrequencyRow[]> {
    terms = terms.map(normalizeTerm);
    const rows = await db.readReady(language, dictionaries, (ready) =>
        readRevisions(ready, async (r, d) =>
            (await r.table<FrequencyEntry, number>('frequencies').where('term').anyOf(terms).toArray()).map(
                (entry) => ({ ...entry, dictionary: d.title })
            )
        )
    );
    return rows.sort((a, b) => dictionaries.indexOf(a.dictionary) - dictionaries.indexOf(b.dictionary));
}
