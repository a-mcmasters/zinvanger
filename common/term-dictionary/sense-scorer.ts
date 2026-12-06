import type { ContextPrior } from '@project/common/term-dictionary/dutch-context';
import { DUTCH_STOPWORDS } from '@project/common/term-dictionary/dutch-lexicon';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { SenseMeta } from '@project/common/term-dictionary/form-resolver';
import { contextText, extractGlossMetadata } from '@project/common/term-dictionary/gloss-content';
import type { Candidate, SenseSelection, Word } from '@project/common/term-dictionary/lookup';
import { isInflectionStub, posCompatible } from '@project/common/term-dictionary/wty-metadata';
import type { CoarsePos } from '@project/common/term-dictionary/wty-metadata';

const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set([
    'about',
    'above',
    'after',
    'again',
    'against',
    'almost',
    'also',
    'although',
    'always',
    'among',
    'another',
    'because',
    'been',
    'before',
    'being',
    'below',
    'between',
    'both',
    'could',
    'does',
    'doing',
    'done',
    'down',
    'during',
    'each',
    'either',
    'else',
    'enough',
    'even',
    'ever',
    'every',
    'from',
    'further',
    'have',
    'having',
    'here',
    'hers',
    'herself',
    'himself',
    'into',
    'itself',
    'just',
    'less',
    'many',
    'might',
    'more',
    'most',
    'much',
    'must',
    'myself',
    'neither',
    'never',
    'none',
    'nothing',
    'only',
    'other',
    'others',
    'ours',
    'ourselves',
    'over',
    'quite',
    'rather',
    'really',
    'same',
    'shall',
    'should',
    'since',
    'some',
    'someone',
    'something',
    'still',
    'such',
    'than',
    'that',
    'their',
    'theirs',
    'them',
    'themselves',
    'then',
    'there',
    'these',
    'they',
    'this',
    'those',
    'though',
    'through',
    'under',
    'until',
    'very',
    'were',
    'what',
    'whatever',
    'when',
    'where',
    'whereas',
    'whether',
    'which',
    'while',
    'whom',
    'whose',
    'will',
    'with',
    'within',
    'without',
    'would',
    'your',
    'yours',
    'yourself',
    'yourselves',
]);

const EMPTY_STOPWORDS: ReadonlySet<string> = new Set();

function stopwordsFor(language: string): ReadonlySet<string> {
    if (language === 'nl') return DUTCH_STOPWORDS;
    if (language === 'en') return ENGLISH_STOPWORDS;
    return EMPTY_STOPWORDS;
}

export interface SelectBestMatchInput {
    readonly top: Candidate;
    readonly topMeta: readonly SenseMeta[];
    readonly cue: string;
    readonly words: readonly Word[];
    readonly ci: number;
    readonly language: string;
    readonly contextPrior?: ContextPrior;
    readonly splitWords: (text: string) => Word[];
}

const CLAUSE_BREAK = /[.!?;\n]/;

function matchesRedirectKind(
    meta: SenseMeta,
    kind: NonNullable<ContextPrior['preferRedirectKind']>
): boolean {
    const r = meta.redirect;
    if (!r) return false;
    switch (kind) {
        case 'adj':
            return r.adjInflection || r.comparativeOrSuperlative;
        case 'pastParticiple':
            return r.pastParticiple;
        case 'finiteVerb':
            return r.finiteVerb || (r.verbInflection && !r.pastParticiple);
        case 'plural':
            return r.plural;
    }
}

/**
 * Two-stage best-sense selector for the winning top candidate:
 * Stage 1 picks the winning `(headword, POS)` cohort after filtering stubs/obsolete/boilerplate senses.
 * Stage 2 runs stopword-safe lexical WSD locked to that cohort with a cross-dictionary flip guard.
 */
export function selectBestMatch({
    top,
    topMeta,
    cue,
    words,
    ci,
    language,
    contextPrior,
    splitWords,
}: SelectBestMatchInput): SenseSelection {
    const senses = top.senses;
    if (senses.length <= 1) return { candidate: 0, sense: 0 };

    const info = senses.map((s, index) => {
        const meta = topMeta[index];
        const glossMeta = extractGlossMetadata(s.glosses[0]);
        return {
            index,
            sense: s,
            meta,
            isStub: meta.isStub || isInflectionStub(s.glosses[0]),
            isObsolete: meta.rowFlags.obsolete || glossMeta.obsolete,
            isBoilerplate: glossMeta.boilerplate,
            isDatedOrNonStandard: meta.rowFlags.datedOrRare || glossMeta.datedOrRare || glossMeta.nonStandard,
        };
    });

    // Stage 1: Filter out stubs, obsolete senses, and Wiktionary boilerplate when cleaner senses exist.
    let pool = info;
    const nonStub = pool.filter((s) => !s.isStub);
    if (nonStub.length > 0) pool = nonStub;

    const clean = pool.filter((s) => !s.isObsolete && !s.isBoilerplate);
    if (clean.length > 0) {
        pool = clean;
    } else {
        const nonObs = pool.filter((s) => !s.isObsolete);
        if (nonObs.length > 0) {
            pool = nonObs;
        } else {
            const nonBoiler = pool.filter((s) => !s.isBoilerplate);
            if (nonBoiler.length > 0) pool = nonBoiler;
        }
    }

    const clicked = words[ci];
    let appliedPossessivePrior = false;
    let appliedPosPrior: ReadonlySet<CoarsePos> | undefined;
    if (contextPrior?.allowRedirectOverrideOwn) {
        const kind = contextPrior.preferRedirectKind;
        const pos = contextPrior.preferPos;
        let matched = pool.filter(
            (s) =>
                s.sense.via !== undefined &&
                (!kind || matchesRedirectKind(s.meta, kind)) &&
                (!pos || (s.meta.pos.size > 0 && posCompatible(pos, s.meta.pos)))
        );
        if (matched.length === 0 && pos && kind) {
            matched = pool.filter(
                (s) =>
                    s.sense.via !== undefined &&
                    matchesRedirectKind(s.meta, kind) &&
                    posCompatible(pos, s.meta.pos)
            );
        }
        if (matched.length > 0) {
            if (contextPrior.preferLemmas) {
                const pref = contextPrior.preferLemmas;
                let bestPref = 0;
                for (const s of matched) {
                    const score = pref.get(s.sense.headword.toLowerCase()) ?? 0;
                    if (score > bestPref) bestPref = score;
                }
                if (bestPref > 0) {
                    matched = matched.filter((s) => (pref.get(s.sense.headword.toLowerCase()) ?? 0) === bestPref);
                }
            }
            pool = matched;
            appliedPosPrior = pos;
        } else if (pos) {
            const matchedPos = pool.filter((s) => s.meta.pos.size > 0 && posCompatible(pos, s.meta.pos));
            if (matchedPos.length > 0) {
                pool = matchedPos;
                appliedPosPrior = pos;
            }
        }
    } else if (contextPrior?.preferPossessive) {
        const poss = pool.filter((s) => s.meta.rowFlags.possessive);
        if (poss.length > 0) {
            pool = poss;
            appliedPossessivePrior = true;
        }
    } else if (contextPrior?.preferPos) {
        const matchedPos = pool.filter((s) => s.meta.pos.size > 0 && posCompatible(contextPrior.preferPos!, s.meta.pos));
        if (matchedPos.length > 0) {
            pool = matchedPos;
            appliedPosPrior = contextPrior.preferPos;
        }
    }

    // Pick winning anchor sense by lowest resolveTier, redirect POS match, dictRank, then original index.
    const compareAnchor = (a: (typeof info)[number], b: (typeof info)[number]) => {
        if (a.meta.resolveTier !== b.meta.resolveTier) return a.meta.resolveTier - b.meta.resolveTier;
        if (a.sense.via !== undefined && b.sense.via !== undefined) {
            const posDiff = (b.meta.matchesRedirectPos ? 1 : 0) - (a.meta.matchesRedirectPos ? 1 : 0);
            if (posDiff !== 0) return posDiff;
        }
        if (a.meta.dictRank !== b.meta.dictRank) return a.meta.dictRank - b.meta.dictRank;
        return a.index - b.index;
    };
    let anchor = pool[0];
    for (let i = 1; i < pool.length; i++) {
        if (compareAnchor(pool[i], anchor) < 0) anchor = pool[i];
    }

    const winHeadword = anchor.sense.headword.toLowerCase();
    const winPos = anchor.meta.pos;
    const cohort = pool.filter((s) => {
        if (s.sense.headword.toLowerCase() !== winHeadword) return false;
        if (appliedPossessivePrior) return s.meta.rowFlags.possessive;
        return posCompatible(appliedPosPrior ?? winPos, s.meta.pos);
    });
    if (cohort.length <= 1) return { candidate: 0, sense: anchor.index };

    // Stage 2: Cohort-locked stopword-safe WSD.
    const termWords = (text: string) => splitWords(text).map((w) => normalizeTerm(w.text.toLowerCase()));
    const matched = new Set([...termWords(top.form), ...termWords(cue.slice(top.span.start, top.span.end))]);
    const before = cue.slice(0, clicked.start).split(CLAUSE_BREAK).at(-1) ?? '';
    const after = cue.slice(clicked.start).split(CLAUSE_BREAK, 1)[0];
    const stopwords = stopwordsFor(language);
    const context = new Set(
        termWords(before + after).filter((w) => w.length >= 4 && !matched.has(w) && !stopwords.has(w))
    );
    const overlap = (text: string) => termWords(text).filter((w) => context.has(w));

    const hasCleanInDict = new Set<number>();
    for (const s of cohort) {
        if (!s.isDatedOrNonStandard) hasCleanInDict.add(s.meta.dictRank);
    }

    const lexScoreOf = (s: (typeof info)[number]): number => {
        if (context.size === 0) return 0;
        const { definition, examples } = contextText(s.sense.glosses[0]);
        const defTerms = new Set(overlap(definition));
        const defHits = defTerms.size;
        let exOnlyHits = 0;
        for (const example of examples) {
            const exOnly = new Set<string>();
            for (const w of overlap(example)) {
                if (!defTerms.has(w)) exOnly.add(w);
            }
            if (exOnly.size > exOnlyHits) exOnlyHits = exOnly.size;
        }
        return defHits * 1.5 + exOnlyHits * 1.0;
    };

    const effectiveScoreOf = (s: (typeof info)[number], lexScore: number): number =>
        lexScore === 0 && s.isDatedOrNonStandard && hasCleanInDict.has(s.meta.dictRank) ? -0.5 : lexScore;

    const primaryDictRank = anchor.meta.dictRank;
    let primaryBestIdx = anchor.index;
    let primaryBestScore = -Infinity;

    const secondary: { readonly index: number; readonly dictRank: number; readonly lexScore: number }[] = [];

    for (const s of cohort) {
        const lexScore = lexScoreOf(s);
        if (s.meta.dictRank === primaryDictRank) {
            const score = effectiveScoreOf(s, lexScore);
            if (score > primaryBestScore) {
                primaryBestScore = score;
                primaryBestIdx = s.index;
            }
        } else if (s.meta.dictRank > primaryDictRank) {
            secondary.push({ index: s.index, dictRank: s.meta.dictRank, lexScore });
        }
    }

    // Cross-dictionary flip guard: secondary dictionaries need score >= 1.5 and strictly higher than primary.
    let bestIdx = primaryBestIdx;
    let bestScore = primaryBestScore;
    secondary.sort((a, b) => a.dictRank - b.dictRank || a.index - b.index);
    for (const s of secondary) {
        if (s.lexScore >= 1.5 && s.lexScore > primaryBestScore && s.lexScore > bestScore) {
            bestIdx = s.index;
            bestScore = s.lexScore;
        }
    }

    return { candidate: 0, sense: bestIdx };
}
