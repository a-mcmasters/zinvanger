import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { DefinitionGloss, Span, TermRow, Word } from '@project/common/term-dictionary/lookup';

// Dutch separable-verb particles. `om`, `goed`, `wel`, and `hard` stay out: `om … te` is usually the purpose
// construction, and `goed`/`wel`/`hard` are overwhelmingly ordinary adverbs/adjectives.
const SEPARABLE_PARTICLES = new Set([
    'aan',
    'aaneen',
    'achter',
    'achteraan',
    'achteruit',
    'af',
    'bekend',
    'bezig',
    'bij',
    'bijeen',
    'binnen',
    'buiten',
    'deel',
    'dicht',
    'dood',
    'door',
    'heen',
    'in',
    'ineen',
    'kapot',
    'kennis',
    'klaar',
    'kwijt',
    'langs',
    'leeg',
    'los',
    'mee',
    'na',
    'neer',
    'omhoog',
    'omlaag',
    'op',
    'open',
    'over',
    'overeen',
    'plaats',
    'rond',
    'samen',
    'schoon',
    'stil',
    'stuk',
    'tegen',
    'tegemoet',
    'teleur',
    'tentoon',
    'terecht',
    'terug',
    'thuis',
    'toe',
    'uit',
    'uiteen',
    'vast',
    'vol',
    'voor',
    'voorbij',
    'voorop',
    'voort',
    'vooruit',
    'vrij',
    'weg',
]);

const HARD_CLAUSE_BREAK_WORDS = new Set([
    'maar',
    'of',
    'want',
    'omdat',
    'doordat',
    'terwijl',
    'wanneer',
    'zodat',
    'voordat',
    'nadat',
    'totdat',
    'hoewel',
    'indien',
    'waarbij',
    'waarmee',
    'waarop',
    'waarin',
    'waarvan',
    'waardoor',
    'waarvoor',
    'waartoe',
    'waaruit',
]);

// `maar` ends a clause only before a new subject (`op maar zij wacht`), not as the particle of `Kom maar door`.
const NEW_SUBJECT = new Set([
    'ik',
    'jij',
    'je',
    'hij',
    'zij',
    'ze',
    'wij',
    'we',
    'jullie',
    'u',
    'men',
    'er',
    'de',
    'het',
    'een',
    'dat',
    'dit',
    'die',
]);

const CLAUSE_PRONOUNS = new Set(['ik', 'jij', 'je', 'hij', 'zij', 'ze', 'wij', 'we', 'jullie', 'u', 'men', 'er']);

const MONOSYLLABIC_INFINITIVES = new Set(['doen', 'gaan', 'slaan', 'staan', 'zien', 'zijn']);

const HELPER_VERBS = new Set([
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
    'heb',
    'heeft',
    'had',
    'hadden',
    'hebben',
    'ben',
    'is',
    'was',
    'waren',
    'zijn',
    'word',
    'wordt',
    'werd',
    'werden',
    'worden',
    'ga',
    'gaat',
    'ging',
    'gingen',
    'gaan',
    'kom',
    'komt',
    'kwam',
    'kwamen',
    'komen',
    'laat',
    'liet',
    'lieten',
    'laten',
    'blijf',
    'blijft',
    'bleef',
    'bleven',
    'blijven',
    'zitten',
    'staan',
    'liggen',
]);

const FINITE_COPULAS = new Set([
    'is',
    'was',
    'waren',
    'wordt',
    'werd',
    'werden',
    'blijft',
    'bleef',
    'bleven',
    'lijkt',
    'leek',
    'leken',
]);

const COMMON_IMPERATIVES = new Set([
    'bel',
    'breek',
    'doe',
    'ga',
    'geef',
    'haal',
    'hang',
    'hou',
    'houd',
    'kijk',
    'kom',
    'let',
    'loop',
    'maak',
    'neem',
    'pak',
    'pas',
    'roep',
    'ruim',
    'schiet',
    'sla',
    'sta',
    'stap',
    'stel',
    'trek',
    'val',
    'zet',
    'zoek',
]);

const PRONOMINAL_ADVERBS = new Set(['er', 'daar', 'hier', 'waar']);
const FINITE_STRANDING_ADVERBS = new Set(['daar', 'hier', 'waar']);

// Only particles that also act as prepositions can be stranded by `er`/`daar`/`hier`/`waar`.
const STRANDABLE_PARTICLES = new Set([
    'aan',
    'achter',
    'af',
    'bij',
    'boven',
    'door',
    'in',
    'langs',
    'mee',
    'na',
    'naar',
    'om',
    'onder',
    'op',
    'over',
    'tegen',
    'toe',
    'tussen',
    'uit',
    'van',
    'voor',
]);

const DETERMINERS = new Set([
    'de',
    'het',
    'een',
    'mijn',
    'jouw',
    'zijn',
    'haar',
    'ons',
    'onze',
    'hun',
    'dit',
    'dat',
    'deze',
    'die',
    'elk',
    'elke',
    'ieder',
    'iedere',
    'geen',
    "zo'n",
]);

const PRONOUN_DETERMINERS = new Set(['het', 'haar', 'ons', 'dit', 'dat', 'deze', 'die']);

const UNINFLECTED_PRENOMINAL_ADJS = new Set([
    'eigen',
    'ander',
    'groot',
    'klein',
    'goed',
    'oud',
    'nieuw',
    'heel',
    'vol',
    'half',
    'elk',
    'ieder',
    'enkel',
    'zulk',
    'zulke',
    'alle',
]);

const NOUN_PARTICLES = new Set(['bij', 'deel', 'dood', 'kennis', 'plaats', 'stuk', 'weg']);

// Only core verbal particles split mid-clause before a preposition or subordinator;
// adjective/adverb particles like `samen` (`samen met`) and `dicht` (`dicht bij`) form phrases instead.
const MID_CLAUSE_PARTICLES = new Set([
    'aan',
    'aaneen',
    'achter',
    'achteraan',
    'achteruit',
    'af',
    'bijeen',
    'binnen',
    'buiten',
    'door',
    'in',
    'ineen',
    'langs',
    'los',
    'mee',
    'na',
    'neer',
    'omhoog',
    'omlaag',
    'op',
    'open',
    'over',
    'overeen',
    'rond',
    'tegemoet',
    'teleur',
    'tentoon',
    'terecht',
    'terug',
    'toe',
    'uit',
    'uiteen',
    'vast',
    'voor',
    'voorbij',
    'voorop',
    'voort',
    'vooruit',
    'vrij',
    'weg',
]);

// Nouns that turn a following particle into a postpositional phrase (`die kant op moeten lopen`).
const DIRECTION_NOUNS = new Set(['kant', 'kanten', 'richting']);

// Circumpositions like `door … heen` and `om … heen` close with `heen`, not a separable particle.
const CIRCUMPOSITION_PREPS_FOR_HEEN = new Set(['door', 'om', 'over', 'langs']);

const ZIJN_SUBJECTS = new Set(['dat', 'dit', 'die', 'deze', 'er', 'wij', 'we', 'jullie', 'ze', 'zij', 'wie', 'wat']);

export const FOLLOWING_PREPOSITIONS: ReadonlySet<string> = new Set([
    'aan',
    'bij',
    'door',
    'in',
    'met',
    'na',
    'naar',
    'om',
    'onder',
    'op',
    'over',
    'te',
    'tegen',
    'tot',
    'tussen',
    'uit',
    'van',
    'voor',
    'zonder',
]);

// Words that can follow a mid-clause particle (prepositions, comparatives, non-`dat` subordinators).
// `wat` stays out (`Ik ging na wat er was.`); `dat` is checked separately to avoid demonstrative PPs (`in dat huis`).
const FOLLOWING_MID_CLAUSE = new Set([
    ...FOLLOWING_PREPOSITIONS,
    'tijdens',
    'sinds',
    'volgens',
    'wegens',
    'ondanks',
    'behalve',
    'vanwege',
    'binnen',
    'buiten',
    'achter',
    'boven',
    'langs',
    'rond',
    'rondom',
    'als',
    'zoals',
    'toen',
    'wie',
    'hoe',
    'waar',
]);

const DAT_CLAUSE_NEXT = new Set([
    'ook',
    'niet',
    'wel',
    'nog',
    'al',
    'toch',
    'hier',
    'daar',
    'zich',
    'alles',
    'niets',
    'iemand',
    'niemand',
]);

const CLUSTER_INTRO_ADVERBS = new Set(['toch', 'nog', 'maar', 'al', 'eens', 'even']);
const INFINITIVAL_INTRODUCERS = new Set(['om', 'door', 'zonder']);

const OPEN_DELIMITER = /^[^\S\n]*["«„“‘(]/;
const OPEN_PAREN_ONLY = /^[^\S\n]*\($/;
const CLOSE_PAREN_ONLY = /^\)[^\S\n]*$/;
const PAST_PARTICIPLE = /^(?:ge|be|ver|ont|her).*(?:en|[dt])$/;

export type SeparableCandidate =
    | {
          readonly kind: 'cluster';
          readonly verbIdx: number;
          readonly particleIdx: number;
          readonly form: string;
          readonly span: Span;
          readonly vLower: string;
          readonly pLower: string;
      }
    | {
          readonly kind: 'finite';
          readonly verbIdx: number;
          readonly particleIdx: number;
          readonly form: string;
          readonly span: Span;
          readonly vLower: string;
          readonly pLower: string;
          readonly adjDeterminer: boolean;
          readonly hasIkNearby: boolean;
          readonly precededByCopula: boolean;
          readonly isTwoWordHead: boolean;
          readonly crossedEnWords: readonly string[];
      };

export interface DutchSeparablePlan {
    readonly candidates: readonly SeparableCandidate[];
    readonly lookupKeys: readonly string[];
    readonly clauseStart: number;
    readonly isPrecededByDeterminer: (idx: number) => boolean;
}

export interface SeparableResolution {
    readonly accepted?: SeparableCandidate;
    readonly rejectedAdjacentForms: ReadonlySet<string>;
}

export interface RowInspector {
    readonly definitions: (row: TermRow) => readonly DefinitionGloss[];
    readonly isInflectionStub: (gloss: DefinitionGloss) => boolean;
}

const isVerbTag = (definitionTags: string) =>
    definitionTags
        .trim()
        .split(/\s+/)
        .some((tag) => /^(?:v[ti]?|verb)\b/i.test(tag));

const isNounTag = (definitionTags: string) =>
    definitionTags
        .trim()
        .split(/\s+/)
        .some((tag) => /^(?:n|noun)\b/i.test(tag));

const isNounOrAdjTag = (definitionTags: string) =>
    definitionTags
        .trim()
        .split(/\s+/)
        .some((tag) => /^(?:n|noun|adj)\b/i.test(tag));

const looksLikeInfinitive = (w: string) => (w.length >= 4 && w.endsWith('en')) || MONOSYLLABIC_INFINITIVES.has(w);

const isPreNominalAdj = (w: string) => w.endsWith('e') || UNINFLECTED_PRENOMINAL_ADJS.has(w);

export function planDutchSeparable(
    cue: string,
    words: readonly Word[],
    ci: number,
    maxWords: number
): DutchSeparablePlan {
    const clicked = words[ci];
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();
    const lower = normalizedLower(ci);

    const gapBefore = (i: number) => cue.slice(words[i - 1].end, words[i].start);
    // Bridge single-word parentheticals like `(Rabo)` or `(STA)` without bridging multi-word parenthetical clauses.
    const joinsPrevious = (i: number) => {
        const gap = gapBefore(i);
        if (gap.trim() === '') return true;
        if (OPEN_PAREN_ONLY.test(gap) && i + 1 < words.length && CLOSE_PAREN_ONLY.test(gapBefore(i + 1))) return true;
        if (CLOSE_PAREN_ONLY.test(gap) && i >= 2 && OPEN_PAREN_ONLY.test(gapBefore(i - 1))) return true;
        return false;
    };

    const followedByOpenDelimiter = (idx: number) =>
        idx + 1 < words.length && OPEN_DELIMITER.test(cue.slice(words[idx].end, words[idx + 1].start));

    const isInfinitivalTeClause = (i: number) => {
        const intro = normalizedLower(i);
        if (intro === 'om' && i > 0 && normalizedLower(i - 1) === 'om') return false;
        const limit = Math.min(words.length - 2, i + 6);
        for (let j = i + 1; j <= limit; j++) {
            if (!joinsPrevious(j)) break;
            const wj = normalizedLower(j);
            if (wj === 'te' && joinsPrevious(j + 1) && looksLikeInfinitive(normalizedLower(j + 1))) {
                return true;
            }
            if (HARD_CLAUSE_BREAK_WORDS.has(wj) || INFINITIVAL_INTRODUCERS.has(wj)) break;
        }
        return false;
    };

    const hardBreaksClause = (i: number) => {
        const w = normalizedLower(i);
        if (w === 'maar') return i + 1 < words.length && NEW_SUBJECT.has(normalizedLower(i + 1));
        if (HARD_CLAUSE_BREAK_WORDS.has(w)) return true;
        if (INFINITIVAL_INTRODUCERS.has(w)) return isInfinitivalTeClause(i);
        return false;
    };

    // `en` stays inside a clause only when it coordinates a short non-clausal constituent before a particle
    // (`Ik haal Jan en Piet op`, `gefrustreerd en beschaamd af`, `politie-agenten en militairen vrij om … te`).
    const isCoordinatedEn = (i: number) => {
        if (i === 0 || !joinsPrevious(i) || i + 1 >= words.length || !joinsPrevious(i + 1)) return false;
        if (SEPARABLE_PARTICLES.has(normalizedLower(i - 1))) return false;
        let segEnd = i + 1;
        while (
            segEnd + 1 < words.length &&
            joinsPrevious(segEnd + 1) &&
            !hardBreaksClause(segEnd + 1) &&
            normalizedLower(segEnd + 1) !== 'en'
        ) {
            segEnd++;
            if (segEnd - i > 4) return false;
        }
        for (let k = i + 1; k <= segEnd; k++) {
            const wk = normalizedLower(k);
            if (HELPER_VERBS.has(wk) || CLAUSE_PRONOUNS.has(wk) || wk === 'te') return false;
        }
        const endWord = normalizedLower(segEnd);
        return (
            SEPARABLE_PARTICLES.has(endWord) &&
            !(FOLLOWING_PREPOSITIONS.has(endWord) && followedByOpenDelimiter(segEnd))
        );
    };

    const breaksClause = (i: number) => hardBreaksClause(i) || (normalizedLower(i) === 'en' && !isCoordinatedEn(i));

    let clauseStart = ci;
    while (clauseStart > 0 && joinsPrevious(clauseStart) && !breaksClause(clauseStart - 1)) {
        clauseStart--;
    }
    let last = ci;
    while (last + 1 < words.length && joinsPrevious(last + 1) && !breaksClause(last + 1)) {
        last++;
    }

    // A clause-initial `het`/`dat`/`die`… is the subject (`Het komt vandaag aan`) unless the finite verb follows the
    // word after it (`Het licht gaat aan`). `zijn` after a plural/demonstrative subject (`Dat zijn rode bieten`) is a verb.
    const isArticleBefore = (idx: number, d: number) => {
        if (d < clauseStart) return false;
        const det = normalizedLower(d);
        if (!DETERMINERS.has(det)) return false;
        if (det === 'zijn' && d > clauseStart && ZIJN_SUBJECTS.has(normalizedLower(d - 1))) return false;
        return (
            d > clauseStart ||
            !PRONOUN_DETERMINERS.has(det) ||
            (idx + 1 <= last && HELPER_VERBS.has(normalizedLower(idx + 1)))
        );
    };
    const isDirectDeterminer = (idx: number) => isArticleBefore(idx, idx - 1);
    const isAdjDeterminer = (idx: number) => isArticleBefore(idx, idx - 2) && isPreNominalAdj(normalizedLower(idx - 1));
    const isPrecededByDeterminer = (idx: number) => isDirectDeterminer(idx) || isAdjDeterminer(idx);

    const isParticleNoun = (idx: number) => {
        const w = normalizedLower(idx);
        if (!NOUN_PARTICLES.has(w)) return false;
        return (
            (idx - 1 >= clauseStart && DETERMINERS.has(normalizedLower(idx - 1))) ||
            (idx - 2 >= clauseStart &&
                DETERMINERS.has(normalizedLower(idx - 2)) &&
                isPreNominalAdj(normalizedLower(idx - 1)))
        );
    };

    // shortcut: `daar`/`hier`/`waar` earlier in the clause usually strand a preposition (`waar ik op heb gewacht`,
    // `daar geen tijd voor`, `Daar is niets aan te doen`), so a strandable particle after one never joins a verb;
    // in `te`/helper clusters `er` strands too (`Er is niets aan te doen`), whereas finite main clauses often carry
    // existential `er` (`Vanaf het begin springt er een uit`, `Het ziet er goed uit`).
    const strandsInCluster = (idx: number) => {
        if (!STRANDABLE_PARTICLES.has(normalizedLower(idx))) return false;
        for (let i = clauseStart; i < idx; i++) if (PRONOMINAL_ADVERBS.has(normalizedLower(i))) return true;
        return false;
    };
    const strandsInFinite = (idx: number) => {
        if (!STRANDABLE_PARTICLES.has(normalizedLower(idx))) return false;
        for (let i = clauseStart; i < idx; i++) if (FINITE_STRANDING_ADVERBS.has(normalizedLower(i))) return true;
        return false;
    };
    const isDirectionalPostposition = (idx: number) =>
        idx > clauseStart && DIRECTION_NOUNS.has(normalizedLower(idx - 1));

    const isCircumpositionHeen = (idx: number) => {
        if (normalizedLower(idx) !== 'heen') return false;
        for (let i = Math.max(clauseStart, idx - 6); i < idx; i++) {
            if (CIRCUMPOSITION_PREPS_FOR_HEEN.has(normalizedLower(i))) return true;
        }
        return false;
    };

    const startsCluster = (idx: number) => {
        if (!SEPARABLE_PARTICLES.has(normalizedLower(idx))) return false;
        if (idx + 2 <= last && normalizedLower(idx + 1) === 'te') return true;
        if (idx + 2 === last && HELPER_VERBS.has(normalizedLower(idx + 1))) return true;
        if (
            idx + 3 === last &&
            HELPER_VERBS.has(normalizedLower(idx + 1)) &&
            HELPER_VERBS.has(normalizedLower(idx + 2))
        ) {
            return true;
        }
        return false;
    };

    const isClausalDat = (datIdx: number) => {
        if (datIdx + 1 > last || normalizedLower(datIdx) !== 'dat') return false;
        const next = normalizedLower(datIdx + 1);
        return NEW_SUBJECT.has(next) || DETERMINERS.has(next) || DAT_CLAUSE_NEXT.has(next);
    };

    const isSeparableParticleAt = (idx: number) => {
        const w = normalizedLower(idx);
        if (isParticleNoun(idx) || isCircumpositionHeen(idx) || breaksClause(idx)) return false;
        if (idx === last) {
            return SEPARABLE_PARTICLES.has(w) && !(FOLLOWING_PREPOSITIONS.has(w) && followedByOpenDelimiter(idx));
        }
        if (!MID_CLAUSE_PARTICLES.has(w) || idx + 1 > last) return false;
        const nextText = words[idx + 1].text;
        if (nextText !== nextText.toLowerCase()) return false;
        const next = normalizedLower(idx + 1);
        if (FOLLOWING_MID_CLAUSE.has(next) || isClausalDat(idx + 1)) return true;
        if (
            CLUSTER_INTRO_ADVERBS.has(next) &&
            idx + 2 <= last &&
            (startsCluster(idx + 2) || (normalizedLower(idx + 2) === 'te' && idx + 3 <= last))
        ) {
            return true;
        }
        return false;
    };

    const makeFiniteCandidate = (verbIdx: number, particleIdx: number, span: Span): SeparableCandidate => {
        const vLower = normalizedLower(verbIdx);
        const pLower = normalizedLower(particleIdx);
        let hasIkNearby = false;
        if (vLower === 'was') {
            const hi = Math.min(last, verbIdx + 2);
            for (let i = clauseStart; i <= hi; i++) {
                if (normalizedLower(i) === 'ik') {
                    hasIkNearby = true;
                    break;
                }
            }
        }
        let precededByCopula = false;
        for (let i = clauseStart; i < verbIdx; i++) {
            if (FINITE_COPULAS.has(normalizedLower(i))) {
                precededByCopula = true;
                break;
            }
        }
        const crossedEnWords: string[] = [];
        for (let i = verbIdx + 1; i < particleIdx; i++) {
            if (normalizedLower(i) === 'en') {
                for (let j = i + 1; j < particleIdx; j++) crossedEnWords.push(normalizedLower(j));
                break;
            }
        }
        return {
            kind: 'finite',
            verbIdx,
            particleIdx,
            form: `${vLower} ${pLower}`,
            span,
            vLower,
            pLower,
            adjDeterminer: isAdjDeterminer(verbIdx),
            hasIkNearby,
            precededByCopula,
            isTwoWordHead: verbIdx === clauseStart && last - clauseStart + 1 <= 2,
            crossedEnWords,
        };
    };

    const candidates: SeparableCandidate[] = [];

    // Cluster joins (`op te laden`, `op wil laden`, `op zou moeten zoeken`, `op heeft gezocht`) take priority over
    // finite-split lookback so clicking `op` in `spoorde haar aan toch op te stappen` picks `opstappen` over `opsporen`.
    let joinedParticleIdx: number | undefined;
    if (ci >= clauseStart + 2 && joinsPrevious(ci) && joinsPrevious(ci - 1)) {
        const prev1 = normalizedLower(ci - 1);
        const prev2 = normalizedLower(ci - 2);
        if (prev1 === 'te') {
            if (SEPARABLE_PARTICLES.has(prev2)) joinedParticleIdx = ci - 2;
        } else if (HELPER_VERBS.has(prev1) && ci === last) {
            // Only the clause-final verb: in `me in moet gaan verdiepen`, `in` belongs to verdiepen, not gaan.
            // A single `zijn` helper only takes a past participle, never a bare noun (`in zijn werk`).
            if (SEPARABLE_PARTICLES.has(prev2) && (prev1 !== 'zijn' || PAST_PARTICIPLE.test(lower))) {
                joinedParticleIdx = ci - 2;
            } else if (
                ci >= clauseStart + 3 &&
                joinsPrevious(ci - 2) &&
                HELPER_VERBS.has(prev2) &&
                SEPARABLE_PARTICLES.has(normalizedLower(ci - 3))
            ) {
                joinedParticleIdx = ci - 3;
            }
        }
    }
    if (
        joinedParticleIdx !== undefined &&
        !strandsInCluster(joinedParticleIdx) &&
        !isDirectionalPostposition(joinedParticleIdx)
    ) {
        const pLower = normalizedLower(joinedParticleIdx);
        candidates.push({
            kind: 'cluster',
            verbIdx: ci,
            particleIdx: joinedParticleIdx,
            form: pLower + lower,
            span: { start: words[joinedParticleIdx].start, end: clicked.end },
            vLower: lower,
            pLower,
        });
    }

    // Symmetric cluster join when clicking the particle itself.
    if (SEPARABLE_PARTICLES.has(lower) && !strandsInCluster(ci) && !isDirectionalPostposition(ci)) {
        let joinedVerbIdx: number | undefined;
        if (ci + 2 <= last && normalizedLower(ci + 1) === 'te') {
            joinedVerbIdx = ci + 2;
        } else if (ci + 2 === last && HELPER_VERBS.has(normalizedLower(ci + 1))) {
            const helper = normalizedLower(ci + 1);
            if (helper !== 'zijn' || PAST_PARTICIPLE.test(normalizedLower(ci + 2))) {
                joinedVerbIdx = ci + 2;
            }
        } else if (
            ci + 3 === last &&
            HELPER_VERBS.has(normalizedLower(ci + 1)) &&
            HELPER_VERBS.has(normalizedLower(ci + 2))
        ) {
            joinedVerbIdx = ci + 3;
        }
        if (joinedVerbIdx !== undefined) {
            const vLower = normalizedLower(joinedVerbIdx);
            candidates.push({
                kind: 'cluster',
                verbIdx: joinedVerbIdx,
                particleIdx: ci,
                form: lower + vLower,
                span: { start: clicked.start, end: words[joinedVerbIdx].end },
                vLower,
                pLower: lower,
            });
        }
    }

    // Finite-verb split forward scan (`zoek … op`): skip particles that start an embedded `te`/helper cluster.
    if (maxWords >= 2 && last > ci && !isDirectDeterminer(ci) && !FOLLOWING_PREPOSITIONS.has(lower)) {
        for (let p = last; p > ci; p--) {
            if (startsCluster(p) || !isSeparableParticleAt(p) || strandsInFinite(p) || isDirectionalPostposition(p)) {
                continue;
            }
            candidates.push(
                makeFiniteCandidate(ci, p, { start: clicked.start, end: p === ci + 1 ? words[p].end : clicked.end })
            );
        }
    }

    // Finite-verb split backward scan from a clicked particle.
    if (
        maxWords >= 2 &&
        !startsCluster(ci) &&
        isSeparableParticleAt(ci) &&
        !strandsInFinite(ci) &&
        !isDirectionalPostposition(ci)
    ) {
        for (let v = Math.max(clauseStart, ci - 12); v < ci; v++) {
            const vw = normalizedLower(v);
            if (
                DETERMINERS.has(vw) ||
                FOLLOWING_PREPOSITIONS.has(vw) ||
                PRONOMINAL_ADVERBS.has(vw) ||
                isDirectDeterminer(v)
            ) {
                continue;
            }
            candidates.push(
                makeFiniteCandidate(v, ci, { start: v === ci - 1 ? words[v].start : clicked.start, end: clicked.end })
            );
        }
    }

    const keySet = new Set<string>();
    for (const c of candidates) {
        keySet.add(c.form);
        keySet.add(c.vLower);
        const verbSurface = normalizeTerm(words[c.verbIdx].text);
        if (verbSurface !== c.vLower) keySet.add(verbSurface);
        if (c.kind === 'finite') {
            for (const w of c.crossedEnWords) keySet.add(w);
        }
    }

    return { candidates, lookupKeys: [...keySet], clauseStart, isPrecededByDeterminer };
}

interface WordMorph {
    readonly lemmas: ReadonlySet<string>;
    readonly hasMorphInfo: boolean;
    readonly hasOwnNounOrUntagged: boolean;
    readonly hasOwnNounOrAdj: boolean;
    readonly hasVerbRedirect: boolean;
}

export function resolveDutchSeparable(
    plan: DutchSeparablePlan,
    rowsOf: (term: string) => readonly TermRow[],
    order: ReadonlyMap<string, number>,
    inspect: RowInspector
): SeparableResolution {
    const dictRows = (term: string) => rowsOf(term).filter((row) => order.has(row.dictionary));
    const hasNonStubDefinitions = (rows: readonly TermRow[]) =>
        rows.some((row) => inspect.definitions(row).some((g) => !inspect.isInflectionStub(g)));
    const isVerbCompatible = (rows: readonly TermRow[]) => {
        const defined = rows.filter((row) => inspect.definitions(row).length > 0);
        if (defined.length === 0) return false;
        const tagged = defined.filter((row) => row.definitionTags.trim().length > 0);
        return tagged.length === 0 || tagged.some((row) => isVerbTag(row.definitionTags));
    };

    const morphCache = new Map<string, WordMorph>();
    const wordMorph = (wLower: string): WordMorph => {
        const cached = morphCache.get(wLower);
        if (cached) return cached;
        const lemmas = new Set<string>();
        let hasMorphInfo = false;
        let hasOwnNounOrUntagged = false;
        let hasOwnNounOrAdj = false;
        let hasVerbRedirect = false;
        for (const row of dictRows(wLower)) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss)) {
                    const target = gloss[0];
                    lemmas.add(target.toLowerCase());
                    hasMorphInfo = true;
                    if (!hasVerbRedirect && isVerbCompatible(dictRows(target))) hasVerbRedirect = true;
                }
            }
            const tags = row.definitionTags.trim();
            if (tags.length > 0) hasMorphInfo = true;
            const hasNonStub = inspect.definitions(row).some((g) => !inspect.isInflectionStub(g));
            if (hasNonStub) {
                if (tags.length === 0 || isVerbTag(tags)) lemmas.add(wLower);
                if (tags.length === 0 || isNounTag(tags)) hasOwnNounOrUntagged = true;
                if (isNounOrAdjTag(tags)) hasOwnNounOrAdj = true;
            }
        }
        const result = { lemmas, hasMorphInfo, hasOwnNounOrUntagged, hasOwnNounOrAdj, hasVerbRedirect };
        morphCache.set(wLower, result);
        return result;
    };

    const corroboratedStem = (
        lemma: string,
        rows: readonly TermRow[],
        pLower: string,
        morph: WordMorph
    ): string | undefined => {
        const lLower = lemma.toLowerCase();
        if (!lLower.startsWith(pLower) || lLower.length <= pLower.length + 1) return undefined;
        if (!isVerbCompatible(rows)) return undefined;
        const stem = lLower.slice(pLower.length);
        return !morph.hasMorphInfo || morph.lemmas.has(stem) ? stem : undefined;
    };

    // Returns match priority tier (0 = cluster, 1 = pure conjugated finite verb, 2 = homograph finite verb,
    // 3 = infinitive/plural-present surface), or undefined when rejected.
    const matchTier = (c: SeparableCandidate): number | undefined => {
        const formRows = dictRows(c.form);
        if (formRows.length === 0) return undefined;
        const morph = wordMorph(c.vLower);

        if (c.kind === 'finite') {
            if (hasNonStubDefinitions(formRows)) return undefined;
            if (c.adjDeterminer && morph.hasOwnNounOrUntagged) return undefined;
            if (morph.hasOwnNounOrAdj) {
                if (c.precededByCopula) return undefined;
                if (c.isTwoWordHead && !COMMON_IMPERATIVES.has(c.vLower)) return undefined;
            }
            for (const w of c.crossedEnWords) {
                const wm = wordMorph(w);
                if (wm.hasVerbRedirect && !wm.hasOwnNounOrAdj) return undefined;
            }
            const targets = new Set<string>();
            for (const row of formRows) {
                for (const gloss of row.glosses) {
                    if (isRedirect(gloss) && gloss[0] !== c.form) targets.add(gloss[0]);
                }
            }
            let bestFiniteTier: number | undefined;
            for (const target of targets) {
                const stem = corroboratedStem(target, dictRows(target), c.pLower, morph);
                if (stem === undefined) continue;
                if (c.vLower === 'was' && stem === 'wassen' && !c.hasIkNearby) continue;
                const tier = c.vLower === stem ? 3 : morph.hasOwnNounOrAdj ? 2 : 1;
                if (bestFiniteTier === undefined || tier < bestFiniteTier) bestFiniteTier = tier;
            }
            return bestFiniteTier;
        }

        if (hasNonStubDefinitions(formRows) && corroboratedStem(c.form, formRows, c.pLower, morph) !== undefined) {
            return 0;
        }
        const targets = new Set<string>();
        for (const row of formRows) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss) && gloss[0] !== c.form) targets.add(gloss[0]);
            }
        }
        for (const target of targets) {
            if (corroboratedStem(target, dictRows(target), c.pLower, morph) !== undefined) return 0;
        }
        return undefined;
    };

    let accepted: SeparableCandidate | undefined;
    let bestTier = Infinity;
    for (const candidate of plan.candidates) {
        const tier = matchTier(candidate);
        if (tier !== undefined && tier < bestTier) {
            accepted = candidate;
            bestTier = tier;
            if (tier === 0) break;
        }
    }

    const rejectedAdjacentForms = new Set<string>();
    for (const candidate of plan.candidates) {
        if (
            candidate.kind === 'finite' &&
            Math.abs(candidate.verbIdx - candidate.particleIdx) === 1 &&
            candidate !== accepted
        ) {
            rejectedAdjacentForms.add(candidate.form);
        }
    }

    return { accepted, rejectedAdjacentForms };
}
