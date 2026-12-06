import type { ContextPrior } from '@project/common/term-dictionary/dutch-context';
import { dutchDialogueSenses } from '@project/common/term-dictionary/dutch-dialogue-senses';
import type { SenseDialogue } from '@project/common/term-dictionary/dutch-dialogue-senses';
import { DUTCH_STOPWORDS, VORFELD_PREPOSITIONS } from '@project/common/term-dictionary/dutch-lexicon';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { SenseMeta } from '@project/common/term-dictionary/form-resolver';
import { contextText, extractGlossMetadata } from '@project/common/term-dictionary/gloss-content';
import type { Candidate, SenseSelection, Word } from '@project/common/term-dictionary/lookup';
import { isInflectionStubText, posCompatible } from '@project/common/term-dictionary/wty-metadata';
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
    readonly dialogue?: SenseDialogue;
    readonly contextPrior?: ContextPrior;
    readonly splitWords: (text: string) => Word[];
}

const CLAUSE_BREAK = /[.!?;\n]/;
const DEFINITION_HIT = 1.5;
const REFLEXIVE_GLOSS_ZICH = /\bzich\b/i;
const TILDE_PREP_PATTERN = /~\s+([a-z]+)/gi;
const DUTCH_WSD_SUFFIXES = [
    'ische',
    'etjes',
    'isch',
    'tjes',
    'pjes',
    'etje',
    'jes',
    'tje',
    'pje',
    'ers',
    'je',
    'en',
    'er',
    'es',
    's',
    'e',
] as const;

function lightDutchStem(word: string): string {
    if (word.length < 5) return word;
    for (const suffix of DUTCH_WSD_SUFFIXES) {
        if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
            return word.slice(0, word.length - suffix.length);
        }
    }
    return word;
}

function matchesRedirectKind(meta: SenseMeta, kind: NonNullable<ContextPrior['preferRedirectKind']>): boolean {
    const r = meta.redirect;
    if (!r) return false;
    switch (kind) {
        case 'adj':
            return r.adjInflection || r.comparativeOrSuperlative;
        case 'pastParticiple':
            return r.pastParticiple;
        case 'finiteVerb':
            return r.finiteVerb || (r.verbInflection && !r.nonFiniteVerb);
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
    dialogue,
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
            definition: glossMeta.leadText,
            isStub: meta.isStub || isInflectionStubText(glossMeta.leadText),
            isObsolete: meta.rowFlags.obsolete || glossMeta.obsolete,
            isBoilerplate: glossMeta.boilerplate,
            isDatedOrNonStandard: meta.rowFlags.datedOrRare || glossMeta.datedOrRare || glossMeta.nonStandard,
        };
    });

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
                (s) => s.sense.via !== undefined && matchesRedirectKind(s.meta, kind) && posCompatible(pos, s.meta.pos)
            );
        }
        if (matched.length > 0) {
            if (kind === 'finiteVerb' && matched.some((s) => s.meta.redirect?.finiteVerb)) {
                matched = matched.filter((s) => s.meta.redirect?.finiteVerb);
            }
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
        } else if (pos && !kind) {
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
        const matchedPos = pool.filter(
            (s) => s.meta.pos.size > 0 && posCompatible(contextPrior.preferPos!, s.meta.pos)
        );
        if (matchedPos.length > 0) {
            pool = matchedPos;
            appliedPosPrior = contextPrior.preferPos;
        }
    }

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

    const termWords = (text: string) => splitWords(text).map((w) => normalizeTerm(w.text.toLowerCase()));
    const matched = new Set([...termWords(top.form), ...termWords(cue.slice(top.span.start, top.span.end))]);
    const before = cue.slice(0, clicked.start).split(CLAUSE_BREAK).at(-1) ?? '';
    const after = cue.slice(clicked.start).split(CLAUSE_BREAK, 1)[0];
    const stopwords = stopwordsFor(language);
    const context = new Set(
        termWords(before + after).filter((w) => w.length >= 4 && !matched.has(w) && !stopwords.has(w))
    );
    const isDutch = language === 'nl';
    const dialogueSenses =
        isDutch && dialogue
            ? dutchDialogueSenses({ dialogue, headword: winHeadword, before, after, matched, termWords, cohort })
            : undefined;
    const contextLong = isDutch ? [...context].filter((w) => w.length >= 5) : [];
    const contextStems = isDutch && contextLong.length > 0 ? new Set(contextLong.map(lightDutchStem)) : undefined;

    const preferGender = contextPrior?.preferGender;
    const reflexiveClause = contextPrior?.reflexiveClause === true;
    const followingPrep = contextPrior?.followingPrep;
    const needsContextText = context.size > 0 || reflexiveClause || followingPrep !== undefined;

    const hasCleanInDict = new Set<number>();
    for (const s of cohort) {
        if (!s.isDatedOrNonStandard) hasCleanInDict.add(s.meta.dictRank);
    }

    const matchesDutchMorph = (gw: string): boolean => {
        if (!isDutch || gw.length < 5 || contextLong.length === 0 || stopwords.has(gw) || matched.has(gw)) {
            return false;
        }
        if (contextStems!.has(lightDutchStem(gw))) return true;
        for (const cw of contextLong) {
            if (cw.endsWith(gw) || cw.startsWith(gw) || gw.endsWith(cw) || gw.startsWith(cw)) return true;
        }
        return false;
    };

    const scoreSense = (s: (typeof info)[number]): { readonly lexScore: number; readonly gramScore: number } => {
        let lexScore = 0;
        let gramScore = 0;

        if (preferGender !== undefined && s.meta.rowFlags.gender !== undefined) {
            gramScore += s.meta.rowFlags.gender === preferGender ? 2.0 : -1.5;
        }

        const isVerbSense = s.meta.pos.size === 0 || s.meta.pos.has('verb');
        if (!needsContextText) return { lexScore, gramScore };

        const { definition, examples } = contextText(s.sense.glosses[0]);

        if (context.size > 0) {
            const defHitKeys = new Set<string>();
            for (const gw of termWords(definition)) {
                if (defHitKeys.has(gw)) continue;
                if (context.has(gw)) {
                    defHitKeys.add(gw);
                    lexScore += DEFINITION_HIT;
                } else if (matchesDutchMorph(gw)) {
                    defHitKeys.add(gw);
                    lexScore += 0.8;
                }
            }
            let bestExScore = 0;
            for (const example of examples) {
                const exSeen = new Set<string>();
                let exScore = 0;
                for (const gw of termWords(example)) {
                    if (defHitKeys.has(gw) || exSeen.has(gw)) continue;
                    if (context.has(gw)) {
                        exSeen.add(gw);
                        exScore += 1.0;
                    } else if (matchesDutchMorph(gw)) {
                        exSeen.add(gw);
                        exScore += 0.5;
                    }
                }
                if (exScore > bestExScore) bestExScore = exScore;
            }
            lexScore += bestExScore;
        }

        if (isVerbSense && reflexiveClause && (s.meta.rowFlags.reflexive || REFLEXIVE_GLOSS_ZICH.test(definition))) {
            gramScore += 1.5;
        }

        if (isVerbSense && followingPrep !== undefined && definition.includes('~')) {
            let hasGovernedPrep = false;
            let matchedPrep = false;
            TILDE_PREP_PATTERN.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = TILDE_PREP_PATTERN.exec(definition)) !== null) {
                const prep = m[1].toLowerCase();
                if (!VORFELD_PREPOSITIONS.has(prep)) continue;
                hasGovernedPrep = true;
                if (prep === followingPrep) {
                    matchedPrep = true;
                    break;
                }
            }
            if (hasGovernedPrep) gramScore += matchedPrep ? 2.0 : -1.0;
        }

        return { lexScore, gramScore };
    };

    const effectiveScoreOf = (s: (typeof info)[number], lexScore: number, gramScore: number): number => {
        const penalty = lexScore === 0 && s.isDatedOrNonStandard && hasCleanInDict.has(s.meta.dictRank) ? -0.5 : 0;
        return lexScore + gramScore + penalty;
    };

    const primaryDictRank = anchor.meta.dictRank;
    let primaryBestIdx = anchor.index;
    let primaryBestScore = -Infinity;

    const secondary: {
        readonly index: number;
        readonly dictRank: number;
        readonly score: number;
        readonly hasSignal: boolean;
    }[] = [];

    const localScores = dialogueSenses && cohort.map(scoreSense);
    // Keep the clicked clause's choice when it already supports a competing meaning.
    const useDialogue =
        localScores &&
        !localScores.some((s, i) => s.lexScore >= DEFINITION_HIT && !dialogueSenses.has(cohort[i].index));
    for (let i = 0; i < cohort.length; i++) {
        const s = cohort[i];
        const { lexScore: localLex, gramScore } = localScores?.[i] ?? scoreSense(s);
        const lexScore = localLex + (useDialogue && dialogueSenses.has(s.index) ? DEFINITION_HIT : 0);
        const score = effectiveScoreOf(s, lexScore, gramScore);
        if (s.meta.dictRank === primaryDictRank) {
            if (score > primaryBestScore) {
                primaryBestScore = score;
                primaryBestIdx = s.index;
            }
        } else if (s.meta.dictRank > primaryDictRank) {
            secondary.push({
                index: s.index,
                dictRank: s.meta.dictRank,
                score,
                hasSignal: lexScore > 0 || gramScore > 0,
            });
        }
    }

    let bestIdx = primaryBestIdx;
    let bestScore = primaryBestScore;
    secondary.sort((a, b) => a.dictRank - b.dictRank || a.index - b.index);
    for (const s of secondary) {
        if (s.hasSignal && s.score >= 1.5 && s.score > primaryBestScore && s.score > bestScore) {
            bestIdx = s.index;
            bestScore = s.score;
        }
    }

    return { candidate: 0, sense: bestIdx };
}
