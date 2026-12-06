import {
    CLAUSE_PRONOUNS,
    DETERMINERS,
    FINITE_COPULAS,
    HARD_CLAUSE_BREAK_WORDS,
    HELPER_VERBS,
    NEW_SUBJECT,
    OBJECT_PRONOUNS,
    SEPARABLE_PARTICLES,
    SUBJECT_PRONOUNS,
    VORFELD_PREPOSITIONS,
    ZIJN_SUBJECTS,
} from '@project/common/term-dictionary/dutch-lexicon';
import type { DutchSeparablePlan } from '@project/common/term-dictionary/dutch-separable';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { Candidate, Word } from '@project/common/term-dictionary/lookup';
import type { CoarsePos } from '@project/common/term-dictionary/wty-metadata';

export interface ContextPrior {
    readonly preferPos?: ReadonlySet<CoarsePos>;
    readonly preferPossessive?: boolean;
}

export interface BuildDutchContextPriorInput {
    readonly top: Candidate;
    readonly words: readonly Word[];
    readonly ci: number;
    readonly dutchPlan: DutchSeparablePlan;
    readonly cue: string;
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

const CONTEXT_PREPOSITIONS: ReadonlySet<string> = new Set([
    ...[...VORFELD_PREPOSITIONS].filter((w) => w !== 'te'),
    'behalve',
    'vanwege',
    'jegens',
    'via',
    'per',
    'dankzij',
    'ondanks',
]);

const DEGREE_ADVERBS: ReadonlySet<string> = new Set(['heel', 'erg', 'zeer', 'zo', 'vrij', 'nogal']);

const HET_PRONOUN_FOLLOWERS: ReadonlySet<string> = new Set([
    ...HELPER_VERBS,
    ...FINITE_COPULAS,
    ...HARD_CLAUSE_BREAK_WORDS,
    ...VORFELD_PREPOSITIONS,
    ...CLAUSE_PRONOUNS,
    ...OBJECT_PRONOUNS,
    'zich',
    'haar',
    'ons',
    'hun',
    'elkaar',
    'dat',
    'dit',
    'die',
    'deze',
    'de',
    'een',
    'wat',
    'wie',
    'hoe',
    'waarom',
    'en',
    'als',
    'dan',
    'dus',
    'toen',
    'blijkt',
    'bleek',
    'klopt',
    'klopte',
    'doet',
    'deed',
    'maakt',
    'maakte',
    'geeft',
    'gaf',
    'neemt',
    'nam',
    'ziet',
    'zag',
    'zegt',
    'zei',
    'voelt',
    'voelde',
    'hangt',
    'hing',
    'ligt',
    'lag',
    'staat',
    'stond',
    'zit',
    'zat',
    'loopt',
    'liep',
    'valt',
    'viel',
    'duurt',
    'duurde',
    'regent',
    'regende',
    'sneeuwt',
    'sneeuwde',
    'gebeurt',
    'gebeurde',
    'werkt',
    'werkte',
    'lukt',
    'lukte',
    'scheelt',
    'betekent',
    'kost',
    'kostte',
    'klinkt',
    'klonk',
    'draait',
    'geldt',
    'gold',
    'betreft',
    'helpt',
    'hielp',
    'hoeft',
    'hoefde',
    'past',
    'paste',
    'schijnt',
    'scheen',
    'bevalt',
    'beviel',
    'spijt',
    'stopt',
    'stopte',
    'begint',
    'begon',
    'niet',
    'wel',
    'toch',
    'ook',
    'nog',
    'al',
    'maar',
    'nu',
    'eens',
    'even',
    'nooit',
    'altijd',
    'soms',
    'vaak',
    'weer',
    'daar',
    'hier',
    'zelf',
    'alleen',
    'gewoon',
    'echt',
    'heel',
    'erg',
    'zeer',
    'zo',
    'nogal',
    'vrij',
    'bijna',
    'misschien',
    'waarschijnlijk',
    'natuurlijk',
    'inderdaad',
    'eigenlijk',
    'immers',
    'echter',
    'steeds',
    'snel',
    'goed',
    'beter',
    'slecht',
    'graag',
    'liever',
    'zeker',
    'vast',
    'mee',
    'af',
    'weg',
    'toe',
    'terug',
    'samen',
    'gedaan',
    'gezien',
    'gezegd',
    'gemaakt',
    'gehoord',
    'gehad',
    'geweest',
    'geworden',
    'genomen',
    'gegeven',
    'gekregen',
    'gedacht',
    'gevonden',
    'geprobeerd',
    'gekocht',
    'gebracht',
]);

const ZIJN_VERB_PREVS: ReadonlySet<string> = new Set([
    ...ZIJN_SUBJECTS,
    'het',
    'kan',
    'kon',
    'konden',
    'kunnen',
    'moet',
    'moest',
    'moesten',
    'moeten',
    'wil',
    'wilde',
    'wilden',
    'willen',
    'zal',
    'zou',
    'zouden',
    'zullen',
    'mag',
    'mocht',
    'mochten',
    'mogen',
    'te',
    'geweest',
]);

const ZIJN_NON_NOMINAL_NEXT: ReadonlySet<string> = new Set([
    ...VORFELD_PREPOSITIONS,
    ...HARD_CLAUSE_BREAK_WORDS,
    ...HELPER_VERBS,
    ...CLAUSE_PRONOUNS,
    ...OBJECT_PRONOUNS,
    'en',
    'als',
    'dat',
    'dit',
    'die',
    'deze',
    'zich',
    'niet',
    'ook',
    'nog',
    'wel',
    'al',
    'toch',
    'maar',
    'dan',
    'nu',
    'hier',
    'daar',
]);

const ZEER_DOEN_VERBS: ReadonlySet<string> = new Set(['doet', 'doen', 'deed', 'deden', 'gedaan']);

/** Zero-IO syntactic POS/possessive prior for Dutch closed-class function words. */
export function buildDutchContextPrior({
    top,
    words,
    ci,
    dutchPlan,
    cue,
}: BuildDutchContextPriorInput): ContextPrior | undefined {
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();
    const lower = normalizedLower(ci);
    if (top.form.toLowerCase() !== lower) return undefined;

    const { clauseStart, clauseEnd } = dutchPlan;
    const prev = ci > clauseStart ? normalizedLower(ci - 1) : undefined;
    const next = ci < clauseEnd ? normalizedLower(ci + 1) : undefined;
    const precededByDet = dutchPlan.isPrecededByDeterminer(ci);
    const precededByPrep = prev !== undefined && VORFELD_PREPOSITIONS.has(prev);

    const trailingAfter = (i: number) =>
        i + 1 < words.length ? cue.slice(words[i].end, words[i + 1].start) : cue.slice(words[i].end);
    const followedByPunct = PUNCT_AFTER_WORD.test(trailingAfter(ci));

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
            return undefined;
    }
}
