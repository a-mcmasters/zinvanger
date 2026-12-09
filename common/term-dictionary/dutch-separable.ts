import * as lex from '@project/common/term-dictionary/dutch-lexicon';
import { FOLLOWING_PREPOSITIONS } from '@project/common/term-dictionary/dutch-lexicon';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { DefinitionGloss, Span, TermRow, Word } from '@project/common/term-dictionary/lookup';

export { FOLLOWING_PREPOSITIONS };

const OPEN_DELIMITER = /^[^\S\n]*["«„“‘(]/;
const OPEN_PAREN_ONLY = /^[^\S\n]*\($/;
const CLOSE_PAREN_ONLY = /^\)[^\S\n]*$/;
const INLINE_SYMBOL = /^[^\S\n]*[&/%+][^\S\n]*$/;
const COMMA_ONLY = /^,[^\S\n]*$/;
const CLOSE_QUOTE_ONLY = /^[^\S\n]*["»”][^\S\n]*$/;
const INLINE_QUOTE_PAIRS: readonly (readonly [RegExp, RegExp])[] = [
    [/^[^\S\n]*«[^\S\n]*$/, /^[^\S\n]*»[^\S\n]*$/],
    [/^[^\S\n]*"[^\S\n]*$/, /^[^\S\n]*"[^\S\n]*$/],
    [/^[^\S\n]*[„“][^\S\n]*$/, /^[^\S\n]*[”"][^\S\n]*$/],
];
const CLAUSE_END_PUNCTUATION = /[.!?;:,…][\s"'”’»)]*$/;
const CLAUSE_END_AFTER_WORD = /^["'”’»)]*[.!?;:,…]/;
const PAST_PARTICIPLE = /^(?:ge|be|ver|ont|her).*(?:en|[dt])$/;

const VERB_TAG = /^(?:v[ti]?|verb)\b/i;
const NOUN_TAG = /^(?:n|noun)\b/i;
const ADJ_TAG = /^adj\b/i;
const NOUN_OR_ADJ_TAG = /^(?:n|noun|adj)\b/i;

const MAX_FINITE_DISTANCE = 12;
const CROSSED_EN_PENALTY = 10;
const BELLEN_FINITE = new Set(['bel', 'belt', 'bellen', 'belde', 'belden']);
const PHONE_OBJECT_PRONOUNS = new Set([...lex.OBJECT_PRONOUNS, 'haar', 'ons', 'je', 'jou', 'jullie', 'u', 'ze']);

const MATCH_TIER = {
    CLUSTER: 0,
    PURE_FINITE: 1,
    HOMOGRAPH_FINITE: 2,
    INFINITIVE_SURFACE: 3,
    LEXICAL_FALLBACK: CROSSED_EN_PENALTY + 4,
} as const;
type MatchTier = (typeof MATCH_TIER)[keyof typeof MATCH_TIER];

export interface CrossedSubjectProbe {
    readonly pronoun: string;
    readonly next: string;
}

interface CandidateBase {
    readonly verbIdx: number;
    readonly particleIdx: number;
    readonly form: string;
    readonly span: Span;
    readonly vLower: string;
    readonly pLower: string;
}

export type SeparableCandidate =
    | (CandidateBase & { readonly kind: 'cluster' | 'adj_pre_verb' })
    | (CandidateBase & {
          readonly kind: 'finite';
          readonly fallbackHeadword?: string;
          readonly adjDeterminer: boolean;
          readonly canBeWassen: boolean;
          readonly precededByCopula: boolean;
          readonly isTwoWordHead: boolean;
          readonly isAdjacentBareFragment: boolean;
          readonly isMidClause: boolean;
          readonly crossedEnWords: readonly string[];
          readonly crossedSubjectProbes: readonly CrossedSubjectProbe[];
      });

export interface DutchSeparablePlan {
    readonly candidates: readonly SeparableCandidate[];
    readonly lookupKeys: readonly string[];
    readonly blockedAdjacentForms: readonly string[];
    readonly clauseStart: number;
    readonly clauseEnd: number;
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

export function isDutchParticleCandidate(word: string): boolean {
    const lower = normalizeTerm(word).toLowerCase();
    return (
        lex.SEPARABLE_PARTICLES.has(lower) || lex.MID_CLAUSE_PARTICLES.has(lower) || lower === 'om' || lower === 'eruit'
    );
}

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
    const isPlainOrSymbolGap = (gap: string) => gap.trim() === '' || INLINE_SYMBOL.test(gap);
    const matchingCloseQuote = (gap: string) => INLINE_QUOTE_PAIRS.find(([open]) => open.test(gap))?.[1];
    const isInlineQuoteEdge = (i: number) => {
        const gap = gapBefore(i);
        const closeRe = matchingCloseQuote(gap);
        if (closeRe) {
            for (let j = i + 1; j <= Math.min(words.length - 1, i + 6); j++) {
                if (closeRe.test(gapBefore(j))) return true;
                if (!isPlainOrSymbolGap(gapBefore(j))) break;
            }
        }
        if (CLOSE_QUOTE_ONLY.test(gap)) {
            for (let j = i - 1; j >= Math.max(1, i - 6); j--) {
                if (matchingCloseQuote(gapBefore(j))?.test(gap)) return true;
                if (!isPlainOrSymbolGap(gapBefore(j))) break;
            }
        }
        return false;
    };
    const isSingleWordParenthetical = (p: number) =>
        p >= 1 &&
        p + 1 < words.length &&
        COMMA_ONLY.test(gapBefore(p)) &&
        COMMA_ONLY.test(gapBefore(p + 1)) &&
        words[p].text === words[p].text.toLowerCase() &&
        lex.PARENTHETICAL_ADVERBS.has(normalizedLower(p));
    const isCommaMaarOok = (i: number) =>
        COMMA_ONLY.test(gapBefore(i)) &&
        normalizedLower(i) === 'maar' &&
        i + 1 < words.length &&
        gapBefore(i + 1).trim() === '' &&
        normalizedLower(i + 1) === 'ook' &&
        !(i + 2 < words.length && lex.SUBJECT_PRONOUNS.has(normalizedLower(i + 2)));

    // Bridge whitespace, inline symbols (`CD&V`, `5 2/3`, `40 %`), single-word parentheticals (`(Rabo)`, `, omgekeerd,`),
    // `, maar ook `, and short inline quoted titles (`« Les XX »`) without bridging multi-word parenthetical clauses.
    const joinsPrevious = (i: number) => {
        const gap = gapBefore(i);
        return (
            isPlainOrSymbolGap(gap) ||
            (OPEN_PAREN_ONLY.test(gap) && i + 1 < words.length && CLOSE_PAREN_ONLY.test(gapBefore(i + 1))) ||
            (CLOSE_PAREN_ONLY.test(gap) && i >= 2 && OPEN_PAREN_ONLY.test(gapBefore(i - 1))) ||
            isSingleWordParenthetical(i) ||
            isSingleWordParenthetical(i - 1) ||
            isCommaMaarOok(i) ||
            isInlineQuoteEdge(i)
        );
    };

    const followedByOpenDelimiter = (idx: number) =>
        idx + 1 < words.length && OPEN_DELIMITER.test(cue.slice(words[idx].end, words[idx + 1].start));

    const isUnpunctuatedCueEdge = (idx: number) =>
        idx === words.length - 1 && !CLAUSE_END_PUNCTUATION.test(cue.slice(words[idx].end));

    const endsCueWithoutPunctuation = (idx: number) =>
        idx === words.length - 1 && cue.slice(words[idx].end).trim() === '';

    const isBlockedPpEdge = (idx: number) =>
        FOLLOWING_PREPOSITIONS.has(normalizedLower(idx)) &&
        (followedByOpenDelimiter(idx) || isUnpunctuatedCueEdge(idx));

    const trailingAfter = (i: number) => (i + 1 < words.length ? gapBefore(i + 1) : cue.slice(words[i].end));
    const isNonRelativeWaar = (i: number) =>
        normalizedLower(i) === 'waar' &&
        ((i + 1 < words.length && joinsPrevious(i + 1) && normalizedLower(i + 1) === 'te') ||
            CLAUSE_END_AFTER_WORD.test(trailingAfter(i)));

    const isInfinitivalTeClause = (i: number) => {
        const intro = normalizedLower(i);
        if (intro === 'om' && i > 0 && normalizedLower(i - 1) === 'om') return false;
        const limit = Math.min(words.length - 2, i + 6);
        for (let j = i + 1; j <= limit; j++) {
            if (!joinsPrevious(j)) break;
            const wj = normalizedLower(j);
            if (wj === 'te' && joinsPrevious(j + 1) && looksLikeInfinitive(normalizedLower(j + 1))) return true;
            if (
                (lex.HARD_CLAUSE_BREAK_WORDS.has(wj) && !isNonRelativeWaar(j)) ||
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
        if (w === 'waar') return !isNonRelativeWaar(i);
        if (lex.HARD_CLAUSE_BREAK_WORDS.has(w)) return true;
        return lex.INFINITIVAL_INTRODUCERS.has(w) && isInfinitivalTeClause(i);
    };

    const isClausalRelative = (relIdx: number, maxIdx: number) => {
        if (relIdx + 1 > maxIdx || !joinsPrevious(relIdx + 1)) return false;
        const rel = normalizedLower(relIdx);
        const next = normalizedLower(relIdx + 1);
        if (rel === 'dat') {
            return lex.NEW_SUBJECT.has(next) || lex.DETERMINERS.has(next) || lex.DAT_CLAUSE_NEXT.has(next);
        }
        return (
            rel === 'die' &&
            (FOLLOWING_PREPOSITIONS.has(next) ||
                lex.CLAUSE_PRONOUNS.has(next) ||
                lex.OBJECT_PRONOUNS.has(next) ||
                lex.DAT_CLAUSE_NEXT.has(next))
        );
    };

    const isMidClauseFollower = (nextIdx: number, maxIdx: number) =>
        nextIdx <= maxIdx &&
        joinsPrevious(nextIdx) &&
        words[nextIdx].text === words[nextIdx].text.toLowerCase() &&
        (lex.FOLLOWING_MID_CLAUSE.has(normalizedLower(nextIdx)) || isClausalRelative(nextIdx, maxIdx));

    // `en` stays inside a clause only when it coordinates a short non-clausal constituent before a clause-end
    // or mid-clause particle (`Ik haal Jan en Piet op`, `Suske en Wiske een eigen volksaard mee`, `sociologisch en demografisch uiteen in`).
    const isCoordinatedEn = (i: number) => {
        if (i === 0 || !joinsPrevious(i) || i + 1 >= words.length || !joinsPrevious(i + 1)) return false;
        if (lex.SEPARABLE_PARTICLES.has(normalizedLower(i - 1))) return false;
        let segEnd = i;
        for (let k = i + 1; k < words.length; k++) {
            if ((k > i + 1 && !joinsPrevious(k)) || hardBreaksClause(k) || normalizedLower(k) === 'en') break;
            if (k - i > 7) return false;
            const wk = normalizedLower(k);
            if (lex.HELPER_VERBS.has(wk) || lex.CLAUSE_PRONOUNS.has(wk) || wk === 'te') return false;
            segEnd = k;
            if (
                k >= i + 2 &&
                lex.MID_CLAUSE_PARTICLES.has(wk) &&
                !(FOLLOWING_PREPOSITIONS.has(wk) && followedByOpenDelimiter(k)) &&
                (k + 1 >= words.length || normalizedLower(k + 1) !== 'te') &&
                isMidClauseFollower(k + 1, words.length - 1)
            ) {
                return true;
            }
        }
        return segEnd > i && lex.SEPARABLE_PARTICLES.has(normalizedLower(segEnd)) && !isBlockedPpEdge(segEnd);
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
        const w = normalizedLower(idx);
        if (!lex.NOUN_PARTICLES.has(w)) return false;
        const prev = idx - 1 >= clauseStart ? normalizedLower(idx - 1) : '';
        const directDet =
            lex.DETERMINERS.has(prev) &&
            (!lex.PRONOUN_DETERMINERS.has(prev) ||
                (lex.NEUTER_NOUN_PARTICLES.has(w) && prev !== 'haar' && prev !== 'ons'));
        return (
            directDet ||
            FOLLOWING_PREPOSITIONS.has(prev) ||
            (idx - 2 >= clauseStart && lex.DETERMINERS.has(normalizedLower(idx - 2)) && isPreNominalAdj(prev))
        );
    };

    const hasInSpan = (from: number, to: number, set: ReadonlySet<string>) => {
        for (let i = from; i <= to; i++) if (set.has(normalizedLower(i))) return true;
        return false;
    };
    const hasEarlierInClause = (idx: number, set: ReadonlySet<string>) => hasInSpan(clauseStart, idx - 1, set);
    const hasLeadingWaar = () =>
        clauseStart > 0 && joinsPrevious(clauseStart) && normalizedLower(clauseStart - 1) === 'waar';

    const hasDefinitePreverbalSubject = (verbIdx: number) => {
        for (let i = clauseStart; i < verbIdx; i++) {
            const w = normalizedLower(i);
            if (lex.VORFELD_PREPOSITIONS.has(w)) return false;
            if (lex.DEFINITE_SUBJECT_STARTERS.has(w)) return true;
        }
        return false;
    };

    // `daar`/`hier`/`waar` strand any following strandable preposition (`waar ik op heb gewacht`, `daar geen tijd voor`);
    // in clusters `er` strands too (`Er is niets aan te doen`), while in finite clauses `er` strands unless it is
    // existential (`springt er een logee uit`), lexicalized `er … uitzien`, or already absorbed by a closer preposition (`er echt op af`).
    const strandsInCluster = (idx: number) =>
        lex.STRANDABLE_PARTICLES.has(normalizedLower(idx)) &&
        (hasLeadingWaar() || hasEarlierInClause(idx, lex.PRONOMINAL_ADVERBS));
    const strandsInFinite = (verbIdx: number, particleIdx: number) => {
        const pLower = normalizedLower(particleIdx);
        if (!lex.STRANDABLE_PARTICLES.has(pLower)) return false;
        if (hasLeadingWaar() || hasEarlierInClause(particleIdx, lex.FINITE_STRANDING_ADVERBS)) return true;
        let erIdx = -1;
        for (let i = clauseStart; i < particleIdx; i++) {
            if (normalizedLower(i) === 'er') erIdx = i;
        }
        if (erIdx < 0) return false;
        if (pLower === 'uit' && lex.ZIEN_FINITE.has(normalizedLower(verbIdx))) return false;
        if (hasInSpan(erIdx + 1, particleIdx - 1, lex.STRANDABLE_PARTICLES)) return false;
        if (erIdx !== verbIdx + 1) return true;
        if (hasDefinitePreverbalSubject(verbIdx)) return true;
        return !hasInSpan(erIdx + 1, Math.min(particleIdx - 1, erIdx + 2), lex.ER_EXISTENTIAL_FOLLOWERS);
    };
    const isDirectionalPostposition = (idx: number) =>
        idx > clauseStart && lex.DIRECTION_NOUNS.has(normalizedLower(idx - 1));

    const isCircumposition = (idx: number) => {
        const rule = lex.CIRCUMPOSITION_RULES.get(normalizedLower(idx));
        if (!rule) return false;
        return hasInSpan(Math.max(clauseStart, idx - rule.maxBack), idx - 1, rule.openers);
    };

    const isPrepBeforeInterrogative = (idx: number) => {
        const w = normalizedLower(idx);
        if (!FOLLOWING_PREPOSITIONS.has(w) || idx + 1 >= words.length || !joinsPrevious(idx + 1)) return false;
        const next = normalizedLower(idx + 1);
        return (
            lex.NOMINAL_INTERROGATIVES.has(next) ||
            (lex.INTERROGATIVE_CLAUSE_PREPS.has(w) && lex.INTERROGATIVES.has(next))
        );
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

    const canEndHelperCluster = (vIdx: number) =>
        vIdx === last || (!isHelperBeforeVerb(vIdx) && isMidClauseFollower(vIdx + 1, last));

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
        if (isParticleNoun(idx) || isCircumposition(idx) || isPrepBeforeInterrogative(idx) || breaksClause(idx)) {
            return false;
        }
        if (FOLLOWING_PREPOSITIONS.has(w) && followedByOpenDelimiter(idx)) return false;
        if (idx + 1 < words.length && CLOSE_QUOTE_ONLY.test(gapBefore(idx + 1))) return false;
        if (idx === last) {
            return (
                w === 'eruit' ||
                (w === 'op' && endsCueWithoutPunctuation(idx)) ||
                (lex.SEPARABLE_PARTICLES.has(w) && !isBlockedPpEdge(idx))
            );
        }
        if (idx + 1 > last) return false;
        const nextText = words[idx + 1].text;
        if (nextText !== nextText.toLowerCase()) return false;
        const next = normalizedLower(idx + 1);
        if (w === 'samen') return next === 'met';
        if (w === 'bij') return lex.VORFELD_PREPOSITIONS.has(next);
        if (!lex.MID_CLAUSE_PARTICLES.has(w)) return false;
        if (isMidClauseFollower(idx + 1, last)) return true;
        return (
            lex.CLUSTER_INTRO_ADVERBS.has(next) &&
            idx + 2 <= last &&
            (startsCluster(idx + 2) || (normalizedLower(idx + 2) === 'te' && idx + 3 <= last))
        );
    };

    const isAdjPreVerbPair = (pIdx: number, vIdx: number) => {
        if (pIdx <= clauseStart) return false;
        const pw = normalizedLower(pIdx);
        const vw = normalizedLower(vIdx);
        return (
            lex.SEPARABLE_PARTICLES.has(pw) &&
            !FOLLOWING_PREPOSITIONS.has(pw) &&
            !isParticleNoun(pIdx) &&
            !isCircumposition(pIdx) &&
            !isDirectionalPostposition(pIdx) &&
            !strandsInCluster(pIdx) &&
            vw !== 'te' &&
            !lex.DETERMINERS.has(vw) &&
            !FOLLOWING_PREPOSITIONS.has(vw) &&
            !lex.PRONOMINAL_ADVERBS.has(vw) &&
            !isHelperBeforeVerb(vIdx)
        );
    };

    const candidates: SeparableCandidate[] = [];
    const pushFiniteCandidate = (verbIdx: number, particleIdx: number, span: Span) => {
        const vLower = normalizedLower(verbIdx);
        if (lex.SUBJECT_PRONOUNS.has(vLower)) return;
        const pLower = normalizedLower(particleIdx);
        let fallbackHeadword: string | undefined;
        if (pLower === 'eruit') {
            if (!lex.ZIEN_FINITE.has(vLower)) return;
            fallbackHeadword = 'eruitzien';
        } else if (pLower === 'op' && endsCueWithoutPunctuation(particleIdx)) {
            if (!BELLEN_FINITE.has(vLower)) return;
            const first = normalizedLower(verbIdx + 1);
            const distance = particleIdx - verbIdx;
            const hasObject =
                (distance === 2 && PHONE_OBJECT_PRONOUNS.has(first)) ||
                (distance === 3 &&
                    lex.DETERMINERS.has(first) &&
                    !lex.SEPARABLE_PARTICLES.has(normalizedLower(particleIdx - 1)));
            if (!hasObject) return;
            fallbackHeadword = 'opbellen';
        }
        let canBeWassen = false;
        if (vLower === 'was') {
            for (let i = clauseStart; i <= Math.min(last, verbIdx + 2); i++) {
                if (normalizedLower(i) === 'ik') canBeWassen = true;
            }
            if (!canBeWassen && verbIdx === clauseStart && verbIdx + 1 <= last) {
                const next = normalizedLower(verbIdx + 1);
                const isQuestion = cue.slice(words[last].end, words[last + 1]?.start).includes('?');
                canBeWassen =
                    next === 'jij' ||
                    next === 'je' ||
                    next === 'u' ||
                    (!isQuestion && !lex.WAS_THIRD_PERSON_SUBJECTS.has(next));
            }
        }
        const crossedEnWords: string[] = [];
        for (let i = verbIdx + 1; i < particleIdx; i++) {
            if (normalizedLower(i) === 'en') {
                for (let j = i + 1; j < particleIdx; j++) crossedEnWords.push(normalizedLower(j));
                break;
            }
        }
        const crossedSubjectProbes: CrossedSubjectProbe[] = [];
        for (let s = verbIdx + 1; s < particleIdx - 1; s++) {
            const pronoun = normalizedLower(s);
            if (lex.SUBJECT_PRONOUNS.has(pronoun)) {
                crossedSubjectProbes.push({ pronoun, next: normalizedLower(s + 1) });
            }
        }
        candidates.push({
            kind: 'finite',
            fallbackHeadword,
            verbIdx,
            particleIdx,
            form: `${vLower} ${pLower}`,
            span,
            vLower,
            pLower,
            adjDeterminer: isAdjDeterminer(verbIdx),
            canBeWassen,
            precededByCopula: hasEarlierInClause(verbIdx, lex.FINITE_COPULAS),
            isTwoWordHead: verbIdx === clauseStart && last - clauseStart + 1 <= 2,
            isAdjacentBareFragment:
                verbIdx > clauseStart &&
                particleIdx === verbIdx + 1 &&
                !hasInSpan(clauseStart, last, lex.CLAUSE_PRONOUNS) &&
                !hasInSpan(clauseStart, verbIdx - 1, lex.DETERMINERS),
            isMidClause: particleIdx !== last,
            crossedEnWords,
            crossedSubjectProbes,
        });
    };

    const blockedAdjacentForms: string[] = [];

    const pushCluster = (particleIdx: number, verbIdx: number, kind: 'cluster' | 'adj_pre_verb' = 'cluster') => {
        if (
            isParticleNoun(particleIdx) ||
            strandsInCluster(particleIdx) ||
            isDirectionalPostposition(particleIdx) ||
            isCircumposition(particleIdx)
        ) {
            return;
        }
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

    if (maxWords >= 2 && last > ci && !isDirectDeterminer(ci) && !FOLLOWING_PREPOSITIONS.has(lower)) {
        for (let p = Math.min(last, ci + MAX_FINITE_DISTANCE); p > ci; p--) {
            if (
                startsCluster(p) ||
                !isSeparableParticleAt(p) ||
                strandsInFinite(ci, p) ||
                isDirectionalPostposition(p)
            ) {
                continue;
            }
            pushFiniteCandidate(ci, p, { start: clicked.start, end: p === ci + 1 ? words[p].end : clicked.end });
        }
    }

    if (maxWords >= 2 && !startsCluster(ci) && isSeparableParticleAt(ci) && !isDirectionalPostposition(ci)) {
        for (let v = Math.max(clauseStart, ci - MAX_FINITE_DISTANCE); v < ci; v++) {
            const vw = normalizedLower(v);
            if (
                lex.DETERMINERS.has(vw) ||
                FOLLOWING_PREPOSITIONS.has(vw) ||
                lex.PRONOMINAL_ADVERBS.has(vw) ||
                isDirectDeterminer(v) ||
                strandsInFinite(v, ci)
            ) {
                continue;
            }
            pushFiniteCandidate(v, ci, { start: v === ci - 1 ? words[v].start : clicked.start, end: clicked.end });
        }
    }

    const keySet = new Set<string>();
    for (const c of candidates) {
        keySet.add(c.form);
        keySet.add(c.vLower);
        if (c.kind === 'finite') {
            for (const w of c.crossedEnWords) keySet.add(w);
            for (const probe of c.crossedSubjectProbes) keySet.add(probe.next);
        }
    }

    return {
        candidates,
        lookupKeys: [...keySet],
        blockedAdjacentForms,
        clauseStart,
        clauseEnd: last,
        isPrecededByDeterminer,
    };
}

interface WordMorph {
    readonly lemmas: ReadonlySet<string>;
    readonly hasMorphInfo: boolean;
    readonly hasOwnVerb: boolean;
    readonly hasOwnAdj: boolean;
    readonly hasOwnNonVerb: boolean;
    readonly hasOwnNounOrUntagged: boolean;
    readonly hasOwnNounOrAdj: boolean;
    readonly hasVerbRedirect: boolean;
}

export function resolveDutchSeparable(
    plan: DutchSeparablePlan,
    rowsOf: (term: string) => readonly TermRow[],
    inspect: RowInspector
): SeparableResolution {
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
        const m = {
            lemmas,
            hasMorphInfo: false,
            hasOwnVerb: false,
            hasOwnAdj: false,
            hasOwnNonVerb: false,
            hasOwnNounOrUntagged: false,
            hasOwnNounOrAdj: false,
            hasVerbRedirect: false,
        };
        for (const row of rowsOf(wLower)) {
            for (const gloss of row.glosses) {
                if (isRedirect(gloss)) {
                    const target = gloss[0];
                    lemmas.add(target.toLowerCase());
                    m.hasMorphInfo = true;
                    if (!m.hasVerbRedirect && isVerbCompatible(rowsOf(target))) m.hasVerbRedirect = true;
                }
            }
            const tags = row.definitionTags.trim();
            if (tags.length > 0) m.hasMorphInfo = true;
            if (inspect.definitions(row).some((g) => !inspect.isInflectionStub(g))) {
                if (tags.length === 0 || hasTag(tags, VERB_TAG)) {
                    lemmas.add(wLower);
                    if (hasTag(tags, VERB_TAG)) m.hasOwnVerb = true;
                }
                if (tags.length > 0 && !hasTag(tags, VERB_TAG)) m.hasOwnNonVerb = true;
                if (hasTag(tags, ADJ_TAG)) m.hasOwnAdj = true;
                if (tags.length === 0 || hasTag(tags, NOUN_TAG)) m.hasOwnNounOrUntagged = true;
                if (hasTag(tags, NOUN_OR_ADJ_TAG)) m.hasOwnNounOrAdj = true;
            }
        }
        morphCache.set(wLower, m);
        return m;
    };

    const corroboratedStem = (
        lemma: string,
        rows: readonly TermRow[],
        candidate: SeparableCandidate,
        morph: WordMorph
    ): string | undefined => {
        const { pLower } = candidate;
        const lLower = lemma.toLowerCase();
        if (!lLower.startsWith(pLower) || lLower.length <= pLower.length + 1) return undefined;
        if (!isVerbCompatible(rows)) return undefined;
        const stem = lLower.slice(pLower.length);
        if (pLower === 'waar' && stem !== 'maken' && !(candidate.kind === 'finite' && stem === 'nemen')) {
            return undefined;
        }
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

    const matchTier = (c: SeparableCandidate): MatchTier | undefined => {
        const formRows = rowsOf(c.form);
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
                if (morph.hasOwnAdj && c.isAdjacentBareFragment && !lex.COMMON_IMPERATIVES.has(c.vLower)) {
                    return undefined;
                }
                for (let wi = 0; wi < c.crossedEnWords.length; wi++) {
                    const wm = wordMorph(c.crossedEnWords[wi]);
                    const isVerb = wm.hasVerbRedirect || wm.hasOwnVerb;
                    if (isVerb && !wm.hasOwnNounOrAdj) return undefined;
                    if (
                        wi === 0 &&
                        isVerb &&
                        c.crossedEnWords.length >= 2 &&
                        (lex.DETERMINERS.has(c.crossedEnWords[1]) ||
                            lex.OBJECT_PRONOUNS.has(c.crossedEnWords[1]) ||
                            lex.SUBJECT_PRONOUNS.has(c.crossedEnWords[1]))
                    ) {
                        return undefined;
                    }
                }
                for (const { pronoun, next } of c.crossedSubjectProbes) {
                    if (
                        lex.PURE_SUBJECT_PRONOUNS.has(pronoun) &&
                        lex.HELPER_VERBS.has(next) &&
                        (next !== 'zijn' || lex.ZIJN_SUBJECTS.has(pronoun))
                    ) {
                        return undefined;
                    }
                    if (lex.DETERMINERS.has(next)) continue;
                    const wm = wordMorph(next);
                    if ((wm.hasVerbRedirect || wm.hasOwnVerb) && !wm.hasOwnNonVerb) return undefined;
                }
                let bestFiniteTier: MatchTier | undefined;
                const targets = redirectTargets(c.form, formRows);
                for (const target of targets) {
                    const stem = corroboratedStem(target, rowsOf(target), c, morph);
                    if (stem === undefined) continue;
                    if (c.vLower === 'was' && stem === 'wassen' && !c.canBeWassen) continue;
                    if (c.pLower === 'samen' && c.isMidClause && stem === 'gaan') continue;
                    const fallback =
                        c.fallbackHeadword ?? (c.pLower === 'waar' && stem === 'nemen' ? 'waarnemen' : undefined);
                    if (fallback !== undefined) {
                        if (
                            targets.size === 1 &&
                            target.toLowerCase() === fallback &&
                            morph.lemmas.has(stem) &&
                            hasNonStubDefinitions(rowsOf(target))
                        ) {
                            return MATCH_TIER.LEXICAL_FALLBACK;
                        }
                        continue;
                    }
                    const tier =
                        c.vLower === stem
                            ? MATCH_TIER.INFINITIVE_SURFACE
                            : morph.hasOwnNounOrAdj
                              ? MATCH_TIER.HOMOGRAPH_FINITE
                              : MATCH_TIER.PURE_FINITE;
                    if (bestFiniteTier === undefined || tier < bestFiniteTier) bestFiniteTier = tier;
                }
                return bestFiniteTier;
            }
            case 'adj_pre_verb':
            case 'cluster': {
                if (c.kind === 'adj_pre_verb' && morph.hasMorphInfo && !morph.hasOwnVerb && !morph.hasVerbRedirect) {
                    return undefined;
                }
                if (hasNonStubDefinitions(formRows) && corroboratedStem(c.form, formRows, c, morph) !== undefined) {
                    return MATCH_TIER.CLUSTER;
                }
                for (const target of redirectTargets(c.form, formRows)) {
                    if (corroboratedStem(target, rowsOf(target), c, morph) !== undefined) {
                        return MATCH_TIER.CLUSTER;
                    }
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
    let bestRank = Infinity;
    for (const candidate of plan.candidates) {
        const tier = matchTier(candidate);
        if (tier === undefined) continue;
        const crossedEnPenalty =
            candidate.kind === 'finite' && candidate.crossedEnWords.length > 0 ? CROSSED_EN_PENALTY : 0;
        const rank = crossedEnPenalty + tier;
        if (rank < bestRank) {
            accepted = candidate;
            bestRank = rank;
            if (rank === MATCH_TIER.CLUSTER) break;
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
