import {
    AAN_GOVERNORS,
    ALS_IN_COORDINATORS,
    AUX_HEBBEN,
    AUX_WORDEN,
    AUX_ZIJN,
    CLOSED_CLASS_HANDLED,
    CLOSED_CLASS_PRONDET,
    COMMON_DE_TE_ADJS,
    CONTEXT_PREPOSITIONS,
    CORE_VERB_FORMS,
    DEGREE_ADVERBS,
    ER_ZIJN_OPENERS,
    FINITE_VERB_NEXT_SUBJECTS,
    FINITE_VERB_PREV_SUBJECTS,
    GATED_DUTCH_MWES,
    HET_PRONOUN_FOLLOWERS,
    IMPERATIVE_NEXT_ADVERBS,
    IMPERATIVE_NEXT_PREPS,
    MODAL_INFINITIVE_TRIGGERS,
    MODAL_SENSITIVE_PLURAL_DETS,
    NON_ADJ_E_WORDS,
    NON_NOMINAL_NEIGHBORS,
    NON_PRONOUN_DETERMINERS,
    NUMERALS,
    PARTICIPLE_DEGREE_ADVERBS,
    PLURAL_DETERMINERS,
    QUANTIFIERS,
    STATIVE_PARTICIPLE_ADJS,
    ZEER_DOEN_VERBS,
    ZIJN_NON_NOMINAL_NEXT,
    ZIJN_PREFER,
    ZIJN_VERB_PREVS,
} from '@project/common/term-dictionary/dutch-context-lexicon';
import { classifyDutchNeighbor, formNeedsNeighborProbe } from '@project/common/term-dictionary/dutch-context-neighbor';
import {
    CLAUSE_PRONOUNS,
    COMMON_IMPERATIVES,
    DETERMINERS,
    FINITE_COPULAS,
    HARD_CLAUSE_BREAK_WORDS,
    HELPER_VERBS,
    MONOSYLLABIC_INFINITIVES,
    NEW_SUBJECT,
    OBJECT_PRONOUNS,
    PRONOUN_DETERMINERS,
    SEPARABLE_PARTICLES,
    SUBJECT_PRONOUNS,
    UNINFLECTED_PRENOMINAL_ADJS,
    VORFELD_PREPOSITIONS,
    ZIJN_SUBJECTS,
} from '@project/common/term-dictionary/dutch-lexicon';
import type { DutchSeparablePlan } from '@project/common/term-dictionary/dutch-separable';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { RowsOf, SenseMeta } from '@project/common/term-dictionary/form-resolver';
import { contextText, extractGlossMetadata } from '@project/common/term-dictionary/gloss-content';
import type { Candidate, DefinitionGloss, TermRow, Word } from '@project/common/term-dictionary/lookup';
import {
    definitions,
    isInflectionStub,
    parseDefinitionPos,
    posCompatible,
} from '@project/common/term-dictionary/wty-metadata';
import type { AggregatedRedirect, CoarsePos } from '@project/common/term-dictionary/wty-metadata';

export { classifyDutchNeighbor } from '@project/common/term-dictionary/dutch-context-neighbor';
export type { NeighborClass } from '@project/common/term-dictionary/dutch-context-neighbor';

export interface ContextPrior {
    readonly preferPos?: ReadonlySet<CoarsePos>;
    readonly preferPossessive?: boolean;
    readonly allowRedirectOverrideOwn?: boolean;
    readonly preferRedirectKind?: 'adj' | 'pastParticiple' | 'finiteVerb' | 'plural';
    readonly preferLemmas?: ReadonlyMap<string, number>;
    readonly preferGender?: 'common' | 'neuter';
    readonly reflexiveClause?: boolean;
    readonly followingPrep?: string;
}

export interface BuildDutchContextPriorInput {
    readonly top: Candidate;
    readonly topMeta: readonly SenseMeta[];
    readonly words: readonly Word[];
    readonly ci: number;
    readonly dutchPlan: DutchSeparablePlan;
    readonly cue: string;
    readonly rowsOf: RowsOf;
}

export interface PlanDutchNeighborKeysInput {
    readonly phrases: readonly { readonly form: string; readonly wordIndex: number; readonly words: number }[];
    readonly wordForms: readonly string[];
    readonly words: readonly Word[];
    readonly ci: number;
    readonly dutchPlan: DutchSeparablePlan;
    readonly cue: string;
    readonly rowsByForm: ReadonlyMap<string, readonly TermRow[]>;
}

const POS_ADP: ReadonlySet<CoarsePos> = new Set(['adp']);
const POS_ADJ: ReadonlySet<CoarsePos> = new Set(['adj']);
const POS_ADV: ReadonlySet<CoarsePos> = new Set(['adv']);
const POS_ADV_ADJ: ReadonlySet<CoarsePos> = new Set(['adv', 'adj']);
const POS_CONJ: ReadonlySet<CoarsePos> = new Set(['conj']);
const POS_DET: ReadonlySet<CoarsePos> = new Set(['det']);
const POS_NOUN: ReadonlySet<CoarsePos> = new Set(['noun']);
const POS_PRON: ReadonlySet<CoarsePos> = new Set(['pron']);
const POS_PRON_DET: ReadonlySet<CoarsePos> = new Set(['pron', 'det']);
const POS_VERB: ReadonlySet<CoarsePos> = new Set(['verb']);

const PUNCT_AFTER_WORD = /^["'”’»)]*[.!?;:,…]/;
const PAST_PARTICIPLE = /^(?:ge|be|ver|ont|her).*(?:en|[dt])$/;

const PAST_TENSE_RULE = /\b(?:past|preterite)\b/i;
const FIRST_PERSON_OR_IMPERATIVE_RULE = /\b(?:first-person|1st|imperative)\b/i;
const DIGIT_START = /^\d/;
const CONSONANT_IE_NOUN = /[bcdfghjklmnpqrstvwxz]ie$/;
function isNumeral(word: string | undefined): boolean {
    if (word === undefined) return false;
    return NUMERALS.has(word) || (DIGIT_START.test(word) && word !== '1');
}

function isInflectedAdjPrev(word: string): boolean {
    if (word.length < 4 || !word.endsWith('e') || NON_ADJ_E_WORDS.has(word)) return false;
    if (CONSONANT_IE_NOUN.test(word)) return false;
    if (word.endsWith('de') || word.endsWith('te')) {
        return COMMON_DE_TE_ADJS.has(word) || (word.endsWith('ende') && word.length >= 6);
    }
    return true;
}

function isPreNominalAdjWord(word: string): boolean {
    return isInflectedAdjPrev(word) || UNINFLECTED_PRENOMINAL_ADJS.has(word);
}

function trailingGapAfter(cue: string, words: readonly Word[], idx: number): string {
    return idx + 1 < words.length ? cue.slice(words[idx].end, words[idx + 1].start) : cue.slice(words[idx].end);
}

function separatedAanGovernor(words: readonly Word[], start: number, clauseStart: number): boolean {
    return start - 2 >= clauseStart && AAN_GOVERNORS.has(normalizeTerm(words[start - 2].text).toLowerCase());
}

/**
 * Piggyback lexical context on the redirect read for matched MWEs and ambiguous single words.
 */
export function planDutchNeighborKeys({
    wordForms,
    phrases,
    words,
    ci,
    dutchPlan,
    cue,
    rowsByForm,
}: PlanDutchNeighborKeysInput): string[] {
    if (ci >= dutchPlan.clauseEnd) return [];
    const keys: string[] = [];
    for (const phrase of phrases) {
        const after = phrase.wordIndex + phrase.words;
        if (phrase.words !== 2 || after > dutchPlan.clauseEnd) continue;
        const form = phrase.form.toLowerCase();
        if (!GATED_DUTCH_MWES.has(form) || !rowsByForm.get(phrase.form)?.length) continue;
        const exact = normalizeTerm(words[after].text);
        keys.push(exact);
        const lower = exact.toLowerCase();
        if (exact !== lower) keys.push(lower);
        // Only this construction needs the POS of the intervening word as well.
        if (form === 'aan het' && separatedAanGovernor(words, phrase.wordIndex, dutchPlan.clauseStart)) {
            keys.push(normalizeTerm(words[phrase.wordIndex - 1].text).toLowerCase());
        }
    }

    if (PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, ci))) return keys;
    const lower = normalizeTerm(words[ci].text).toLowerCase();
    if (CLOSED_CLASS_HANDLED.has(lower)) return keys;

    let needsProbe = false;
    for (const form of wordForms) {
        const rows = rowsByForm.get(form);
        if (rows && rows.length > 0 && formNeedsNeighborProbe(form, rows)) {
            needsProbe = true;
            break;
        }
    }
    if (!needsProbe) return keys;

    const r1Exact = normalizeTerm(words[ci + 1].text);
    const r1Lower = r1Exact.toLowerCase();
    const r1Cap = r1Exact !== r1Lower;
    if (r1Cap) {
        keys.push(r1Exact);
    } else if (!NON_NOMINAL_NEIGHBORS.has(r1Lower)) {
        keys.push(r1Exact);
    }

    if (
        ci + 2 <= dutchPlan.clauseEnd &&
        r1Lower.endsWith('e') &&
        (r1Cap || !NON_NOMINAL_NEIGHBORS.has(r1Lower)) &&
        !PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, ci + 1))
    ) {
        const r2Exact = normalizeTerm(words[ci + 2].text);
        const r2Lower = r2Exact.toLowerCase();
        if (r2Exact !== r2Lower) {
            keys.push(r2Exact);
        } else if (!NON_NOMINAL_NEIGHBORS.has(r2Lower)) {
            keys.push(r2Exact);
        }
    }
    return keys;
}

interface DutchMweInput {
    readonly phraseForm: string;
    readonly phraseStartWordIdx: number;
    readonly phraseEndWordIdx: number;
    readonly words: readonly Word[];
    readonly dutchPlan: DutchSeparablePlan;
    readonly cue: string;
    readonly rowsOf: RowsOf;
}

export function shouldDemoteDutchMwe({
    phraseForm,
    phraseStartWordIdx: start,
    phraseEndWordIdx: end,
    words,
    dutchPlan: { clauseStart, clauseEnd },
    cue,
    rowsOf,
}: DutchMweInput): boolean {
    const after = end + 1;
    const lowerAt = (idx: number) => normalizeTerm(words[idx].text).toLowerCase();
    const form = phraseForm.toLowerCase();
    switch (form) {
        case 'aan het': {
            if (after > clauseEnd || /\p{P}/u.test(trailingGapAfter(cue, words, end))) return true;
            const exact = normalizeTerm(words[after].text);
            const lower = exact.toLowerCase();
            if (
                exact !== lower ||
                !((lower.length >= 4 && lower.endsWith('en')) || MONOSYLLABIC_INFINITIVES.has(lower))
            ) {
                return true;
            }
            if (after < clauseEnd && lowerAt(after + 1) === 'van') return true;
            if (start > clauseStart && AAN_GOVERNORS.has(lowerAt(start - 1))) return true;
            if (separatedAanGovernor(words, start, clauseStart)) {
                const bridge = lowerAt(start - 1);
                const isNounOrAdverb = rowsOf(bridge).some((row) => {
                    const pos = parseDefinitionPos(row.definitionTags);
                    return (pos.has('noun') || pos.has('adv')) && definitions(row).some((g) => !isInflectionStub(g));
                });
                if (isNounOrAdverb) return true;
            }
            return !rowsOf(lower).some(
                (r) =>
                    parseDefinitionPos(r.definitionTags).has('verb') && definitions(r).some((g) => !isInflectionStub(g))
            );
        }
        case 'in deze':
        case 'er zijn': {
            if (after > clauseEnd || /\p{P}/u.test(trailingGapAfter(cue, words, end))) return false;
            if (form === 'er zijn' && (start <= clauseStart || ER_ZIJN_OPENERS.has(lowerAt(start - 1)))) {
                return false;
            }
            const neighbor = classifyDutchNeighbor(words, after, clauseStart, rowsOf);
            return neighbor.isNominal || neighbor.isPreNominalAdj;
        }
        case 'als in':
            for (let i = Math.max(clauseStart, start - 8); i < start; i++) {
                if (ALS_IN_COORDINATORS.has(lowerAt(i))) return true;
            }
            return false;
        case 'te weten':
            return start > 0 && !/[,:;(—–\n-]/.test(trailingGapAfter(cue, words, start - 1));
        default:
            return false;
    }
}

function isIdiomAdjGloss(gloss: DefinitionGloss, lower: string): boolean {
    const gm = extractGlossMetadata(gloss);
    if (gm.obsolete || gm.boilerplate || gm.idiom) return true;
    const def = contextText(gloss).definition.trim();
    const colon = def.indexOf(':');
    if (colon > 0 && colon <= 64) {
        const head = def.slice(0, colon).trim().toLowerCase();
        if (/\s/.test(head) && head.split(/[^\p{L}]+/u).includes(lower)) return true;
    }
    return false;
}

function isUnambiguousFiniteRedirect(
    redir: AggregatedRedirect,
    lower: string,
    hasOwnAdjOrAdv: boolean
): boolean {
    if (!redir.finiteVerb || !redir.pastOrNon1sgVerb) return false;
    if (redir.nonRedirectedRules.some((r) => PAST_TENSE_RULE.test(r))) return true;
    if (hasOwnAdjOrAdv || !lower.endsWith('t')) return false;
    if (redir.nonRedirectedRules.some((r) => FIRST_PERSON_OR_IMPERATIVE_RULE.test(r))) return false;
    const targetLower = redir.target.toLowerCase();
    return targetLower !== `${lower}en` && targetLower !== `${lower}ten`;
}

const COMMON_GENDER_DETS: ReadonlySet<string> = new Set(['de', 'deze', 'die']);
const NEUTER_GENDER_DETS: ReadonlySet<string> = new Set(['het', 'dit', 'dat']);
const INDEF_GENDER_DETS: ReadonlySet<string> = new Set(['een', 'geen', 'elk', 'ieder']);
const REFLEXIVE_PRONOUNS: ReadonlySet<string> = new Set(['zich', 'mezelf', 'jezelf', 'zichzelf', 'onszelf']);

function attachDutchWsdSignals(
    basePrior: ContextPrior | undefined,
    {
        topMeta,
        words,
        ci,
        clauseStart,
        clauseEnd,
        cue,
        followedByPunct,
    }: {
        readonly topMeta: readonly SenseMeta[];
        readonly words: readonly Word[];
        readonly ci: number;
        readonly clauseStart: number;
        readonly clauseEnd: number;
        readonly cue: string;
        readonly followedByPunct: boolean;
    }
): ContextPrior | undefined {
    const allowNoun = !basePrior?.preferPossessive && (!basePrior?.preferPos || basePrior.preferPos.has('noun'));
    const allowVerb = !basePrior?.preferPossessive && (!basePrior?.preferPos || basePrior.preferPos.has('verb'));
    if (!allowNoun && !allowVerb) return basePrior;

    let hasCommonNoun = false;
    let hasNeuterNoun = false;
    let hasVerbSense = false;
    for (const m of topMeta) {
        if (m.isStub || m.rowFlags.obsolete) continue;
        if (allowNoun && m.pos.has('noun')) {
            if (m.rowFlags.gender === 'common') hasCommonNoun = true;
            else if (m.rowFlags.gender === 'neuter') hasNeuterNoun = true;
        }
        if (allowVerb && m.pos.has('verb')) hasVerbSense = true;
    }

    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();
    let preferGender: 'common' | 'neuter' | undefined;
    if (allowNoun && hasCommonNoun && hasNeuterNoun && ci > clauseStart) {
        let detIdx = ci - 1;
        let inflectedAdjCount = 0;
        for (let steps = 0; steps < 2 && detIdx > clauseStart; steps++) {
            if (PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, detIdx))) break;
            const w = normalizedLower(detIdx);
            if (isInflectedAdjPrev(w)) {
                inflectedAdjCount++;
                detIdx--;
            } else if (UNINFLECTED_PRENOMINAL_ADJS.has(w)) {
                detIdx--;
            } else {
                break;
            }
        }
        if (detIdx >= clauseStart && !PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, detIdx))) {
            const det = normalizedLower(detIdx);
            if (COMMON_GENDER_DETS.has(det)) preferGender = 'common';
            else if (NEUTER_GENDER_DETS.has(det)) preferGender = 'neuter';
            else if (INDEF_GENDER_DETS.has(det) && inflectedAdjCount > 0) preferGender = 'common';
        }
    }

    let reflexiveClause = false;
    let followingPrep: string | undefined;
    if (allowVerb && hasVerbSense) {
        for (let j = clauseStart; j <= clauseEnd; j++) {
            if (j !== ci && REFLEXIVE_PRONOUNS.has(normalizedLower(j))) {
                reflexiveClause = true;
                break;
            }
        }
        if (ci + 1 <= clauseEnd && !followedByPunct) {
            const next = normalizedLower(ci + 1);
            if (VORFELD_PREPOSITIONS.has(next)) {
                followingPrep = next;
            } else if (
                next === 'zich' &&
                ci + 2 <= clauseEnd &&
                !PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, ci + 1))
            ) {
                const next2 = normalizedLower(ci + 2);
                if (VORFELD_PREPOSITIONS.has(next2)) followingPrep = next2;
            }
        }
    }

    if (preferGender === undefined && !reflexiveClause && followingPrep === undefined) {
        return basePrior;
    }
    return {
        ...basePrior,
        ...(preferGender !== undefined ? { preferGender } : {}),
        ...(reflexiveClause ? { reflexiveClause: true } : {}),
        ...(followingPrep !== undefined ? { followingPrep } : {}),
    };
}

/** Syntactic and morphological POS/lemma prior for Dutch function words and open-class homographs. */
export function buildDutchContextPrior(input: BuildDutchContextPriorInput): ContextPrior | undefined {
    const { top, topMeta, words, ci, dutchPlan, cue } = input;
    const lower = normalizeTerm(words[ci].text).toLowerCase();
    if (top.form.toLowerCase() !== lower) return undefined;

    const followedByPunct = PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, ci));
    const basePrior = buildDutchPosPrior(input, lower, followedByPunct);
    return attachDutchWsdSignals(basePrior, {
        topMeta,
        words,
        ci,
        clauseStart: dutchPlan.clauseStart,
        clauseEnd: dutchPlan.clauseEnd,
        cue,
        followedByPunct,
    });
}

function buildDutchPosPrior(
    { top, topMeta, words, ci, dutchPlan, cue, rowsOf }: BuildDutchContextPriorInput,
    lower: string,
    followedByPunct: boolean
): ContextPrior | undefined {
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();

    const { clauseStart, clauseEnd } = dutchPlan;
    const prev = ci > clauseStart ? normalizedLower(ci - 1) : undefined;
    const next = ci < clauseEnd ? normalizedLower(ci + 1) : undefined;
    const precededByDet = dutchPlan.isPrecededByDeterminer(ci);
    const precededByPrep = prev !== undefined && VORFELD_PREPOSITIONS.has(prev);

    const trailingAfter = (i: number) => trailingGapAfter(cue, words, i);

    const hasCopulaEarlier = () => {
        for (let i = clauseStart; i < ci; i++) {
            if (FINITE_COPULAS.has(normalizedLower(i))) return true;
        }
        return false;
    };

    // 1. Prepositions
    if (CONTEXT_PREPOSITIONS.has(lower)) {
        if (lower === 'volgens') return { preferPos: POS_ADP };
        if ((lower === 'bij' || lower === 'voor' || lower === 'met') && precededByDet) {
            return { preferPos: POS_NOUN };
        }
        if (
            (lower === 'naar' || lower === 'op') &&
            ((precededByDet && next !== undefined) ||
                (prev !== undefined && DEGREE_ADVERBS.has(prev)) ||
                (ci === clauseEnd && hasCopulaEarlier()))
        ) {
            return { preferPos: POS_ADJ };
        }
        if (
            next !== undefined &&
            next !== 'te' &&
            !HELPER_VERBS.has(next) &&
            !HARD_CLAUSE_BREAK_WORDS.has(next) &&
            next !== 'en' &&
            !followedByPunct
        ) {
            return { preferPos: POS_ADP };
        }
        return undefined;
    }

    // 2. `het` (`det`/`artic` vs `pron`)
    if (lower === 'het') {
        if (next === undefined || followedByPunct) return { preferPos: POS_PRON };
        if (precededByPrep) return { preferPos: POS_DET };
        const nextText = words[ci + 1].text;
        if (nextText !== nextText.toLowerCase()) return { preferPos: POS_DET };
        if (HET_PRONOUN_FOLLOWERS.has(next)) return { preferPos: POS_PRON };
        return { preferPos: POS_DET };
    }

    // 3. `een` (`det`/`artic` vs `num`/`n`)
    if (lower === 'een') {
        if (next === 'van' || next === 'of' || next === 'tot') return undefined;
        return { preferPos: POS_DET };
    }

    // 4. `zijn` (possessive `pron poss`/`det poss` vs `verb`)
    if (lower === 'zijn') {
        const blockedPrev = prev !== undefined && ZIJN_VERB_PREVS.has(prev);
        if (
            !blockedPrev &&
            next !== undefined &&
            !followedByPunct &&
            (precededByPrep || (!ZIJN_NON_NOMINAL_NEXT.has(next) && !PAST_PARTICIPLE.test(next)))
        ) {
            return { preferPossessive: true };
        }
        return { preferPos: POS_VERB };
    }

    // 5. `haar`, `ons`, `hun` (possessive vs personal pronoun / noun)
    if (lower === 'haar' || lower === 'ons' || lower === 'hun') {
        if (
            precededByPrep &&
            next !== undefined &&
            !followedByPunct &&
            !HELPER_VERBS.has(next) &&
            !VORFELD_PREPOSITIONS.has(next) &&
            !HARD_CLAUSE_BREAK_WORDS.has(next) &&
            next !== 'en' &&
            !CLAUSE_PRONOUNS.has(next) &&
            !OBJECT_PRONOUNS.has(next) &&
            next !== 'zich' &&
            !SEPARABLE_PARTICLES.has(next)
        ) {
            return { preferPossessive: true };
        }
        return undefined;
    }

    // 6. `dat` (`conj` vs `pron`/`det`)
    if (lower === 'dat') {
        if (
            ci > clauseStart &&
            !precededByPrep &&
            next !== undefined &&
            !followedByPunct &&
            (SUBJECT_PRONOUNS.has(next) ||
                next === 'er' ||
                next === 'men' ||
                DETERMINERS.has(next) ||
                next === 'niet' ||
                next === 'ook')
        ) {
            return { preferPos: POS_CONJ };
        }
        if (
            precededByPrep ||
            (ci === clauseStart && next !== undefined && (FINITE_COPULAS.has(next) || HELPER_VERBS.has(next)))
        ) {
            return { preferPos: POS_PRON_DET };
        }
        return undefined;
    }

    // 7. High-frequency adverbs & conjunctions
    switch (lower) {
        case 'niet':
            return precededByDet ? undefined : { preferPos: POS_ADV };
        case 'vaak':
            return { preferPos: POS_ADV_ADJ };
        case 'zeer':
            return precededByDet || (prev !== undefined && ZEER_DOEN_VERBS.has(prev))
                ? undefined
                : { preferPos: POS_ADV };
        case 'eens':
            return prev === 'het' || next === 'met' ? undefined : { preferPos: POS_ADV };
        case 'even':
            return precededByDet ? undefined : { preferPos: POS_ADV };
        case 'en':
            return { preferPos: POS_CONJ };
        case 'maar':
            if (ci === clauseStart || prev === undefined || (next !== undefined && NEW_SUBJECT.has(next))) {
                return { preferPos: POS_CONJ };
            }
            return { preferPos: POS_ADV };
        case 'toen':
            if (
                next !== undefined &&
                !followedByPunct &&
                (SUBJECT_PRONOUNS.has(next) || DETERMINERS.has(next) || next === 'er')
            ) {
                return { preferPos: POS_CONJ };
            }
            return { preferPos: POS_ADV };
        case 'nu':
            if (
                ci === clauseStart &&
                next !== undefined &&
                !followedByPunct &&
                (SUBJECT_PRONOUNS.has(next) || DETERMINERS.has(next))
            ) {
                return undefined;
            }
            return { preferPos: POS_ADV };
        default:
            break;
    }

    // Open-class morphological homograph rules.
    let hasModernOwn = false;
    let hasOwnDet = false;
    let hasOwnDetOrPron = false;
    let hasOwnAdpOrConj = false;
    let hasOwnNoun = false;
    let hasOwnPropn = false;
    let hasOwnVerb = false;
    let hasOwnAdj = false;
    let hasOwnAdv = false;
    let hasOwnNonVerb = false;
    let hasAdjRedirect = false;
    let hasPastParticipleRedirect = false;
    let hasVerbRedirect = false;
    let hasFiniteVerbRedirect = false;
    let hasPluralRedirect = false;
    const finiteVerbRedirects: AggregatedRedirect[] = [];

    for (let i = 0; i < top.senses.length; i++) {
        const s = top.senses[i];
        const m = topMeta[i];
        if (m.isStub || m.rowFlags.obsolete) continue;
        if (s.via === undefined) {
            hasModernOwn = true;
            if (m.pos.has('det')) hasOwnDet = true;
            if (m.pos.has('det') || m.pos.has('pron')) hasOwnDetOrPron = true;
            if (m.pos.has('adp') || m.pos.has('conj')) hasOwnAdpOrConj = true;
            if (m.pos.has('noun')) hasOwnNoun = true;
            if (m.pos.has('propn')) hasOwnPropn = true;
            if (m.pos.has('verb')) hasOwnVerb = true;
            if (m.pos.has('adj')) hasOwnAdj = true;
            if (m.pos.has('adv')) hasOwnAdv = true;
            if (m.pos.size === 0 || !m.pos.has('verb')) hasOwnNonVerb = true;
        } else {
            const r = m.redirect;
            if (!r) continue;
            if ((r.adjInflection || r.comparativeOrSuperlative) && posCompatible(POS_ADJ, m.pos)) {
                hasAdjRedirect = true;
            }
            if (r.pastParticiple && posCompatible(POS_VERB, m.pos)) {
                hasPastParticipleRedirect = true;
            }
            if ((r.verbInflection || m.pos.has('verb')) && posCompatible(POS_VERB, m.pos)) {
                hasVerbRedirect = true;
            }
            if (r.finiteVerb && posCompatible(POS_VERB, m.pos)) {
                hasFiniteVerbRedirect = true;
                finiteVerbRedirects.push(r);
            }
            if (r.plural && posCompatible(POS_NOUN, m.pos)) {
                hasPluralRedirect = true;
            }
        }
    }

    const hasCompetingRedirects =
        !hasModernOwn &&
        ((hasPluralRedirect && (hasPastParticipleRedirect || hasAdjRedirect || hasVerbRedirect)) ||
            (CORE_VERB_FORMS.has(lower) && hasVerbRedirect));
    if (!hasModernOwn && !hasCompetingRedirects) return undefined;

    const hasUnambiguousFiniteVerbRedirect = finiteVerbRedirects.some((r) =>
        isUnambiguousFiniteRedirect(r, lower, hasOwnAdj || hasOwnAdv)
    );

    let cachedRightNominal: boolean | undefined;
    const isRightNominal = (): boolean => {
        if (cachedRightNominal !== undefined) return cachedRightNominal;
        if (followedByPunct || ci + 1 > clauseEnd) {
            cachedRightNominal = false;
            return false;
        }
        const r1 = classifyDutchNeighbor(words, ci + 1, clauseStart, rowsOf);
        if (r1.isNominal) {
            cachedRightNominal = true;
            return true;
        }
        if (r1.isPreNominalAdj && ci + 2 <= clauseEnd && !PUNCT_AFTER_WORD.test(trailingAfter(ci + 1))) {
            cachedRightNominal = classifyDutchNeighbor(words, ci + 2, clauseStart, rowsOf).isNominal;
            return cachedRightNominal;
        }
        cachedRightNominal = false;
        return false;
    };

    const isStrictDetBefore = (idx: number): boolean => {
        if (idx - 1 >= clauseStart) {
            const d1 = normalizedLower(idx - 1);
            if (NON_PRONOUN_DETERMINERS.has(d1)) return true;
            if (
                PRONOUN_DETERMINERS.has(d1) &&
                idx - 2 >= clauseStart &&
                VORFELD_PREPOSITIONS.has(normalizedLower(idx - 2))
            ) {
                return true;
            }
        }
        if (idx - 2 >= clauseStart && isPreNominalAdjWord(normalizedLower(idx - 1))) {
            const d2 = normalizedLower(idx - 2);
            if (NON_PRONOUN_DETERMINERS.has(d2)) return true;
            if (
                PRONOUN_DETERMINERS.has(d2) &&
                idx - 3 >= clauseStart &&
                VORFELD_PREPOSITIONS.has(normalizedLower(idx - 3))
            ) {
                return true;
            }
        }
        return false;
    };

    const isNounDetBefore = (idx: number): boolean => {
        if (isStrictDetBefore(idx)) return true;
        if (idx - 1 >= clauseStart) {
            const d1 = normalizedLower(idx - 1);
            if (d1 === 'haar' || d1 === 'ons' || d1 === 'zijn') {
                if (d1 !== 'zijn' || !(idx - 2 >= clauseStart && ZIJN_SUBJECTS.has(normalizedLower(idx - 2)))) {
                    return true;
                }
            }
        }
        return false;
    };

    const hasRealOwnAdj = (): boolean => {
        if (!hasOwnAdj) return false;
        for (let i = 0; i < top.senses.length; i++) {
            const s = top.senses[i];
            const m = topMeta[i];
            if (s.via === undefined && !m.isStub && !m.rowFlags.obsolete && m.pos.has('adj')) {
                if (!isIdiomAdjGloss(s.glosses[0], lower)) return true;
            }
        }
        return false;
    };

    // 3a. Pre-nominal `-e` adjectives & `Nederlands`/`laatste`/`beste`/`ander`
    const allowRule3aOnCoreVerb =
        !CORE_VERB_FORMS.has(lower) || isNounDetBefore(ci) || precededByPrep || (lower === 'wilde' && ci === clauseStart);
    if (
        hasModernOwn &&
        !hasOwnDet &&
        !CLOSED_CLASS_PRONDET.has(lower) &&
        allowRule3aOnCoreVerb &&
        (hasAdjRedirect || (hasOwnAdj && (hasOwnNoun || hasOwnPropn))) &&
        isRightNominal()
    ) {
        if (hasAdjRedirect && !hasRealOwnAdj()) {
            return { preferPos: POS_ADJ, allowRedirectOverrideOwn: true, preferRedirectKind: 'adj' };
        }
        if (hasOwnAdj && (hasOwnNoun || hasOwnPropn) && hasRealOwnAdj()) {
            return { preferPos: POS_ADJ };
        }
    }

    // 3b. Auxiliary-governed past participles (`gemaakt`, `gespeeld`, `gehouden`, `gehad`, `genoemd`, `geboden`, ...)
    if (hasPastParticipleRedirect && !hasOwnDetOrPron && (hasModernOwn || hasPluralRedirect || hasAdjRedirect)) {
        const blockedByDet = isStrictDetBefore(ci) || (prev === 'het' && ci - 1 === clauseStart && hasOwnNoun);
        const blockedByDegree = prev !== undefined && PARTICIPLE_DEGREE_ADVERBS.has(prev);
        if (!blockedByDet && !blockedByDegree && !isRightNominal()) {
            let hasHebben = false;
            let hasWorden = false;
            let hasZijn = false;
            for (let j = clauseStart; j <= clauseEnd; j++) {
                if (j === ci) continue;
                const w = normalizedLower(j);
                if (AUX_HEBBEN.has(w)) {
                    hasHebben = true;
                } else if (AUX_WORDEN.has(w)) {
                    hasWorden = true;
                } else if (AUX_ZIJN.has(w)) {
                    if (
                        w !== 'zijn' ||
                        j === clauseStart ||
                        !VORFELD_PREPOSITIONS.has(normalizedLower(j - 1)) ||
                        normalizedLower(j - 1) === 'te'
                    ) {
                        hasZijn = true;
                    }
                }
            }
            if (hasHebben || ((hasWorden || hasZijn) && !STATIVE_PARTICIPLE_ADJS.has(lower))) {
                return { preferPos: POS_VERB, allowRedirectOverrideOwn: true, preferRedirectKind: 'pastParticiple' };
            }
        }
    }

    // 3c. Core VERB_FORMS + positive-evidence finite-verb redirects
    if (CORE_VERB_FORMS.has(lower) && hasVerbRedirect) {
        const isAdjCoreVerb = lower === 'laat' || lower === 'heet' || lower === 'bleek';
        const blockedAdjCore =
            isAdjCoreVerb &&
            ((prev !== undefined && PARTICIPLE_DEGREE_ADVERBS.has(prev)) ||
                (lower === 'laat' && prev === 'hoe') ||
                (hasCopulaEarlier() && (followedByPunct || next === undefined)));
        if (
            !blockedAdjCore &&
            (lower === 'is' ||
                lower === 'waren' ||
                lower === 'wilden' ||
                (!isNounDetBefore(ci) && !precededByPrep && !(prev !== undefined && isInflectedAdjPrev(prev))))
        ) {
            if (lower === 'was' || lower === 'waren') {
                return { preferPos: POS_VERB, allowRedirectOverrideOwn: true, preferLemmas: ZIJN_PREFER };
            }
            return { preferPos: POS_VERB, allowRedirectOverrideOwn: true };
        }
    }

    if (
        hasModernOwn &&
        !CORE_VERB_FORMS.has(lower) &&
        hasFiniteVerbRedirect &&
        hasOwnNonVerb &&
        !hasOwnDetOrPron &&
        !hasOwnAdpOrConj &&
        !precededByDet &&
        !precededByPrep &&
        !isNumeral(prev) &&
        !(prev !== undefined && isInflectedAdjPrev(prev)) &&
        !(prev !== undefined && QUANTIFIERS.has(prev))
    ) {
        const hasSubjectCue =
            (prev !== undefined && FINITE_VERB_PREV_SUBJECTS.has(prev)) ||
            (!followedByPunct && next !== undefined && FINITE_VERB_NEXT_SUBJECTS.has(next));
        const hasImperativeCue =
            ci === clauseStart &&
            !followedByPunct &&
            next !== undefined &&
            (DETERMINERS.has(next) ||
                OBJECT_PRONOUNS.has(next) ||
                IMPERATIVE_NEXT_ADVERBS.has(next) ||
                (COMMON_IMPERATIVES.has(lower) && IMPERATIVE_NEXT_PREPS.has(next)));
        const blockedPredicative =
            (hasOwnAdj || hasOwnAdv) &&
            ((prev !== undefined && PARTICIPLE_DEGREE_ADVERBS.has(prev)) ||
                (hasCopulaEarlier() && (followedByPunct || next === undefined)));
        const hasPastOrTFiniteCue = hasUnambiguousFiniteVerbRedirect && !blockedPredicative;

        if (hasSubjectCue || hasImperativeCue || hasPastOrTFiniteCue) {
            return { preferPos: POS_VERB, allowRedirectOverrideOwn: true, preferRedirectKind: 'finiteVerb' };
        }
    }

    // 3d. Plural nouns vs own infinitives (or competing redirect-only participles/adjs like `gewassen`, `ouders`)
    const ownVerbVsPlural =
        hasModernOwn && hasOwnVerb && !hasOwnNoun && lower.endsWith('en') && lower.length >= 4 && hasPluralRedirect;
    const redirectOnlyVsPlural =
        !hasModernOwn && hasPluralRedirect && (hasPastParticipleRedirect || hasAdjRedirect || hasVerbRedirect);
    if (
        (ownVerbVsPlural || redirectOnlyVsPlural) &&
        prev !== undefined &&
        prev !== 'te' &&
        prev !== 'het' &&
        prev !== 'een'
    ) {
        const hasModalEarlier = () => {
            for (let i = clauseStart; i < ci; i++) {
                if (MODAL_INFINITIVE_TRIGGERS.has(normalizedLower(i))) return true;
            }
            return false;
        };
        const prevIsDieDet =
            prev === 'die' &&
            (ci - 1 === clauseStart || (ci - 2 >= clauseStart && VORFELD_PREPOSITIONS.has(normalizedLower(ci - 2))));
        const prevIsHaarDet =
            prev === 'haar' &&
            (ci - 1 === clauseStart ||
                (ci - 2 >= clauseStart && VORFELD_PREPOSITIONS.has(normalizedLower(ci - 2))) ||
                !(ci === clauseEnd && hasModalEarlier()));
        const prevIsPluralDet =
            (PLURAL_DETERMINERS.has(prev) &&
                !(MODAL_SENSITIVE_PLURAL_DETS.has(prev) && ci === clauseEnd && hasModalEarlier())) ||
            prevIsDieDet ||
            prevIsHaarDet;

        if (prevIsPluralDet || isNumeral(prev) || isInflectedAdjPrev(prev)) {
            return { preferPos: POS_NOUN, allowRedirectOverrideOwn: true, preferRedirectKind: 'plural' };
        }
    }

    // 3d (part 2). `DET + adj/noun` homographs (`favoriet`, `fout`, `ronde`, `kwaad`, `goed`, `recht`, `licht`)
    if (
        hasModernOwn &&
        !hasOwnDetOrPron &&
        hasOwnNoun &&
        hasOwnAdj &&
        isStrictDetBefore(ci) &&
        (ci === clauseEnd || followedByPunct || !isRightNominal())
    ) {
        return { preferPos: POS_NOUN };
    }

    return undefined;
}
