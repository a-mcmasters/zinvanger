import { openArchive } from '@project/common/term-dictionary/archive';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import { analyzeSplitVerbs, analyzeWords, lookup } from '@project/common/term-dictionary/lookup';
import type {
    LineSplitVerbs,
    LookupRequest as MatchRequest,
    LookupResult,
    WordAnalysis,
} from '@project/common/term-dictionary/lookup';
import {
    importDictionary,
    readFrequencies,
    recoverDictionaries,
    removeDictionary,
    termSource,
    TermDictionaryDatabase,
} from '@project/common/term-dictionary/store';
import type { DictionaryRecord, FrequencyRow, ImportOptions } from '@project/common/term-dictionary/store';
import type { DictionaryEntry, DictionarySelection } from '@project/common/term-dictionary/selection';

export { splitWords } from '@project/common/term-dictionary/lookup';
export type {
    Candidate,
    DefinitionGloss,
    LineSplitVerbs,
    LookupResult,
    SenseGroup,
    SenseSelection,
    Span,
    Word,
    WordAnalysis,
} from '@project/common/term-dictionary/lookup';
export { MissingLanguageError } from '@project/common/term-dictionary/store';
export { selectDictionaries } from '@project/common/term-dictionary/selection';
export type { DictionaryEntry, DictionarySelection } from '@project/common/term-dictionary/selection';
export type { FrequencyRow, ImportOptions } from '@project/common/term-dictionary/store';

export type LookupRequest = Omit<MatchRequest, 'dictionaries'> & DictionarySelection;

/** Imported Yomitan term dictionaries and lookups over them. */
export class TermDictionary {
    private readonly db: TermDictionaryDatabase;

    /** `name` separates test stores; the app uses the default. */
    constructor(name?: string) {
        this.db = new TermDictionaryDatabase(name);
    }

    /**
     * Throws on a malformed or oversized archive, or `MissingLanguageError`; the previous revision of the same title
     * stays usable.
     */
    async import(bytes: Uint8Array, options?: ImportOptions): Promise<DictionaryEntry> {
        return entryOf(await importDictionary(this.db, openArchive(bytes), options), 'ready');
    }

    /** One entry per title, in import order. */
    async list(): Promise<DictionaryEntry[]> {
        const records = await this.db.dictionaries.toArray();
        const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
        const byTitle = new Map<string, DictionaryEntry>();
        for (const record of records) {
            if (record.state === 'retired') continue;
            const current = byTitle.get(record.title);
            if (record.state === 'ready') {
                byTitle.set(record.title, entryOf(record, 'ready'));
            } else if (current?.status !== 'ready') {
                // A staging revision whose title nobody holds was left by an import that stopped.
                const importing = held.has(this.db.titleLock(record.title));
                byTitle.set(record.title, entryOf(record, importing ? 'importing' : 'failed'));
            }
        }
        return [...byTitle.values()];
    }

    /**
     * Deletes revisions that a closed tab left mid-import or mid-delete. Start it at startup without awaiting it: it
     * resolves only when every delete finishes, and an open connection to a revision can block a delete.
     */
    recover(): Promise<void> {
        return recoverDictionaries(this.db);
    }

    remove(title: string): Promise<void> {
        return removeDictionary(this.db, title);
    }

    /** A miss is a result; a storage failure throws. */
    async lookup(request: LookupRequest): Promise<LookupResult> {
        return this.db.readReady(request.language, request.dictionaries, (ready) => lookup(termSource(ready), request));
    }

    /** One analysis per word, in order. A word no dictionary defines has no lemmas; a storage failure throws. */
    async analyze(words: readonly string[], selection: DictionarySelection): Promise<WordAnalysis[]> {
        const { language, dictionaries } = selection;
        const analyses = await this.db.readReady(language, dictionaries, (ready) =>
            analyzeWords(termSource(ready, 'analysis'), words, dictionaries, language)
        );
        const ranked = (word: string, { lemmas }: WordAnalysis) => {
            const form = normalizeTerm(word);
            return [form, form.toLowerCase(), ...lemmas];
        };
        const terms = [...new Set(words.flatMap((word, i) => ranked(word, analyses[i])))];
        // An occurrence count is not a rank: a count of 1 would show as the most frequent word.
        const counts = new Set(
            (await this.db.dictionaries.toArray())
                .filter((d) => d.frequencyMode === 'occurrence-based')
                .map((d) => d.title)
        );
        const rank = new Map<string, number>();
        for (const { term, value, dictionary } of await this.frequencies(terms, selection)) {
            if (value !== undefined && !counts.has(dictionary)) {
                rank.set(term, Math.min(rank.get(term) ?? Infinity, value));
            }
        }
        return analyses.map((analysis, i) => {
            const frequency = Math.min(...ranked(words[i], analysis).map((term) => rank.get(term) ?? Infinity));
            return frequency === Infinity ? analysis : { ...analysis, frequency };
        });
    }

    analyzeLines(lines: readonly string[], { language, dictionaries }: DictionarySelection): Promise<LineSplitVerbs[]> {
        return this.db.readReady(language, dictionaries, (ready) =>
            analyzeSplitVerbs(termSource(ready, 'analysis'), lines, dictionaries, language)
        );
    }

    frequencies(terms: readonly string[], { language, dictionaries }: DictionarySelection): Promise<FrequencyRow[]> {
        return readFrequencies(this.db, terms, dictionaries, language);
    }
}

const entryOf = (record: DictionaryRecord, status: DictionaryEntry['status']): DictionaryEntry => ({
    title: record.title,
    revision: record.revision,
    sourceLanguage: record.sourceLanguage,
    targetLanguage: record.targetLanguage,
    attribution: record.attribution,
    status,
});
