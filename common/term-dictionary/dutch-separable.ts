import * as lex from '@project/common/term-dictionary/dutch-lexicon';
import { FOLLOWING_PREPOSITIONS } from '@project/common/term-dictionary/dutch-lexicon';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { DefinitionGloss, Span, TermRow, Word } from '@project/common/term-dictionary/lookup';

export { FOLLOWING_PREPOSITIONS };

const OPEN_DELIMITER = /^[^\S\n]*["«„“‘(]/;
const OPEN_PAREN_ONLY = /^[^\S\n]*\($/;
const CLOSE_PAREN_ONLY = /^\)[^\S\n]*$/;
const CLAUSE_END_PUNCTUATION = /[.!?;:,…][\s"'”’»)]*$/;
const PAST_PARTICIPLE = /^(?:ge|be|ver|ont|her).*(?:en|[dt])$/;

const VERB_TAG = /^(?:v[ti]?|verb)\b/i;
const NOUN_TAG = /^(?:n|noun)\b/i;
const NOUN_OR_ADJ_TAG = /^(?:n|noun|adj)\b/i;

export type SeparableCandidate =
    | {
          readonly kind: 'cluster' | 'adj_pre_verb';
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
    readonly blockedAdjacentForms: readonly string[];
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

const hasTag = (definitionTags: string, pattern: RegExp) =>
    definitionTags
        .trim()
        .split(/\s+/)
        .some((tag) => pattern.test(tag));

const looksLikeInfinitive = (w: string) => (w.length >= 4 && w.endsWith('en')) || lex.MONOSYLLABIC_INFINITIVES.has(w);

const isPreNominalAdj = (w: string) => w.endsWith('e') || lex.UNINFLECTED_PRENOMINAL_ADJS.has(w);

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

    const isUnpunctuatedCueEdge = (idx: number) =>
        idx === words.length - 1 && !CLAUSE_END_PUNCTUATION.test(cue.slice(words[idx].end));

    const isBlockedPpEdge = (idx: number) =>
        FOLLOWING_PREPOSITIONS.has(normalizedLower(idx)) &&
        (followedByOpenDelimiter(idx) || isUnpunctuatedCueEdge(idx));

    const isInfinitivalTeClause = (i: number) => {
        const intro = normalizedLower(i);
        if (intro === 'om' && i > 0 && normalizedLower(i - 1) === 'om') return false;
        const limit = Math.min(words.length - 2, i + 6);
        for (let j = i + 1; j <= limit; j++) {
            if (!joinsPrevious(j)) break;
            const wj = normalizedLower(j);
            if (wj === 'te' && joinsPrevious(j + 1) && looksLikeInfinitive(normalizedLower(j + 1))) return true;
            if (
                lex.HARD_CLAUSE_BREAK_WORDS.has(wj) ||
                (lex.INFINITIVAL_INTRODUCERS.has(wj) && !(wj === 'om' && j === i + 1 && intro === 'om'))
            ) {
                break;
            }
        }
        return false;
    };

    const hardBreaksClause = (i: number) => {
        const w = normalizedLower(i);
        if (w === 'maar') return i + 1 < words.length && lex.NEW_SUBJECT.has(normalizedLower(i + 1));
        if (lex.HARD_CLAUSE_BREAK_WORDS.has(w)) return true;
        return lex.INFINITIVAL_INTRODUCERS.has(w) && isInfinitivalTeClause(i);
    };

    // `en` stays inside a clause only when it coordinates a short non-clausal constituent before a particle
    // (`Ik haal Jan en Piet op`, `gefrustreerd en beschaamd af`, `politie-agenten en militairen vrij om … te`).
    const isCoordinatedEn = (i: number) => {
        if (i === 0 || !joinsPrevious(i) || i + 1 >= words.length || !joinsPrevious(i + 1)) return false;
        if (lex.SEPARABLE_PARTICLES.has(normalizedLower(i - 1))) return false;
        let segEnd = i + 1;
        while (
            segEnd + 1 < words.length &&
            joinsPrevious(segEnd + 1) &&
            !hardBreaksClause(segEnd + 1) &&
            normalizedLower(segEnd + 1) !== 'en'
        ) {
            if (++segEnd - i > 4) return false;
        }
        for (let k = i + 1; k <= segEnd; k++) {
            const wk = normalizedLower(k);
            if (lex.HELPER_VERBS.has(wk) || lex.CLAUSE_PRONOUNS.has(wk) || wk === 'te') return false;
        }
        return lex.SEPARABLE_PARTICLES.has(normalizedLower(segEnd)) && !isBlockedPpEdge(segEnd);
    };

    const breaksClause = (i: number) => hardBreaksClause(i) || (normalizedLower(i) === 'en' && !isCoordinatedEn(i));

    let clauseStart = ci;
    while (clauseStart > 0 && joinsPrevious(clauseStart) && !breaksClause(clauseStart - 1)) clauseStart--;
    let last = ci;
    while (last + 1 < words.length && joinsPrevious(last + 1) && !breaksClause(last + 1)) last++;

    // A clause-initial `het`/`dat`/`die`… is the subject (`Het komt vandaag aan`) unless the finite verb follows the
    // word after it (`Het licht gaat aan`). `zijn` after a plural/demonstrative subject (`Dat zijn rode bieten`) is a verb.
    const isArticleBefore = (idx: number, d: number) => {
        if (d < clauseStart) return false;
        const det = normalizedLower(d);
        if (!lex.DETERMINERS.has(det)) return false;
        if (det === 'zijn' && d > clauseStart && lex.ZIJN_SUBJECTS.has(normalizedLower(d - 1))) return false;
        return (
            d > clauseStart ||
            !lex.PRONOUN_DETERMINERS.has(det) ||
            (idx + 1 <= last && lex.HELPER_VERBS.has(normalizedLower(idx + 1)))
        );
    };
    const isDirectDeterminer = (idx: number) => isArticleBefore(idx, idx - 1);
    const isAdjDeterminer = (idx: number) => isArticleBefore(idx, idx - 2) && isPreNominalAdj(normalizedLower(idx - 1));
    const isPrecededByDeterminer = (idx: number) => isDirectDeterminer(idx) || isAdjDeterminer(idx);

    const isParticleNoun = (idx: number) => {
        if (!lex.NOUN_PARTICLES.has(normalizedLower(idx))) return false;
        return (
            (idx - 1 >= clauseStart && lex.DETERMINERS.has(normalizedLower(idx - 1))) ||
            (idx - 2 >= clauseStart &&
                lex.DETERMINERS.has(normalizedLower(idx - 2)) &&
                isPreNominalAdj(normalizedLower(idx - 1)))
        );
    };

    // shortcut: `daar`/`hier`/`waar` earlier in the clause usually strand a preposition (`waar ik op heb gewacht`,
    // `daar geen tijd voor`, `Daar is niets aan te doen`), so a strandable particle after one never joins a verb;
    // in `te`/helper clusters `er` strands too (`Er is niets aan te doen`), whereas finite main clauses often carry
    // existential `er` (`Vanaf het begin springt er een uit`, `Het ziet er goed uit`).
    const hasEarlierInClause = (idx: number, set: ReadonlySet<string>) => {
        for (let i = clauseStart; i < idx; i++) if (set.has(normalizedLower(i))) return true;
        return false;
    };
    const strandsInCluster = (idx: number) =>
        lex.STRANDABLE_PARTICLES.has(normalizedLower(idx)) && hasEarlierInClause(idx, lex.PRONOMINAL_ADVERBS);
    const strandsInFinite = (idx: number) =>
        lex.STRANDABLE_PARTICLES.has(normalizedLower(idx)) && hasEarlierInClause(idx, lex.FINITE_STRANDING_ADVERBS);
    const isDirectionalPostposition = (idx: number) =>
        idx > clauseStart && lex.DIRECTION_NOUNS.has(normalizedLower(idx - 1));

    const isCircumpositionHeen = (idx: number) => {
        if (normalizedLower(idx) !== 'heen') return false;
        for (let i = Math.max(clauseStart, idx - 6); i < idx; i++) {
            if (lex.CIRCUMPOSITION_PREPS_FOR_HEEN.has(normalizedLower(i))) return true;
        }
        return false;
    };

    const contiguous = (from: number, to: number) => {
        if (to > last) return false;
        for (let i = from + 1; i <= to; i++) if (!joinsPrevious(i)) return false;
        return true;
    };

    const isDoubleOm = (idx: number) =>
        normalizedLower(idx) === 'om' && idx > 0 && joinsPrevious(idx) && normalizedLower(idx - 1) === 'om';

    const isClusterParticle = (idx: number) => lex.SEPARABLE_PARTICLES.has(normalizedLower(idx)) || isDoubleOm(idx);

    const isHelperBeforeVerb = (vIdx: number) => {
        if (!lex.HELPER_VERBS.has(normalizedLower(vIdx)) || vIdx + 1 > last || !joinsPrevious(vIdx + 1)) return false;
        const next = normalizedLower(vIdx + 1);
        return looksLikeInfinitive(next) || PAST_PARTICIPLE.test(next);
    };

    const isClausalDat = (datIdx: number) => {
        if (datIdx + 1 > last || normalizedLower(datIdx) !== 'dat') return false;
        const next = normalizedLower(datIdx + 1);
        return lex.NEW_SUBJECT.has(next) || lex.DETERMINERS.has(next) || lex.DAT_CLAUSE_NEXT.has(next);
    };

    const canEndHelperCluster = (vIdx: number) => {
        if (vIdx === last) return true;
        if (vIdx + 1 > last || !joinsPrevious(vIdx + 1) || isHelperBeforeVerb(vIdx)) return false;
        const nextText = words[vIdx + 1].text;
        if (nextText !== nextText.toLowerCase()) return false;
        return lex.FOLLOWING_MID_CLAUSE.has(normalizedLower(vIdx + 1)) || isClausalDat(vIdx + 1);
    };

    // Single source of truth for `te` and helper-verb cluster shapes, shared by verb clicks, particle clicks, and `startsCluster`.
    const clusterVerbFor = (p: number): number | undefined => {
        if (!isClusterParticle(p) || !contiguous(p, p + 2)) return undefined;
        const w1 = normalizedLower(p + 1);
        const w2 = normalizedLower(p + 2);
        if (w1 === 'te') {
            if (contiguous(p + 2, p + 3) && lex.HELPER_VERBS.has(w2) && looksLikeInfinitive(normalizedLower(p + 3))) {
                return p + 3;
            }
            return isHelperBeforeVerb(p + 2) ? undefined : p + 2;
        }
        if (
            lex.TE_PRE_HELPERS.has(w1) &&
            w2 === 'te' &&
            contiguous(p + 2, p + 3) &&
            looksLikeInfinitive(normalizedLower(p + 3))
        ) {
            return p + 3;
        }
        if (lex.HELPER_VERBS.has(w1)) {
            if (canEndHelperCluster(p + 2) && (w1 !== 'zijn' || PAST_PARTICIPLE.test(w2))) return p + 2;
            if (contiguous(p + 2, p + 3) && lex.HELPER_VERBS.has(w2) && canEndHelperCluster(p + 3)) return p + 3;
        }
        return undefined;
    };

    const startsCluster = (idx: number) => clusterVerbFor(idx) !== undefined;

    const isSeparableParticleAt = (idx: number) => {
        const w = normalizedLower(idx);
        if (isParticleNoun(idx) || isCircumpositionHeen(idx) || breaksClause(idx)) return false;
        if (idx === last) return lex.SEPARABLE_PARTICLES.has(w) && !isBlockedPpEdge(idx);
        if (!lex.MID_CLAUSE_PARTICLES.has(w) || idx + 1 > last) return false;
        const nextText = words[idx + 1].text;
        if (nextText !== nextText.toLowerCase()) return false;
        const next = normalizedLower(idx + 1);
        if (lex.FOLLOWING_MID_CLAUSE.has(next) || isClausalDat(idx + 1)) return true;
        return (
            lex.CLUSTER_INTRO_ADVERBS.has(next) &&
            idx + 2 <= last &&
            (startsCluster(idx + 2) || (normalizedLower(idx + 2) === 'te' && idx + 3 <= last))
        );
    };

    const isAdjPreVerbPair = (pIdx: number, vIdx: number) => {
        const pw = normalizedLower(pIdx);
        const vw = normalizedLower(vIdx);
        return (
            lex.SEPARABLE_PARTICLES.has(pw) &&
            !FOLLOWING_PREPOSITIONS.has(pw) &&
            !isParticleNoun(pIdx) &&
            !isCircumpositionHeen(pIdx) &&
            !isDirectionalPostposition(pIdx) &&
            !strandsInCluster(pIdx) &&
            vw !== 'te' &&
            !lex.DETERMINERS.has(vw) &&
            !FOLLOWING_PREPOSITIONS.has(vw) &&
            !lex.PRONOMINAL_ADVERBS.has(vw) &&
            !isHelperBeforeVerb(vIdx)
        );
    };

    const makeFiniteCandidate = (verbIdx: number, particleIdx: number, span: Span): SeparableCandidate => {
        const vLower = normalizedLower(verbIdx);
        const pLower = normalizedLower(particleIdx);
        let hasIkNearby = false;
        if (vLower === 'was') {
            for (let i = clauseStart; i <= Math.min(last, verbIdx + 2); i++) {
                if (normalizedLower(i) === 'ik') {
                    hasIkNearby = true;
                    break;
                }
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
            precededByCopula: hasEarlierInClause(verbIdx, lex.FINITE_COPULAS),
            isTwoWordHead: verbIdx === clauseStart && last - clauseStart + 1 <= 2,
            crossedEnWords,
        };
    };

    const candidates: SeparableCandidate[] = [];
    const blockedAdjacentForms: string[] = [];

    const pushCluster = (particleIdx: number, verbIdx: number, kind: 'cluster' | 'adj_pre_verb' = 'cluster') => {
        if (strandsInCluster(particleIdx) || isDirectionalPostposition(particleIdx)) return;
        const pLower = normalizedLower(particleIdx);
        const vLower = normalizedLower(verbIdx);
        candidates.push({
            kind,
            verbIdx,
            particleIdx,
            form: pLower + vLower,
            span: { start: words[particleIdx].start, end: words[verbIdx].end },
            vLower,
            pLower,
        });
    };

    // Cluster joins (`op te laden`, `op te kunnen laden`, `op zit te letten`, `om om te kijken`, `op wil laden`,
    // `op zou moeten zoeken`, `tegemoet kwam`) take priority over finite-split lookback.
    for (const p of [ci - 2, ci - 3]) {
        if (p >= clauseStart && clusterVerbFor(p) === ci) {
            pushCluster(p, ci);
            break;
        }
    }
    if (ci >= clauseStart + 1 && joinsPrevious(ci) && isAdjPreVerbPair(ci - 1, ci)) {
        pushCluster(ci - 1, ci, 'adj_pre_verb');
    }

    const clusterVerb = clusterVerbFor(ci);
    if (clusterVerb !== undefined) pushCluster(ci, clusterVerb);
    if (ci + 1 <= last && joinsPrevious(ci + 1) && isAdjPreVerbPair(ci, ci + 1)) {
        pushCluster(ci, ci + 1, 'adj_pre_verb');
    }

    // Track adjacent `<verb> <prep>` suppressed at an unpunctuated PP cue edge (`David woont in`) so redirect-only
    // phrase fallback cannot re-introduce it if the verb has no own entry.
    if (ci + 1 === last && joinsPrevious(ci + 1) && isBlockedPpEdge(ci + 1)) {
        blockedAdjacentForms.push(`${lower} ${normalizedLower(ci + 1)}`);
    }
    if (ci === last && ci > clauseStart && joinsPrevious(ci) && isBlockedPpEdge(ci)) {
        blockedAdjacentForms.push(`${normalizedLower(ci - 1)} ${lower}`);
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
                lex.DETERMINERS.has(vw) ||
                FOLLOWING_PREPOSITIONS.has(vw) ||
                lex.PRONOMINAL_ADVERBS.has(vw) ||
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

    return { candidates, lookupKeys: [...keySet], blockedAdjacentForms, clauseStart, isPrecededByDeterminer };
}

interface WordMorph {
    readonly lemmas: ReadonlySet<string>;
    readonly hasMorphInfo: boolean;
    readonly hasOwnVerb: boolean;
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
        return tagged.length === 0 || tagged.some((row) => hasTag(row.definitionTags, VERB_TAG));
    };

    const morphCache = new Map<string, WordMorph>();
    const wordMorph = (wLower: string): WordMorph => {
        const cached = morphCache.get(wLower);
        if (cached) return cached;
        const lemmas = new Set<string>();
        let hasMorphInfo = false;
        let hasOwnVerb = false;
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
            if (inspect.definitions(row).some((g) => !inspect.isInflectionStub(g))) {
                if (tags.length === 0 || hasTag(tags, VERB_TAG)) {
                    lemmas.add(wLower);
                    if (hasTag(tags, VERB_TAG)) hasOwnVerb = true;
                }
                if (tags.length === 0 || hasTag(tags, NOUN_TAG)) hasOwnNounOrUntagged = true;
                if (hasTag(tags, NOUN_OR_ADJ_TAG)) hasOwnNounOrAdj = true;
            }
        }
        const result = { lemmas, hasMorphInfo, hasOwnVerb, hasOwnNounOrUntagged, hasOwnNounOrAdj, hasVerbRedirect };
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

    const redirectTargets = (form: string, rows: readonly TermRow[]) => {
        const targets = new Set<string>();
        for (const row of rows) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss) && gloss[0] !== form) targets.add(gloss[0]);
            }
        }
        return targets;
    };

    // Returns match priority tier (0 = cluster / adj_pre_verb, 1 = pure conjugated finite verb,
    // 2 = homograph finite verb, 3 = infinitive/plural-present surface), or undefined when rejected.
    const matchTier = (c: SeparableCandidate): number | undefined => {
        const formRows = dictRows(c.form);
        if (formRows.length === 0) return undefined;
        const morph = wordMorph(c.vLower);

        switch (c.kind) {
            case 'finite': {
                if (hasNonStubDefinitions(formRows)) return undefined;
                if (c.adjDeterminer && morph.hasOwnNounOrUntagged) return undefined;
                if (morph.hasOwnNounOrAdj) {
                    if (c.precededByCopula) return undefined;
                    if (c.isTwoWordHead && !lex.COMMON_IMPERATIVES.has(c.vLower)) return undefined;
                }
                for (const w of c.crossedEnWords) {
                    const wm = wordMorph(w);
                    if (wm.hasVerbRedirect && !wm.hasOwnNounOrAdj) return undefined;
                }
                let bestFiniteTier: number | undefined;
                for (const target of redirectTargets(c.form, formRows)) {
                    const stem = corroboratedStem(target, dictRows(target), c.pLower, morph);
                    if (stem === undefined) continue;
                    if (c.vLower === 'was' && stem === 'wassen' && !c.hasIkNearby) continue;
                    const tier = c.vLower === stem ? 3 : morph.hasOwnNounOrAdj ? 2 : 1;
                    if (bestFiniteTier === undefined || tier < bestFiniteTier) bestFiniteTier = tier;
                }
                return bestFiniteTier;
            }
            case 'adj_pre_verb':
            case 'cluster': {
                if (c.kind === 'adj_pre_verb' && morph.hasMorphInfo && !morph.hasOwnVerb && !morph.hasVerbRedirect) {
                    return undefined;
                }
                if (
                    hasNonStubDefinitions(formRows) &&
                    corroboratedStem(c.form, formRows, c.pLower, morph) !== undefined
                ) {
                    return 0;
                }
                for (const target of redirectTargets(c.form, formRows)) {
                    if (corroboratedStem(target, dictRows(target), c.pLower, morph) !== undefined) return 0;
                }
                return undefined;
            }
            default: {
                const _exhaustive: never = c;
                return _exhaustive;
            }
        }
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

    const rejectedAdjacentForms = new Set<string>(plan.blockedAdjacentForms);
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
