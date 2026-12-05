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

const CLAUSE_BREAK_WORDS = new Set(['en', 'maar', 'of', 'want', 'omdat', 'terwijl', 'wanneer']);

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
]);

const PRONOMINAL_ADVERBS = new Set(['er', 'daar', 'hier', 'waar']);
const FINITE_STRANDING_ADVERBS = new Set(['daar', 'hier', 'waar']);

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

const NOUN_PARTICLES = new Set(['bij', 'deel', 'kennis', 'plaats', 'weg']);

// Only core verbal particles split mid-clause before a preposition (`spraken af om`, `komt op voor`);
// adjective/adverb particles like `samen` (`samen met`) and `dicht` (`dicht bij`) form phrases instead.
const MID_CLAUSE_PARTICLES = new Set([
    'aan',
    'af',
    'in',
    'mee',
    'na',
    'neer',
    'op',
    'over',
    'terug',
    'toe',
    'uit',
    'weg',
]);

// Nouns that turn a following particle into a postpositional phrase (`die kant op moeten lopen`).
const DIRECTION_NOUNS = new Set(['kant', 'kanten', 'richting']);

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

export interface SeparableCandidate {
    readonly kind: 'finite' | 'cluster';
    readonly verbIdx: number;
    readonly particleIdx: number;
    readonly form: string;
    readonly span: Span;
    readonly vLower: string;
    readonly pLower: string;
}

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

export function planDutchSeparable(
    cue: string,
    words: readonly Word[],
    ci: number,
    maxWords: number
): DutchSeparablePlan {
    const clicked = words[ci];
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();
    const lower = normalizedLower(ci);
    const joinsPrevious = (i: number) => cue.slice(words[i - 1].end, words[i].start).trim() === '';
    const breaksClause = (i: number) =>
        CLAUSE_BREAK_WORDS.has(normalizedLower(i)) &&
        (normalizedLower(i) !== 'maar' || (i + 1 < words.length && NEW_SUBJECT.has(normalizedLower(i + 1))));

    let clauseStart = ci;
    while (clauseStart > 0 && joinsPrevious(clauseStart) && !breaksClause(clauseStart - 1)) {
        clauseStart--;
    }
    let last = ci;
    while (last + 1 < words.length && joinsPrevious(last + 1) && !breaksClause(last + 1)) {
        last++;
    }
    let punctLast = last;
    while (punctLast + 1 < words.length && joinsPrevious(punctLast + 1)) {
        punctLast++;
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
    const isPrecededByDeterminer = (idx: number) =>
        isArticleBefore(idx, idx - 1) ||
        (isArticleBefore(idx, idx - 2) && normalizedLower(idx - 1).endsWith('e'));

    // shortcut: `daar`/`hier`/`waar` earlier in the clause usually strand a preposition (`waar ik op heb gewacht`,
    // `daar geen tijd voor`, `Daar is niets aan te doen`), so a particle after one never joins a verb; in `te`/helper
    // clusters `er` strands too (`Er is niets aan te doen`), whereas finite main clauses often carry existential `er`
    // (`Vanaf het begin springt er een uit`, `Het ziet er goed uit`).
    const strandsInCluster = (idx: number) => {
        for (let i = clauseStart; i < idx; i++) if (PRONOMINAL_ADVERBS.has(normalizedLower(i))) return true;
        return false;
    };
    const strandsInFinite = (idx: number) => {
        for (let i = clauseStart; i < idx; i++) if (FINITE_STRANDING_ADVERBS.has(normalizedLower(i))) return true;
        return false;
    };
    const isDirectionalPostposition = (idx: number) =>
        idx > clauseStart && DIRECTION_NOUNS.has(normalizedLower(idx - 1));
    const isSeparableParticleAt = (idx: number) => {
        const w = normalizedLower(idx);
        if (idx === last) return SEPARABLE_PARTICLES.has(w);
        return MID_CLAUSE_PARTICLES.has(w) && idx + 1 <= last && FOLLOWING_PREPOSITIONS.has(normalizedLower(idx + 1));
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
            if (SEPARABLE_PARTICLES.has(prev2)) {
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
            joinedVerbIdx = ci + 2;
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

    // Finite-verb split forward scan (`zoek … op`): require a valid, non-stranded, non-postpositional particle at
    // every candidate position, including `last` and `punctLast` across `en`.
    if (maxWords >= 2 && last > ci && !isPrecededByDeterminer(ci)) {
        for (let p = last; p > ci; p--) {
            if (!isSeparableParticleAt(p) || strandsInFinite(p) || isDirectionalPostposition(p)) continue;
            const pLower = normalizedLower(p);
            candidates.push({
                kind: 'finite',
                verbIdx: ci,
                particleIdx: p,
                form: `${lower} ${pLower}`,
                span: { start: clicked.start, end: p === ci + 1 ? words[p].end : clicked.end },
                vLower: lower,
                pLower,
            });
        }
        // When `en` joins coordinated objects (`Ik haal Jan en Piet op`), fall back to the punctuation-end particle.
        if (
            punctLast > last &&
            normalizedLower(last + 1) === 'en' &&
            SEPARABLE_PARTICLES.has(normalizedLower(punctLast)) &&
            !strandsInFinite(punctLast) &&
            !isDirectionalPostposition(punctLast)
        ) {
            const pLower = normalizedLower(punctLast);
            candidates.push({
                kind: 'finite',
                verbIdx: ci,
                particleIdx: punctLast,
                form: `${lower} ${pLower}`,
                span: { start: clicked.start, end: clicked.end },
                vLower: lower,
                pLower,
            });
        }
    }

    // Finite-verb split backward scan from a clicked particle.
    const particleIsNoun =
        ci - 1 >= clauseStart &&
        DETERMINERS.has(normalizedLower(ci - 1)) &&
        (NOUN_PARTICLES.has(lower) || !PRONOUN_DETERMINERS.has(normalizedLower(ci - 1)));
    if (
        maxWords >= 2 &&
        !particleIsNoun &&
        isSeparableParticleAt(ci) &&
        !strandsInFinite(ci) &&
        !isDirectionalPostposition(ci)
    ) {
        for (let v = Math.max(clauseStart, ci - 8); v < ci; v++) {
            const vw = normalizedLower(v);
            if (
                DETERMINERS.has(vw) ||
                FOLLOWING_PREPOSITIONS.has(vw) ||
                PRONOMINAL_ADVERBS.has(vw) ||
                isPrecededByDeterminer(v)
            ) {
                continue;
            }
            candidates.push({
                kind: 'finite',
                verbIdx: v,
                particleIdx: ci,
                form: `${vw} ${lower}`,
                span: { start: v === ci - 1 ? words[v].start : clicked.start, end: clicked.end },
                vLower: vw,
                pLower: lower,
            });
        }
    }

    const keySet = new Set<string>();
    for (const c of candidates) {
        keySet.add(c.form);
        keySet.add(c.vLower);
        const verbSurface = normalizeTerm(words[c.verbIdx].text);
        if (verbSurface !== c.vLower) keySet.add(verbSurface);
    }

    return { candidates, lookupKeys: [...keySet], clauseStart, isPrecededByDeterminer };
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

    const morphCache = new Map<string, { readonly lemmas: ReadonlySet<string>; readonly hasMorphInfo: boolean }>();
    const verbBaseLemmas = (vLower: string) => {
        const cached = morphCache.get(vLower);
        if (cached) return cached;
        const lemmas = new Set<string>();
        let hasMorphInfo = false;
        for (const row of dictRows(vLower)) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss)) {
                    lemmas.add(gloss[0].toLowerCase());
                    hasMorphInfo = true;
                }
            }
            const tags = row.definitionTags.trim();
            if (tags.length > 0) hasMorphInfo = true;
            const hasNonStub = inspect.definitions(row).some((g) => !inspect.isInflectionStub(g));
            if (hasNonStub && (tags.length === 0 || isVerbTag(tags))) {
                lemmas.add(vLower);
            }
        }
        const result = { lemmas, hasMorphInfo };
        morphCache.set(vLower, result);
        return result;
    };

    const corroboratesLemma = (
        lemma: string,
        rows: readonly TermRow[],
        pLower: string,
        morph: { readonly lemmas: ReadonlySet<string>; readonly hasMorphInfo: boolean }
    ) => {
        const lLower = lemma.toLowerCase();
        if (!lLower.startsWith(pLower) || lLower.length <= pLower.length + 1) return false;
        if (!isVerbCompatible(rows)) return false;
        const stem = lLower.slice(pLower.length);
        return !morph.hasMorphInfo || morph.lemmas.has(stem);
    };

    const isCorroborated = (c: SeparableCandidate): boolean => {
        const formRows = dictRows(c.form);
        if (formRows.length === 0) return false;
        const morph = verbBaseLemmas(c.vLower);

        if (c.kind === 'finite') {
            if (hasNonStubDefinitions(formRows)) return false;
            const targets = new Set<string>();
            for (const row of formRows) {
                for (const gloss of row.glosses) {
                    if (isRedirect(gloss) && gloss[0] !== c.form) targets.add(gloss[0]);
                }
            }
            for (const target of targets) {
                if (corroboratesLemma(target, dictRows(target), c.pLower, morph)) return true;
            }
            return false;
        }

        if (hasNonStubDefinitions(formRows) && corroboratesLemma(c.form, formRows, c.pLower, morph)) return true;
        const targets = new Set<string>();
        for (const row of formRows) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss) && gloss[0] !== c.form) targets.add(gloss[0]);
            }
        }
        for (const target of targets) {
            if (corroboratesLemma(target, dictRows(target), c.pLower, morph)) return true;
        }
        return false;
    };

    let accepted: SeparableCandidate | undefined;
    for (const candidate of plan.candidates) {
        if (isCorroborated(candidate)) {
            accepted = candidate;
            break;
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
