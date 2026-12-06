import { isRedirect } from '@project/common/term-dictionary/format';
import { extractGlossMetadata, leadingGlossText } from '@project/common/term-dictionary/gloss-content';
import type { DefinitionGloss, TermRow } from '@project/common/term-dictionary/lookup';

export type CoarsePos =
    | 'noun'
    | 'verb'
    | 'adj'
    | 'adv'
    | 'adp'
    | 'det'
    | 'pron'
    | 'conj'
    | 'num'
    | 'intj'
    | 'part'
    | 'propn'
    | 'phrase';

export interface RowFlags {
    readonly obsolete: boolean;
    readonly datedOrRare: boolean;
    readonly reflexive: boolean;
    readonly possessive: boolean;
    readonly gender?: 'common' | 'neuter';
}

export type RedirectDisposition = 'active' | 'demoted' | 'obsoleteFallback' | 'drop';

export interface AggregatedRedirect {
    readonly target: string;
    readonly rules: readonly string[];
    readonly nonRedirectedRules: readonly string[];
    readonly disposition: RedirectDisposition;
    readonly impliedPos: ReadonlySet<CoarsePos>;
    readonly pastParticiple: boolean;
    readonly plural: boolean;
    readonly adjInflection: boolean;
    readonly comparativeOrSuperlative: boolean;
    readonly verbInflection: boolean;
    readonly finiteVerb: boolean;
    readonly nonFiniteVerb: boolean;
    readonly pastOrNon1sgVerb: boolean;
    readonly isVariant: boolean;
}

export interface AggregatedRedirects {
    readonly hasModernOwn: boolean;
    readonly hasOwnPron: boolean;
    readonly hasOwnDet: boolean;
    readonly targets: readonly AggregatedRedirect[];
}

const POS_BY_LOWER_TAG: Readonly<Record<string, CoarsePos>> = {
    n: 'noun',
    noun: 'noun',
    subst: 'noun',
    substantiv: 'noun',
    v: 'verb',
    vt: 'verb',
    vi: 'verb',
    vr: 'verb',
    verb: 'verb',
    adj: 'adj',
    adjective: 'adj',
    adjektiv: 'adj',
    adv: 'adv',
    adverb: 'adv',
    prep: 'adp',
    postp: 'adp',
    circumpos: 'adp',
    adp: 'adp',
    preposition: 'adp',
    postposition: 'adp',
    circumposition: 'adp',
    präp: 'adp',
    zirkump: 'adp',
    det: 'det',
    artic: 'det',
    art: 'det',
    article: 'det',
    determiner: 'det',
    pron: 'pron',
    pronoun: 'pron',
    conj: 'conj',
    conjunction: 'conj',
    konj: 'conj',
    num: 'num',
    numeral: 'num',
    intj: 'intj',
    interj: 'intj',
    interjection: 'intj',
    int: 'intj',
    part: 'part',
    ptcl: 'part',
    particle: 'part',
    name: 'propn',
    propn: 'propn',
    proper_noun: 'propn',
    'proper-noun': 'propn',
    vorn: 'propn',
    nachn: 'propn',
    eigenn: 'propn',
    top: 'propn',
    phrase: 'phrase',
    proverb: 'phrase',
    prep_phrase: 'phrase',
    idiom: 'phrase',
    wortverbindung: 'phrase',
    redewendung: 'phrase',
    sprichwort: 'phrase',
};

const EMPTY_POS: ReadonlySet<CoarsePos> = new Set();

/** Parse English and German WTY definitionTags into coarse POS categories. Empty tags yield an empty (wildcard) set. */
export function parseDefinitionPos(defTags: string): ReadonlySet<CoarsePos> {
    const trimmed = defTags.trim();
    if (trimmed.length === 0) return EMPTY_POS;
    const result = new Set<CoarsePos>();
    for (const token of trimmed.split(/\s+/)) {
        if (token === 'S') {
            result.add('noun');
            continue;
        }
        const tag = token.toLowerCase();
        if (Object.hasOwn(POS_BY_LOWER_TAG, tag)) result.add(POS_BY_LOWER_TAG[tag]);
    }
    return result;
}

export function posCompatible(a: ReadonlySet<CoarsePos>, b: ReadonlySet<CoarsePos>): boolean {
    if (a.size === 0 || b.size === 0) return true;
    for (const pos of a) {
        if (b.has(pos)) return true;
    }
    return false;
}

const ROW_OBSOLETE = /\b(?:obs|obsolete|arch|archaic)\b/i;
const ROW_DATED_OR_RARE = /\b(?:dated|hist|historical|rare|veralt|veraltet)\b/i;
const ROW_REFLEXIVE = /\b(?:vr|refl|reflexive)\b/i;
const ROW_POSSESSIVE = /\b(?:poss|possessive)\b/i;
const GENDER_NEUTER = /^(?:neut|neuter)$/i;
const GENDER_COMMON = /^(?:common|masc|masculine|fem|feminine|m|f|c)$/i;

export function parseRowFlags(defTags: string): RowFlags {
    const trimmed = defTags.trim();
    if (trimmed.length === 0) {
        return { obsolete: false, datedOrRare: false, reflexive: false, possessive: false };
    }
    const tokens = trimmed.split(/\s+/);
    const hasGermanNoun = tokens.includes('S');
    let hasNeuter = false;
    let hasCommon = false;
    for (const token of tokens) {
        if (GENDER_NEUTER.test(token) || (hasGermanNoun && token === 'n')) hasNeuter = true;
        else if (GENDER_COMMON.test(token)) hasCommon = true;
    }
    const gender = hasNeuter && !hasCommon ? 'neuter' : hasCommon && !hasNeuter ? 'common' : undefined;
    return {
        obsolete: ROW_OBSOLETE.test(trimmed),
        datedOrRare: ROW_DATED_OR_RARE.test(trimmed),
        reflexive: ROW_REFLEXIVE.test(trimmed),
        possessive: ROW_POSSESSIVE.test(trimmed),
        ...(gender !== undefined ? { gender } : {}),
    };
}

function containsText(content: unknown): boolean {
    if (typeof content === 'string') return content.trim().length > 0;
    if (Array.isArray(content)) return content.some(containsText);
    return typeof content === 'object' && content !== null && 'content' in content && containsText(content.content);
}

export const definitions = (row: TermRow): DefinitionGloss[] =>
    row.glosses.filter((g): g is DefinitionGloss => {
        if (typeof g === 'string') return containsText(g);
        if (isRedirect(g) || g.type === 'image') return false;
        return containsText(g.type === 'text' ? g.text : g.content);
    });

export const hasDefinitions = (rows: readonly TermRow[]): boolean => rows.some((row) => definitions(row).length > 0);

const DUTCH_INFLECTION_STUB =
    /^(?:(?:eerste|tweede|derde)\s+persoon\b|(?:enkelvoud|meervoud)\s+(?:tegenwoordige|verleden)\s+tijd\b|verleden\s+tijd\s+van\b|voltooid\s+deelwoord\s+van\b|gebiedende\s+wijs\s+van\b|vormt\s+de\s+(?:gebiedende\s+wijs|voltooid|verleden)\b|#?verbogen\s+vorm\s+van\b)/i;

const ENGLISH_INFLECTION_STUB =
    /^(?:(?:first|second|third)(?:\/(?:first|second|third))*-person\s+(?:singular|plural)\b|(?:singular|plural)\s+(?:(?:dependent|subordinate)-clause\s+)?(?:present|past|imperative|subjunctive)\b|(?:present|past)\s+(?:indicative|participle|subjunctive)\s+of\b|(?:inflection|conjugation|form)\s+of\b)/i;

export function isInflectionStubText(text: string): boolean {
    const trimmed = text.trim();
    return DUTCH_INFLECTION_STUB.test(trimmed) || ENGLISH_INFLECTION_STUB.test(trimmed);
}

export function isInflectionStub(gloss: DefinitionGloss): boolean {
    return isInflectionStubText(leadingGlossText(gloss, 96));
}

export const hasOwnNonStubDefinitions = (rows: readonly TermRow[]): boolean =>
    rows.some((row) => definitions(row).some((g) => !isInflectionStub(g)));

export function rowHasModernDefinition(row: TermRow): boolean {
    const defs = definitions(row);
    if (defs.length === 0) return false;
    if (parseRowFlags(row.definitionTags).obsolete) return false;
    return defs.some((g) => !isInflectionStub(g) && !extractGlossMetadata(g).obsolete);
}

export const hasModernDefinitions = (rows: readonly TermRow[]): boolean => rows.some(rowHasModernDefinition);

const REDIRECTED_FROM = /^redirected\s+from\b/i;
const PRONOUN_CROSS_TABLE = /\b(?:personal|possessive)\b.*\bpronoun\b/i;
const PRONOUN_VERB_LEAK = /\b(?:future|conditional|second-person|past|present)\b/i;
const BARE_DEFINITENESS = /^(?:definite|indefinite)$/i;
const BARE_GENDER = /^(?:feminine|masculine|neuter)$/i;
const PRONOMINAL_ADV_PART = /^(?:adverb(?:\s+(?:postpositional|prepositional))?|postpositional|prepositional)$/i;
const PRONOMINAL_ADV_MARKER = /\b(?:postpositional|prepositional)\b/i;
const ABBREVIATION_ONLY = /^abbreviation$/i;
const NL_ANALYTIC_TENSE = /\b(?:conditional|future)\b/i;
const SUBORDINATE_CLAUSE = /subordinate-clause/i;
const SUBJUNCTIVE_RULE = /\bsubjunctive\b/i;
const INDICATIVE_RULE = /\bindicative\b/i;

const NOISE_REDIRECT_TAGS = new Set([
    'obsolete',
    'archaic',
    'dated',
    'misspelling',
    'superseded',
    'alt-of',
    'alternative',
    'informal',
    'dialectal',
    'colloquial',
    'proscribed',
    'masculine',
    'feminine',
    'neuter',
    'uncountable',
    'no-diminutive',
    'spelling',
    'form',
]);
const NOISE_REDIRECT_TRIGGERS = new Set(['obsolete', 'archaic', 'misspelling', 'alt-of']);

const SYNTHETIC_VERB = /^v[ti]?$|^verb$/i;
const PAST_PARTICIPLE_RULE = /\b(?:past\s+participle|participle\s+past|partizip\s*(?:ii|2)|voltooid\s+deelwoord)\b/i;
const NON_FINITE_VERB_RULE = /\b(?:present\s+participle|partizip\s*(?:i|1)|gerund|infinitive|infinitiv)\b/i;
const FINITE_VERB_RULE =
    /\b(?:indicative|subjunctive|imperative|conditional|first-person|second-person|third-person|1st|2nd|3rd|present|past|imperfect|preterite|future|subordinate-clause|dependent-clause|main-clause|inversion|indikativ|konjunktiv|imperativ|präsens|präteritum|perfekt|futur|verbform|[123]\.\s*person)\b/i;
const PAST_OR_NON_1SG_RULE =
    /\b(?:past|imperfect|preterite|präteritum|second-person|third-person|2nd|3rd|plural|[23]\.\s*person)\b/i;
const COMP_OR_SUPER_RULE = /\b(?:comparative|superlative|komparativ|superlativ)\b/i;
const ADJ_INFLECTION_RULE =
    /^(?:adj|adjective)$|\b(?:adjective|adjectival|attributive|predicative|inflected|partitive|definite|indefinite|positive|positiv|starke|schwache|gemischte|deklination|declension)\b/i;
const SYNTHETIC_NOUN = /^(?:n|noun)$/i;
const PLURAL_RULE = /\bplural\b/i;
const NOUN_INFLECTION_RULE =
    /\b(?:noun|diminutive|diminutiv|verkleinwoord|nominativ|genitiv|dativ|akkusativ|genitive|dative|accusative)\b/i;
const PRONOUN_RULE = /\b(?:pronoun|pronomen)\b/i;
const ADVERB_RULE = /\badverb\b/i;
const ADP_RULE = /\b(?:preposition|postposition|circumposition|präposition)\b/i;
const VARIANT_RULE = /\b(?:variant|alternative|alt-of)\b/i;

function analyzeRedirectRules(nonRedirectedRules: readonly string[]) {
    const impliedPos = new Set<CoarsePos>();
    let pastParticiple = false;
    let plural = false;
    let adjInflection = false;
    let comparativeOrSuperlative = false;
    let verbInflection = false;
    let finiteVerb = false;
    let nonFiniteVerb = false;
    let pastOrNon1sgVerb = false;
    let hasVariantWord = false;

    for (const raw of nonRedirectedRules) {
        const r = raw.trim();
        if (r.length === 0) continue;
        if (VARIANT_RULE.test(r)) hasVariantWord = true;

        let matchedVerb = false;
        if (SYNTHETIC_VERB.test(r)) {
            impliedPos.add('verb');
            verbInflection = true;
            matchedVerb = true;
        } else if (PAST_PARTICIPLE_RULE.test(r)) {
            impliedPos.add('verb');
            verbInflection = true;
            pastParticiple = true;
            nonFiniteVerb = true;
            matchedVerb = true;
        } else if (NON_FINITE_VERB_RULE.test(r)) {
            nonFiniteVerb = true;
            impliedPos.add('verb');
            verbInflection = true;
            matchedVerb = true;
        } else if (FINITE_VERB_RULE.test(r)) {
            impliedPos.add('verb');
            verbInflection = true;
            finiteVerb = true;
            if (PAST_OR_NON_1SG_RULE.test(r)) pastOrNon1sgVerb = true;
            matchedVerb = true;
        }

        if (matchedVerb) continue;

        let matchedAdj = false;
        if (COMP_OR_SUPER_RULE.test(r)) {
            comparativeOrSuperlative = true;
            impliedPos.add('adj');
            impliedPos.add('adv');
            matchedAdj = true;
        }
        if (ADJ_INFLECTION_RULE.test(r)) {
            adjInflection = true;
            impliedPos.add('adj');
            matchedAdj = true;
        }

        if (!matchedAdj) {
            if (PLURAL_RULE.test(r)) {
                plural = true;
                impliedPos.add('noun');
            } else if (SYNTHETIC_NOUN.test(r) || NOUN_INFLECTION_RULE.test(r)) {
                impliedPos.add('noun');
            }
        }

        if (PRONOUN_RULE.test(r)) impliedPos.add('pron');
        if (ADVERB_RULE.test(r)) impliedPos.add('adv');
        if (ADP_RULE.test(r)) impliedPos.add('adp');
    }

    const isVariant =
        hasVariantWord &&
        !verbInflection &&
        !plural &&
        !adjInflection &&
        !comparativeOrSuperlative &&
        !pastParticiple &&
        impliedPos.size === 0;

    return {
        impliedPos,
        pastParticiple,
        plural,
        adjInflection,
        comparativeOrSuperlative,
        verbInflection,
        finiteVerb,
        nonFiniteVerb,
        pastOrNon1sgVerb,
        isVariant,
    };
}

function isObsoleteNoiseRedirect(nonRedirected: readonly string[]): boolean {
    if (nonRedirected.length === 0) return false;
    let hasTrigger = false;
    let tokenCount = 0;
    for (const rule of nonRedirected) {
        const trimmed = rule.trim().toLowerCase();
        if (trimmed.length === 0) continue;
        for (const token of trimmed.split(/\s+/)) {
            tokenCount++;
            if (!NOISE_REDIRECT_TAGS.has(token)) return false;
            if (NOISE_REDIRECT_TRIGGERS.has(token)) hasTrigger = true;
        }
    }
    return tokenCount > 0 && hasTrigger;
}

export function analyzeNeighborRedirect(rules: readonly string[]) {
    return analyzeRedirectRules(rules.filter((r) => !REDIRECTED_FROM.test(r.trim()) && !isObsoleteNoiseRedirect([r])));
}

export function aggregateRedirects(form: string, rows: readonly TermRow[], language?: string): AggregatedRedirects {
    let hasModernOwn = false;
    let hasOwnPron = false;
    let hasOwnDet = false;
    const ruleMap = new Map<string, Set<string>>();

    for (const row of rows) {
        if (rowHasModernDefinition(row)) {
            hasModernOwn = true;
            const pos = parseDefinitionPos(row.definitionTags);
            if (pos.has('pron')) hasOwnPron = true;
            if (pos.has('det')) hasOwnDet = true;
        }
        for (const gloss of row.glosses) {
            if (!isRedirect(gloss) || gloss[0] === form) continue;
            const target = gloss[0];
            let ruleSet = ruleMap.get(target);
            if (!ruleSet) {
                ruleSet = new Set<string>();
                ruleMap.set(target, ruleSet);
            }
            for (const rule of gloss[1]) ruleSet.add(rule);
        }
    }

    const isSingleWord = !form.includes(' ');
    const provisional: {
        target: string;
        rules: readonly string[];
        nonRedirectedRules: readonly string[];
        disposition: RedirectDisposition;
        analysis: ReturnType<typeof analyzeRedirectRules>;
    }[] = [];

    for (const [target, ruleSet] of ruleMap) {
        const rules = [...ruleSet];
        const nonRedirectedRules = rules.filter((r) => !REDIRECTED_FROM.test(r.trim()));
        let disposition: RedirectDisposition = 'active';

        if (nonRedirectedRules.length > 0) {
            const dropPronounTable =
                hasOwnPron &&
                nonRedirectedRules.some(
                    (r) => PRONOUN_CROSS_TABLE.test(r) || (language === 'nl' && PRONOUN_VERB_LEAK.test(r))
                );
            const dropBareArticle = hasOwnDet && nonRedirectedRules.every((r) => BARE_DEFINITENESS.test(r.trim()));
            const dropBareGender = hasModernOwn && nonRedirectedRules.every((r) => BARE_GENDER.test(r.trim()));
            const dropReversePronAdv =
                hasModernOwn &&
                nonRedirectedRules.some((r) => PRONOMINAL_ADV_MARKER.test(r)) &&
                nonRedirectedRules.every((r) => PRONOMINAL_ADV_PART.test(r.trim()));
            const dropObsoleteNoise = isObsoleteNoiseRedirect(nonRedirectedRules);
            const dropAbbreviation = hasModernOwn && nonRedirectedRules.every((r) => ABBREVIATION_ONLY.test(r.trim()));
            const dropNlAnalyticLeak =
                language === 'nl' &&
                isSingleWord &&
                nonRedirectedRules.every((r) => NL_ANALYTIC_TENSE.test(r) && !SUBORDINATE_CLAUSE.test(r));

            if (
                dropPronounTable ||
                dropBareArticle ||
                dropBareGender ||
                dropReversePronAdv ||
                dropAbbreviation ||
                dropNlAnalyticLeak
            ) {
                disposition = 'drop';
            } else if (dropObsoleteNoise) {
                disposition = hasModernOwn ? 'drop' : 'obsoleteFallback';
            } else if (nonRedirectedRules.every((r) => SUBJUNCTIVE_RULE.test(r) && !INDICATIVE_RULE.test(r))) {
                disposition = 'demoted';
            }
        }

        provisional.push({
            target,
            rules,
            nonRedirectedRules,
            disposition,
            analysis: analyzeRedirectRules(nonRedirectedRules),
        });
    }

    const hasActiveReading = hasModernOwn || provisional.some((p) => p.disposition === 'active');
    const targets: AggregatedRedirect[] = provisional.map((p) => ({
        target: p.target,
        rules: p.rules,
        nonRedirectedRules: p.nonRedirectedRules,
        disposition: hasActiveReading ? p.disposition : 'active',
        ...p.analysis,
    }));

    return { hasModernOwn, hasOwnPron, hasOwnDet, targets };
}
