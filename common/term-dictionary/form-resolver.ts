import { extractGlossMetadata } from '@project/common/term-dictionary/gloss-content';
import type { DefinitionGloss, SenseGroup, TermRow } from '@project/common/term-dictionary/lookup';
import {
    aggregateRedirects,
    definitions,
    hasDefinitions,
    hasModernDefinitions,
    isInflectionStub,
    parseDefinitionPos,
    parseRowFlags,
    posCompatible,
} from '@project/common/term-dictionary/wty-metadata';
import type { AggregatedRedirect, CoarsePos, RowFlags } from '@project/common/term-dictionary/wty-metadata';

export type RowsOf = (term: string) => readonly TermRow[];

export interface SenseMeta {
    /** 0 = active own, 1 = active POS-matching redirect, 2 = demoted or POS-mismatch redirect, 3 = stub/obsolete-demoted own. */
    readonly resolveTier: 0 | 1 | 2 | 3;
    readonly isStub: boolean;
    readonly pos: ReadonlySet<CoarsePos>;
    readonly dictRank: number;
    readonly rowFlags: RowFlags;
    readonly redirect?: AggregatedRedirect;
    readonly matchesRedirectPos: boolean;
}

export interface ResolvedForm {
    readonly lemmas: readonly string[];
    readonly senses: readonly SenseGroup[];
    /** Parallel to `senses`. */
    readonly meta: readonly SenseMeta[];
}

const senseGroup = (row: TermRow, glosses: readonly DefinitionGloss[]): SenseGroup => ({
    headword: row.term,
    dictionary: row.dictionary,
    definitionTags: row.definitionTags,
    termTags: row.termTags,
    glosses,
});

/** Collect unread Call-2 redirect targets whose aggregated disposition is not `drop`. */
export function pruneRedirectTargets(
    rowsByForm: ReadonlyMap<string, readonly TermRow[]>,
    primaryForms: ReadonlySet<string>,
    language?: string
): string[] {
    const targets = new Set<string>();
    for (const [form, rows] of rowsByForm) {
        if (rows.length === 0) continue;
        const { targets: agg } = aggregateRedirects(form, rows, language);
        for (const info of agg) {
            if (info.disposition !== 'drop' && !primaryForms.has(info.target)) {
                targets.add(info.target);
            }
        }
    }
    return [...targets];
}

function classifyRowStubs(glosses: readonly DefinitionGloss[]) {
    let stubCount = 0;
    const flags = glosses.map((g) => {
        const stub = isInflectionStub(g);
        if (stub) stubCount++;
        return stub;
    });
    return {
        isStub: stubCount === glosses.length,
        flags,
    };
}

function isRowObsolete(
    glosses: readonly DefinitionGloss[],
    rowFlags: RowFlags,
    stubFlags: readonly boolean[]
): boolean {
    if (rowFlags.obsolete) return true;
    return glosses.every((g, i) => stubFlags[i] || extractGlossMetadata(g).obsolete);
}

function isInflectionalRedirect(redir: AggregatedRedirect): boolean {
    return (
        !redir.isVariant &&
        (redir.impliedPos.size > 0 ||
            redir.verbInflection ||
            redir.plural ||
            redir.adjInflection ||
            redir.comparativeOrSuperlative)
    );
}

interface TaggedSense {
    readonly sense: SenseGroup;
    readonly meta: SenseMeta;
    readonly sortRank: 0 | 1 | 2 | 3;
}

/** Resolve one form into ranked senses, lemmas, and parallel `SenseMeta` shared by `lookup()` and `analyzeWords()`. */
export function resolveForm(
    form: string,
    rowsOf: RowsOf,
    order: ReadonlyMap<string, number>,
    language?: string
): ResolvedForm {
    const formRows = rowsOf(form);
    const agg = aggregateRedirects(form, formRows, language);

    const ownRows: {
        readonly sense: SenseGroup;
        readonly pos: ReadonlySet<CoarsePos>;
        readonly dictRank: number;
        readonly rowFlags: RowFlags;
        readonly isStub: boolean;
        readonly isObsolete: boolean;
    }[] = [];

    for (const row of formRows) {
        const glosses = definitions(row);
        if (glosses.length === 0) continue;
        const rowFlags = parseRowFlags(row.definitionTags);
        const stubs = classifyRowStubs(glosses);
        ownRows.push({
            sense: senseGroup(row, glosses),
            pos: parseDefinitionPos(row.definitionTags),
            dictRank: order.get(row.dictionary)!,
            rowFlags,
            isStub: stubs.isStub,
            isObsolete: stubs.isStub || isRowObsolete(glosses, rowFlags, stubs.flags),
        });
    }

    // One step only: drop pruned targets and targets that have no own definitions.
    const definedRedirects = agg.targets.filter((t) => t.disposition !== 'drop' && hasDefinitions(rowsOf(t.target)));

    const onlyStubs = definedRedirects.length > 0 && ownRows.every((r) => r.isStub);
    const allOwnStubOrObsolete = ownRows.length > 0 && ownRows.every((r) => r.isStub || r.isObsolete);
    const demoteOwn =
        onlyStubs ||
        (allOwnStubOrObsolete &&
            definedRedirects.some(
                (r) =>
                    r.disposition === 'active' &&
                    isInflectionalRedirect(r) &&
                    hasModernDefinitions(rowsOf(r.target))
            ));

    const tagged: TaggedSense[] = [];

    for (const own of ownRows) {
        const resolveTier: 0 | 3 = demoteOwn || own.isStub ? 3 : 0;
        // Preserve mixed own+stub array order when `!demoteOwn` (e.g. `was`), while still marking stub resolveTier.
        const sortRank: 0 | 3 = demoteOwn ? 3 : 0;
        tagged.push({
            sense: own.sense,
            meta: {
                resolveTier,
                isStub: own.isStub,
                pos: own.pos,
                dictRank: own.dictRank,
                rowFlags: own.rowFlags,
                matchesRedirectPos: false,
            },
            sortRank,
        });
    }

    for (const redir of definedRedirects) {
        for (const row of rowsOf(redir.target)) {
            const glosses = definitions(row);
            if (glosses.length === 0) continue;
            const pos = parseDefinitionPos(row.definitionTags);
            const rowFlags = parseRowFlags(row.definitionTags);
            const matchesRedirectPos = posCompatible(redir.impliedPos, pos);
            const tier: 1 | 2 = redir.disposition === 'active' && matchesRedirectPos ? 1 : 2;
            const stubs = classifyRowStubs(glosses);
            tagged.push({
                sense: { ...senseGroup(row, glosses), via: form },
                meta: {
                    resolveTier: tier,
                    isStub: stubs.isStub,
                    pos,
                    dictRank: order.get(row.dictionary)!,
                    rowFlags,
                    redirect: redir,
                    matchesRedirectPos,
                },
                sortRank: tier,
            });
        }
    }

    tagged.sort((a, b) => a.sortRank - b.sortRank || a.meta.dictRank - b.meta.dictRank);

    const activeTargets = definedRedirects.filter((r) => r.disposition === 'active').map((r) => r.target);
    const fallbackTargets = definedRedirects.map((r) => r.target);
    const redirectLemmas = activeTargets.length > 0 ? activeTargets : fallbackTargets;
    const lemmas = tagged.length > 0 && tagged[0].sortRank === 0 ? [form] : redirectLemmas;

    return {
        lemmas,
        senses: tagged.map((t) => t.sense),
        meta: tagged.map((t) => t.meta),
    };
}
