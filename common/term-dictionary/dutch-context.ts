import {
    CLAUSE_PRONOUNS,
    COMMON_IMPERATIVES,
    DETERMINERS,
    FINITE_COPULAS,
    HARD_CLAUSE_BREAK_WORDS,
    HELPER_VERBS,
    NEW_SUBJECT,
    OBJECT_PRONOUNS,
    PRONOUN_DETERMINERS,
    PURE_SUBJECT_PRONOUNS,
    SEPARABLE_PARTICLES,
    SUBJECT_PRONOUNS,
    UNINFLECTED_PRENOMINAL_ADJS,
    VORFELD_PREPOSITIONS,
    ZIJN_SUBJECTS,
} from '@project/common/term-dictionary/dutch-lexicon';
import type { DutchSeparablePlan } from '@project/common/term-dictionary/dutch-separable';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { RowsOf, SenseMeta } from '@project/common/term-dictionary/form-resolver';
import { contextText, extractGlossMetadata } from '@project/common/term-dictionary/gloss-content';
import type { Candidate, DefinitionGloss, TermRow, Word } from '@project/common/term-dictionary/lookup';
import {
    parseDefinitionPos,
    posCompatible,
    rowHasModernDefinition,
} from '@project/common/term-dictionary/wty-metadata';
import type { AggregatedRedirect, CoarsePos } from '@project/common/term-dictionary/wty-metadata';

export interface ContextPrior {
    readonly preferPos?: ReadonlySet<CoarsePos>;
    readonly preferPossessive?: boolean;
    readonly allowRedirectOverrideOwn?: boolean;
    readonly preferRedirectKind?: 'adj' | 'pastParticiple' | 'finiteVerb' | 'plural';
    readonly preferLemmas?: ReadonlyMap<string, number>;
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
    readonly wordForms: readonly string[];
    readonly words: readonly Word[];
    readonly ci: number;
    readonly dutchPlan: DutchSeparablePlan;
    readonly cue: string;
    readonly rowsByForm: ReadonlyMap<string, readonly TermRow[]>;
}

export interface NeighborClass {
    readonly isNominal: boolean;
    readonly isPreNominalAdj: boolean;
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

const CLOSED_CLASS_HANDLED: ReadonlySet<string> = new Set([
    ...CONTEXT_PREPOSITIONS,
    'het',
    'een',
    'zijn',
    'haar',
    'ons',
    'hun',
    'dat',
    'niet',
    'vaak',
    'zeer',
    'eens',
    'even',
    'en',
    'maar',
    'toen',
    'nu',
]);

const NON_NOMINAL_NEIGHBORS: ReadonlySet<string> = new Set([
    ...HELPER_VERBS,
    ...VORFELD_PREPOSITIONS,
    ...HARD_CLAUSE_BREAK_WORDS,
    ...CLAUSE_PRONOUNS,
    ...OBJECT_PRONOUNS,
    'en',
    'als',
    'dan',
    'dat',
    'die',
    'te',
    'de',
    'het',
    'een',
    'dit',
    'deze',
    'zich',
    'elkaar',
    'niet',
    'ook',
    'nog',
    'wel',
    'al',
    'toch',
    'nu',
    'toen',
    'dus',
    'hier',
    'daar',
    'zo',
    'erg',
    'heel',
    'zeer',
    'vaak',
    'soms',
    'altijd',
    'nooit',
    'weer',
    'echt',
    'gewoon',
    'zelf',
    'alleen',
    'eens',
    'even',
    'steeds',
    'echter',
    'immers',
    'hoe',
    'wie',
    'wat',
    'waarom',
    'wanneer',
    'zoals',
    'alsof',
    'tenzij',
    'indien',
    'welk',
    'welke',
    'elk',
    'elke',
    'ieder',
    'iedere',
    'alle',
    'sommige',
    'enkele',
    'meerdere',
    'beide',
    'enige',
    'zulke',
    'geen',
    'mijn',
    'jouw',
    'zijn',
    'onze',
    'hun',
    'uw',
    'veel',
    'weinig',
]);

const AUX_HEBBEN: ReadonlySet<string> = new Set(['heb', 'hebt', 'heeft', 'had', 'hadden', 'hebben']);
const AUX_WORDEN: ReadonlySet<string> = new Set(['word', 'wordt', 'werd', 'werden', 'worden']);
const AUX_ZIJN: ReadonlySet<string> = new Set(['ben', 'bent', 'is', 'was', 'waren', 'zijn']);

const STATIVE_PARTICIPLE_ADJS: ReadonlySet<string> = new Set([
    'bekend',
    'open',
    'dicht',
    'gesloten',
    'tevreden',
    'verliefd',
    'bang',
    'klaar',
    'verbaasd',
    'bezorgd',
    'gewend',
    'beroemd',
    'geliefd',
    'besloten',
    'vermoeid',
    'geschikt',
    'verkeerd',
    'gespannen',
    'ontspannen',
    'geïnteresseerd',
    'getrouwd',
    'gescheiden',
    'overtuigd',
    'teleurgesteld',
    'gefrustreerd',
    'verrast',
    'ongelukkig',
    'afgelopen',
    'uitverkocht',
]);

const PARTICIPLE_DEGREE_ADVERBS: ReadonlySet<string> = new Set([
    ...DEGREE_ADVERBS,
    'tamelijk',
    'redelijk',
    'volledig',
    'helemaal',
    'te',
    'behoorlijk',
    'enorm',
    'bijzonder',
    'buitengewoon',
    'uiterst',
    'relatief',
    'hoe',
]);

const CORE_VERB_FORMS: ReadonlySet<string> = new Set([
    'was',
    'waren',
    'is',
    'ben',
    'bent',
    'kan',
    'moet',
    'wil',
    'kom',
    'krijg',
    'maak',
    'staat',
    'lag',
    'heet',
    'laat',
    'bleek',
    'wilde',
    'wilden',
    'won',
    'weet',
]);

const ZIJN_PREFER: ReadonlyMap<string, number> = new Map([
    ['zijn', 2],
    ['wezen', 1],
]);

const FINITE_VERB_PREV_SUBJECTS: ReadonlySet<string> = new Set([...PURE_SUBJECT_PRONOUNS, 'ze', 'u', 'men']);
const FINITE_VERB_NEXT_SUBJECTS: ReadonlySet<string> = new Set([...SUBJECT_PRONOUNS, 'men']);

const IMPERATIVE_NEXT_ADVERBS: ReadonlySet<string> = new Set([
    'nou',
    'maar',
    'eens',
    'even',
    'hier',
    'daar',
    'niet',
    'nooit',
    'eerst',
    'snel',
    'goed',
    'stil',
    'af',
    'weg',
    'mee',
    'binnen',
    'terug',
]);

const IMPERATIVE_NEXT_PREPS: ReadonlySet<string> = new Set(['op', 'uit', 'naar', 'voor', 'in', 'aan']);

const MODAL_INFINITIVE_TRIGGERS: ReadonlySet<string> = new Set([
    'wil',
    'wilde',
    'wilden',
    'willen',
    'moet',
    'moest',
    'moesten',
    'moeten',
    'kan',
    'kon',
    'konden',
    'kunnen',
    'zal',
    'zou',
    'zouden',
    'zullen',
    'mag',
    'mocht',
    'mochten',
    'mogen',
    'ga',
    'gaat',
    'ging',
    'gingen',
    'gaan',
    'blijf',
    'blijft',
    'bleef',
    'bleven',
    'blijven',
    'laat',
    'liet',
    'lieten',
    'laten',
]);

const NON_PRONOUN_DETERMINERS: ReadonlySet<string> = new Set([
    'de',
    'een',
    'mijn',
    'jouw',
    'onze',
    'hun',
    'uw',
    'elk',
    'elke',
    'ieder',
    'iedere',
    'geen',
    "zo'n",
    'deze',
]);

const PLURAL_DETERMINERS: ReadonlySet<string> = new Set([
    'de',
    'deze',
    'mijn',
    'jouw',
    'zijn',
    'onze',
    'hun',
    'uw',
    'alle',
    'veel',
    'vele',
    'weinig',
    'weinige',
    'meerdere',
    'sommige',
    'enkele',
    'verschillende',
    'enige',
    'beide',
    'welke',
    'geen',
    'dergelijke',
    'zulke',
    'talloze',
    'diverse',
    'talrijke',
]);

const MODAL_SENSITIVE_PLURAL_DETS: ReadonlySet<string> = new Set(['veel', 'weinig', 'haar']);

const QUANTIFIERS: ReadonlySet<string> = new Set([
    'veel',
    'weinig',
    'meer',
    'minder',
    'genoeg',
    'alle',
    'elke',
    'enige',
    'sommige',
    'meerdere',
    'enkele',
    'beide',
    'vele',
    'weinige',
    'verschillende',
    'diverse',
    'talloze',
    'talrijke',
]);

const NUMERALS: ReadonlySet<string> = new Set([
    'twee',
    'drie',
    'vier',
    'vijf',
    'zes',
    'zeven',
    'acht',
    'negen',
    'tien',
    'elf',
    'twaalf',
    'dertien',
    'veertien',
    'vijftien',
    'zestien',
    'zeventien',
    'achttien',
    'negentien',
    'twintig',
    'dertig',
    'veertig',
    'vijftig',
    'zestig',
    'zeventig',
    'tachtig',
    'negentig',
    'honderd',
    'duizend',
    'miljoen',
    'miljard',
    'paar',
    'aantal',
    'tientallen',
    'honderden',
    'duizenden',
    'miljoenen',
]);

const NON_ADJ_E_WORDS: ReadonlySet<string> = new Set([
    'deze',
    'die',
    'welke',
    'onze',
    'jullie',
    'we',
    'ze',
    'me',
    'je',
    'te',
    'hoe',
    'wie',
    'alle',
    'enkele',
    'sommige',
    'meerdere',
    'beide',
    'vele',
    'weinige',
    'enige',
    'zulke',
    'elke',
    'iedere',
    'behalve',
    'vanwege',
    'waarmee',
    'daarmee',
    'hiermee',
    'mee',
    'toe',
    'tenminste',
    'tenslotte',
    'derhalve',
    'alsmede',
    'mede',
    'terwille',
    'tenzij',
]);

const COMMON_DE_TE_ADJS: ReadonlySet<string> = new Set([
    'grote',
    'goede',
    'oude',
    'tweede',
    'derde',
    'vierde',
    'vijfde',
    'zesde',
    'zevende',
    'achtste',
    'negende',
    'tiende',
    'eerste',
    'laatste',
    'beste',
    'meeste',
    'minste',
    'grootste',
    'kleinste',
    'oudste',
    'jongste',
    'hoogste',
    'laagste',
    'langste',
    'kortste',
    'sterkste',
    'zwakste',
    'snelste',
    'mooiste',
    'belangrijkste',
    'bekendste',
    'nieuwste',
    'korte',
    'harde',
    'brede',
    'rode',
    'zwarte',
    'witte',
    'vaste',
    'echte',
    'slechte',
    'lichte',
    'zachte',
    'natte',
    'koude',
    'wilde',
    'vreemde',
    'gezonde',
    'ronde',
    'platte',
    'gladde',
    'verkeerde',
    'bepaalde',
    'bekende',
    'beroemde',
    'geopende',
    'uitstekende',
    'verschillende',
    'uiteenlopende',
]);

const PAST_TENSE_RULE = /\b(?:past|preterite)\b/i;
const FIRST_PERSON_OR_IMPERATIVE_RULE = /\b(?:first-person|1st|imperative)\b/i;
const DIGIT_START = /^\d/;
const CONSONANT_IE_NOUN = /[bcdfghjklmnpqrstvwxz]ie$/;
const REDIRECTED_FROM_RULE = /^redirected\s+from\b/i;
const OBSOLETE_REDIRECT_RULE = /\b(?:obsolete|archaic|misspelling|alt-of)\b/i;
const VERB_REDIRECT_RULE =
    /^(?:v[ti]?|verb)$|\b(?:indicative|subjunctive|imperative|conditional|first-person|second-person|third-person|1st|2nd|3rd|present|past|imperfect|preterite|future|subordinate-clause|dependent-clause|main-clause|inversion|participle|gerund|infinitive)\b/i;
const NEEDS_PROBE_REDIRECT =
    /^(?:adj|adjective)$|\b(?:past\s+participle|participle\s+past|voltooid\s+deelwoord|comparative|superlative|adjective|adjectival|attributive|predicative|inflected|partitive|definite|indefinite|positive)\b/i;
const NEIGHBOR_NOMINAL_REDIRECT = /^(?:n|noun)$|\b(?:plural|diminutive|diminutiv|verkleinwoord|noun)\b/i;
const NEIGHBOR_ADJ_REDIRECT =
    /^(?:adj|adjective)$|\b(?:comparative|superlative|adjective|adjectival|attributive|predicative|inflected|partitive|definite|indefinite|positive)\b/i;

const CLOSED_CLASS_PRONDET: ReadonlySet<string> = new Set([
    ...DETERMINERS,
    ...CLAUSE_PRONOUNS,
    ...OBJECT_PRONOUNS,
    'welk',
    'welke',
    'alle',
    'sommige',
    'enkele',
    'meerdere',
    'beide',
    'enige',
    'zulke',
    'vele',
    'weinige',
]);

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

function classifyRows(form: string, rows: readonly TermRow[], allowInflectedAdj: boolean): NeighborClass {
    let hasOwnNoun = false;
    let hasOwnAdj = false;
    let hasNominalRedirect = false;
    let hasAdjRedirect = false;
    for (const row of rows) {
        if (rowHasModernDefinition(row)) {
            const pos = parseDefinitionPos(row.definitionTags);
            if (pos.has('noun') || pos.has('propn')) hasOwnNoun = true;
            if (pos.has('adj')) hasOwnAdj = true;
        }
        if (hasOwnNoun && (!allowInflectedAdj || hasOwnAdj)) break;
        for (const gloss of row.glosses) {
            if (!isRedirect(gloss) || gloss[0] === form) continue;
            for (const raw of gloss[1]) {
                const r = raw.trim();
                if (r.length === 0 || REDIRECTED_FROM_RULE.test(r) || OBSOLETE_REDIRECT_RULE.test(r)) continue;
                if (allowInflectedAdj && !hasAdjRedirect && NEIGHBOR_ADJ_REDIRECT.test(r) && !VERB_REDIRECT_RULE.test(r)) {
                    hasAdjRedirect = true;
                } else if (
                    !hasNominalRedirect &&
                    NEIGHBOR_NOMINAL_REDIRECT.test(r) &&
                    !VERB_REDIRECT_RULE.test(r) &&
                    !NEIGHBOR_ADJ_REDIRECT.test(r)
                ) {
                    hasNominalRedirect = true;
                }
            }
        }
    }
    return {
        isNominal: hasOwnNoun || hasNominalRedirect,
        isPreNominalAdj: allowInflectedAdj && (hasOwnAdj || hasAdjRedirect),
    };
}

/** Classify a Dutch right-neighbor token using Call-2 rows (without following redirects). */
export function classifyDutchNeighbor(
    words: readonly Word[],
    idx: number,
    clauseStart: number,
    rowsOf: RowsOf
): NeighborClass {
    const exact = normalizeTerm(words[idx].text);
    const lower = exact.toLowerCase();
    const isCapitalized = exact !== lower;
    if (isCapitalized && idx > clauseStart) {
        const exactRows = rowsOf(exact);
        if (exactRows.length === 0) {
            return { isNominal: true, isPreNominalAdj: false };
        }
        return classifyRows(exact, exactRows, lower.endsWith('e'));
    }
    if (NON_NOMINAL_NEIGHBORS.has(lower)) {
        return { isNominal: false, isPreNominalAdj: false };
    }
    const lowerRows = rowsOf(lower);
    if (lowerRows.length > 0) {
        return classifyRows(lower, lowerRows, lower.endsWith('e'));
    }
    if (isCapitalized) {
        const exactRows = rowsOf(exact);
        if (exactRows.length > 0) {
            return classifyRows(exact, exactRows, lower.endsWith('e'));
        }
    }
    if (!isCapitalized && lower.length >= 5 && !DIGIT_START.test(lower)) {
        return { isNominal: true, isPreNominalAdj: false };
    }
    return { isNominal: false, isPreNominalAdj: false };
}

function formNeedsNeighborProbe(form: string, rows: readonly TermRow[]): boolean {
    const lower = form.toLowerCase();
    if (CLOSED_CLASS_PRONDET.has(lower)) return false;
    let hasModernOwn = false;
    let hasOwnAdj = false;
    let hasOwnNounOrPropn = false;
    let hasOwnDet = false;
    let hasTargetRedirect = false;
    for (const row of rows) {
        if (rowHasModernDefinition(row)) {
            hasModernOwn = true;
            const pos = parseDefinitionPos(row.definitionTags);
            if (pos.has('adj')) hasOwnAdj = true;
            if (pos.has('noun') || pos.has('propn')) hasOwnNounOrPropn = true;
            if (pos.has('det')) hasOwnDet = true;
        }
        if (!hasTargetRedirect) {
            for (const gloss of row.glosses) {
                if (!isRedirect(gloss) || gloss[0] === form) continue;
                for (const raw of gloss[1]) {
                    const r = raw.trim();
                    if (
                        r.length > 0 &&
                        !REDIRECTED_FROM_RULE.test(r) &&
                        !OBSOLETE_REDIRECT_RULE.test(r) &&
                        NEEDS_PROBE_REDIRECT.test(r)
                    ) {
                        hasTargetRedirect = true;
                        break;
                    }
                }
                if (hasTargetRedirect) break;
            }
        }
    }
    if (!hasModernOwn || hasOwnDet) return false;
    return hasTargetRedirect || (hasOwnAdj && hasOwnNounOrPropn);
}

/**
 * Conditionally pick up to 2-3 right-neighbor keys to piggyback on Call 2 when the clicked Dutch word has an
 * open-class own-vs-redirect or own-POS ambiguity that depends on right-neighbor lexical POS.
 */
export function planDutchNeighborKeys({
    wordForms,
    words,
    ci,
    dutchPlan,
    cue,
    rowsByForm,
}: PlanDutchNeighborKeysInput): string[] {
    if (ci + 1 > dutchPlan.clauseEnd) return [];
    if (PUNCT_AFTER_WORD.test(trailingGapAfter(cue, words, ci))) return [];
    const lower = normalizeTerm(words[ci].text).toLowerCase();
    if (CLOSED_CLASS_HANDLED.has(lower)) return [];

    let needsProbe = false;
    for (const form of wordForms) {
        const rows = rowsByForm.get(form);
        if (rows && rows.length > 0 && formNeedsNeighborProbe(form, rows)) {
            needsProbe = true;
            break;
        }
    }
    if (!needsProbe) return [];

    const keys: string[] = [];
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

/** Syntactic and morphological POS/lemma prior for Dutch function words and open-class homographs. */
export function buildDutchContextPrior({
    top,
    topMeta,
    words,
    ci,
    dutchPlan,
    cue,
    rowsOf,
}: BuildDutchContextPriorInput): ContextPrior | undefined {
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();
    const lower = normalizedLower(ci);
    if (top.form.toLowerCase() !== lower) return undefined;

    const { clauseStart, clauseEnd } = dutchPlan;
    const prev = ci > clauseStart ? normalizedLower(ci - 1) : undefined;
    const next = ci < clauseEnd ? normalizedLower(ci + 1) : undefined;
    const precededByDet = dutchPlan.isPrecededByDeterminer(ci);
    const precededByPrep = prev !== undefined && VORFELD_PREPOSITIONS.has(prev);

    const trailingAfter = (i: number) => trailingGapAfter(cue, words, i);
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
                if (AUX_HEBBEN.has(w)) hasHebben = true;
                else if (AUX_WORDEN.has(w)) hasWorden = true;
                else if (AUX_ZIJN.has(w)) {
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
