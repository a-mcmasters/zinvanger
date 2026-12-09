import {
    buildDutchContextPrior,
    planDutchNeighborKeys,
    shouldDemoteDutchMwe,
} from '@project/common/term-dictionary/dutch-context';
import {
    isDutchParticleCandidate,
    planDutchSeparable,
    resolveDutchSeparable,
} from '@project/common/term-dictionary/dutch-separable';
import { dutchStudyPhrases } from '@project/common/term-dictionary/dutch-study-phrases';
import { normalizeTerm } from '@project/common/term-dictionary/format';
import type { TermEntry, TermGloss, TermRedirect } from '@project/common/term-dictionary/format';
import { pruneRedirectTargets, resolveForm } from '@project/common/term-dictionary/form-resolver';
import type { RowsOf, SenseMeta } from '@project/common/term-dictionary/form-resolver';
import { splitGloss } from '@project/common/term-dictionary/gloss-content';
import { separableSentence } from '@project/common/term-dictionary/lookup-context';
import type { LookupContext } from '@project/common/term-dictionary/lookup-context';
import { glossText } from '@project/common/term-dictionary/render';
import { selectBestMatch } from '@project/common/term-dictionary/sense-scorer';
import { definitions, hasOwnNonStubDefinitions, isInflectionStub } from '@project/common/term-dictionary/wty-metadata';

export interface TermRow extends TermEntry {
    readonly dictionary: string;
}

/** The storage seam: Dexie in the app, a Map in tests and probes. */
export interface TermSource {
    /** The most words in one headword; phrases longer than this are not looked up. */
    readonly maxTermWords?: number;
    get(terms: readonly string[]): Promise<ReadonlyMap<string, readonly TermRow[]>>;
}

/** UTF-16 offsets into the cue. */
export interface Span {
    readonly start: number;
    readonly end: number;
}

export interface Word extends Span {
    readonly text: string;
}

export interface LookupRequest {
    readonly cue: string;
    readonly context?: LookupContext;
    /** The clicked word or the full span of an underlined study phrase. */
    readonly span: Span;
    /** Look up only the learner's selected phrase. */
    readonly exact?: boolean;
    /** Titles in display order, already filtered to the track's language. */
    readonly dictionaries: readonly string[];
    readonly language: string;
}

export type DefinitionGloss = Exclude<TermGloss, TermRedirect>;

export interface SenseGroup {
    readonly headword: string;
    /** The definite article of this Dutch noun headword, when its dictionary row identifies one. */
    readonly dutchArticle?: 'de' | 'het';
    /** The clicked form, when these senses come from following its deinflection gloss. */
    readonly via?: string;
    readonly dictionary: string;
    readonly definitionTags: string;
    readonly termTags: string;
    readonly glosses: readonly DefinitionGloss[];
}

export interface Candidate {
    readonly form: string;
    readonly span: Span;
    readonly splitVerb?: true;
    /** The form itself when it has definitions, otherwise its defined targets. Known marks the selected sense's headword instead. */
    readonly lemmas: readonly string[];
    readonly senses: readonly SenseGroup[];
}

export interface SenseSelection {
    readonly candidate: number;
    readonly sense: number;
}

export type LookupResult =
    | {
          readonly kind: 'found';
          readonly candidates: readonly Candidate[];
          /** The suggested meaning for the clicked word or phrase. */
          readonly bestMatches?: readonly SenseSelection[];
      }
    | { readonly kind: 'miss'; readonly word: string };

const WORD = /['’]?[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

/** The one word splitter for clicks and annotations. A language that needs its own rules branches here. */
export function splitWords(text: string): Word[] {
    return [...text.matchAll(WORD)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
}

interface Form {
    readonly form: string;
    readonly span: Span;
}

interface Phrase extends Form {
    readonly words: number;
    readonly wordIndex: number;
    readonly exact: 0 | 1;
}

interface ResolvedCandidate {
    readonly candidate: Candidate;
    readonly meta: readonly SenseMeta[];
}

// shortcut: phrases over 16 words are never offered (wty-nl-nl's longest headword has 14); raise it for a dictionary with longer ones.
const MAX_PHRASE_WORDS = 16;

const SENTENCE_END = /[.!?…]["'”’»)]*\s+$/;
const dutchArticles = { common: 'de', neuter: 'het' } as const;

export async function lookup(
    source: TermSource,
    { cue, span, dictionaries, language, exact, context }: LookupRequest
): Promise<LookupResult> {
    const words = splitWords(cue);
    const ci = words.findIndex((w) => span.start >= w.start && span.start < w.end);
    if (ci < 0) return { kind: 'miss', word: cue.slice(span.start, span.end) };
    const order = new Map(dictionaries.map((title, i) => [title, i]));
    if (exact) {
        const surface = cue.slice(span.start, span.end);
        const form = normalizeTerm(surface.normalize('NFC').replace(/\s+/gu, ' '));
        const forms = [...new Set([form, form.toLowerCase()])];
        const rowsOf = await readWithTargets(source, order, forms, language);
        const entries = forms
            .map((form) => resolveCardCandidate({ form, span }, rowsOf, order, language))
            .filter(({ candidate }) => candidate.senses.length > 0);
        if (!entries.length) return { kind: 'miss', word: surface };
        const { candidate: top, meta: topMeta } = entries[0];
        return {
            kind: 'found',
            candidates: entries.map(({ candidate }) => candidate),
            bestMatches: [selectBestMatch({ top, topMeta, cue, words, ci, language, splitWords })],
        };
    }
    const clicked = words[ci];
    const clickedPhrase =
        language === 'nl' && span.start === clicked.start && span.end > clicked.end
            ? dutchStudyPhrases(cue).find((phrase) => phrase.start === span.start && phrase.end === span.end)
            : undefined;
    const lineStart = (i: number) => i === 0 || cue.slice(words[i - 1].end, words[i].start).includes('\n');
    const afterSentenceEnd = (i: number) =>
        language === 'nl' && i > 0 && SENTENCE_END.test(cue.slice(words[i - 1].end, words[i].start));

    const word = normalizeTerm(clicked.text);
    const lower = word.toLowerCase();
    const wordForms: Form[] = [...new Set(lineStart(ci) ? [lower, word] : [word, lower])].map((form) => ({
        form,
        span: { start: clicked.start, end: clicked.end },
    }));
    const phrases: Phrase[] = [];
    const secondReadPhrases: Phrase[] = [];
    const maxWords = Math.min(source.maxTermWords ?? MAX_PHRASE_WORDS, MAX_PHRASE_WORDS);
    const joinsPrevious = (i: number) => cue.slice(words[i - 1].end, words[i].start).trim() === '';
    for (let wordIndex = ci; wordIndex >= 0 && ci - wordIndex < maxWords; wordIndex--) {
        if (wordIndex < ci && !joinsPrevious(wordIndex + 1)) break;
        for (let end = Math.max(ci, wordIndex + 1); end < words.length && end - wordIndex < maxWords; end++) {
            if (end > ci && !joinsPrevious(end)) break;
            const parts = words.slice(wordIndex, end + 1).map((w) => normalizeTerm(w.text));
            const phrase = {
                span: { start: words[wordIndex].start, end: words[end].end },
                words: parts.length,
                wordIndex,
            };
            if (clickedPhrase && clickedPhrase.start === phrase.span.start && clickedPhrase.end === phrase.span.end) {
                phrases.push({ ...phrase, form: clickedPhrase.text, exact: 0 });
            } else if (lineStart(wordIndex)) {
                phrases.push({ ...phrase, form: [parts[0].toLowerCase(), ...parts.slice(1)].join(' '), exact: 0 });
            } else if (parts.length === 2 && parts[0] === 'Te' && parts[1] === 'weten' && afterSentenceEnd(wordIndex)) {
                secondReadPhrases.push({ ...phrase, form: 'te weten', exact: 0 });
            }
            phrases.push({ ...phrase, form: parts.join(' '), exact: 1 });
        }
    }

    const dutchPlan = language === 'nl' ? planDutchSeparable(cue, words, ci, maxWords) : undefined;
    const sentence = dutchPlan && context && separableSentence(cue, context);
    let separablePlan = dutchPlan;
    if (sentence) {
        const joinedWords = splitWords(sentence.text);
        const joinedIndex = joinedWords.findIndex((w) => w.start === sentence.offset + clicked.start);
        separablePlan = planDutchSeparable(sentence.text, joinedWords, joinedIndex, maxWords);
    }

    const extraCall2Keys =
        language === 'nl' && dutchPlan !== undefined
            ? (rowsByForm: ReadonlyMap<string, readonly TermRow[]>) => [
                  ...secondReadPhrases.map((p) => p.form),
                  ...planDutchNeighborKeys({
                      phrases,
                      wordForms: wordForms.map((f) => f.form),
                      words,
                      ci,
                      dutchPlan,
                      cue,
                      rowsByForm,
                  }),
              ]
            : undefined;
    const rowsOf = await readWithTargets(
        source,
        order,
        [...wordForms.map((f) => f.form), ...phrases.map((f) => f.form), ...(separablePlan?.lookupKeys ?? [])],
        language,
        extraCall2Keys
    );
    const resolve = (form: Form) => resolveCardCandidate(form, rowsOf, order, language);

    if (secondReadPhrases.length) phrases.push(...secondReadPhrases);
    if (!lineStart(ci) && afterSentenceEnd(ci)) wordForms.reverse();
    const resolved = phrases.flatMap((phrase) => {
        const rows = rowsOf(phrase.form);
        if (rows.length === 0) return [];
        const { candidate, meta } = resolve(phrase);
        if (candidate.senses.length === 0) return [];
        const own = hasOwnNonStubDefinitions(rows);
        const multiWordRedirect = !own && candidate.lemmas.some((lemma) => lemma.includes(' '));
        return [
            {
                ...phrase,
                candidate,
                meta,
                own,
                multiWordRedirect,
                dictionary: order.get(candidate.senses[0].dictionary)!,
            },
        ];
    });
    // Both case forms of a span rank by the span's best dictionary, so the lowercased line-start form stays first.
    const tierOf = (p: (typeof resolved)[number]) => (p.own ? 0 : p.multiWordRedirect ? 1 : 2);
    const spanOf = (p: (typeof resolved)[number]) => `${tierOf(p)} ${p.span.start} ${p.span.end}`;
    const best = new Map<string, number>();
    for (const p of resolved) best.set(spanOf(p), Math.min(best.get(spanOf(p)) ?? Infinity, p.dictionary));
    resolved.sort(
        (a, b) =>
            b.words - a.words ||
            best.get(spanOf(a))! - best.get(spanOf(b))! ||
            a.wordIndex - b.wordIndex ||
            a.exact - b.exact
    );

    const dutchResolution = separablePlan
        ? resolveDutchSeparable(separablePlan, rowsOf, { definitions, isInflectionStub })
        : undefined;
    const accepted = dutchResolution?.accepted;
    const separable =
        accepted &&
        resolve({
            form: accepted.form,
            span: sentence ? cueSpan(accepted.span, sentence.offset, cue.length, clicked) : accepted.span,
        });
    const acceptedSeparable = separable && separable.candidate.senses.length > 0 ? separable : undefined;
    const rejectedAdjacent = dutchResolution?.rejectedAdjacentForms;
    const blockedCueEdges = sentence && dutchPlan?.blockedAdjacentForms;

    const seen = new Set<string>(acceptedSeparable ? [acceptedSeparable.candidate.form] : []);
    const ranked: typeof resolved = [];
    const demoted: ResolvedCandidate[] = [];
    for (const phrase of resolved) {
        if (seen.has(phrase.form)) continue;
        seen.add(phrase.form);
        if (
            language === 'nl' &&
            dutchPlan !== undefined &&
            phrase.words === 2 &&
            shouldDemoteDutchMwe({
                phraseForm: phrase.form,
                phraseStartWordIdx: phrase.wordIndex,
                phraseEndWordIdx: phrase.wordIndex + phrase.words - 1,
                words,
                dutchPlan,
                cue,
                rowsOf,
            })
        ) {
            demoted.push(phrase);
        } else {
            ranked.push(phrase);
        }
    }
    const cueOffset = sentence?.offset ?? 0;
    const isContainedInCluster = (p: (typeof ranked)[number]) =>
        accepted !== undefined &&
        accepted.kind !== 'finite' &&
        acceptedSeparable !== undefined &&
        p.span.start + cueOffset >= accepted.span.start &&
        p.span.end + cueOffset <= accepted.span.end &&
        p.span.end - p.span.start < accepted.span.end - accepted.span.start;
    const entries: ResolvedCandidate[] = [
        ...ranked.filter((p) => p.own && !isContainedInCluster(p)),
        ...ranked.filter((p) => p.multiWordRedirect && !isContainedInCluster(p)),
        ...(acceptedSeparable ? [acceptedSeparable] : []),
        ...ranked.filter((p) => (p.own || p.multiWordRedirect) && isContainedInCluster(p)),
        ...wordForms.map(resolve).filter((c) => c.candidate.senses.length > 0),
        ...demoted,
        ...ranked.filter(
            (p) =>
                !p.own &&
                !p.multiWordRedirect &&
                !rejectedAdjacent?.has(p.form.toLowerCase()) &&
                !blockedCueEdges?.includes(p.form.toLowerCase())
        ),
    ];
    if (entries.length === 0) return { kind: 'miss', word: clicked.text };

    if (clickedPhrase) {
        const index = entries.findIndex(
            ({ candidate }) =>
                candidate.form === clickedPhrase.text &&
                candidate.span.start === clickedPhrase.start &&
                candidate.span.end === clickedPhrase.end
        );
        if (index > 0) entries.unshift(...entries.splice(index, 1));
    }
    const candidates = entries.map((entry) =>
        entry === acceptedSeparable ? ({ ...entry.candidate, splitVerb: true } satisfies Candidate) : entry.candidate
    );
    const { candidate: top, meta: topMeta } = entries[0];
    const contextPrior =
        language === 'nl' && dutchPlan !== undefined && top.senses.length > 1
            ? buildDutchContextPrior({ top, topMeta, words, ci, dutchPlan, cue, rowsOf })
            : undefined;
    const bestMatches = [
        selectBestMatch({
            top,
            topMeta,
            cue,
            words,
            ci,
            language,
            contextPrior,
            splitWords,
            dialogue: context,
        }),
    ];
    return { kind: 'found', candidates, bestMatches };
}

function cueSpan(span: Span, offset: number, cueLength: number, clicked: Word): Span {
    if (span.start < offset || span.end > offset + cueLength) return { start: clicked.start, end: clicked.end };
    return { start: span.start - offset, end: span.end - offset };
}

function resolveCardCandidate(
    { form, span }: Form,
    rowsOf: RowsOf,
    order: ReadonlyMap<string, number>,
    language: string
): ResolvedCandidate {
    const { lemmas, senses, meta } = resolveForm(form, rowsOf, order, language);
    const meanings: SenseGroup[] = [];
    const meaningMeta: SenseMeta[] = [];
    for (let i = 0; i < senses.length; i++) {
        const sense = senses[i];
        const senseMeta = meta[i];
        const { pos, rowFlags } = senseMeta;
        const dutchArticle =
            language === 'nl' && pos.size === 1 && pos.has('noun') && rowFlags.gender
                ? dutchArticles[rowFlags.gender]
                : undefined;
        for (const g of sense.glosses.flatMap(splitGloss)) {
            meanings.push({ ...sense, dutchArticle, glosses: [g] });
            meaningMeta.push(senseMeta);
        }
    }
    return { candidate: { form, span, lemmas, senses: meanings }, meta: meaningMeta };
}

async function readWithTargets(
    source: TermSource,
    order: ReadonlyMap<string, number>,
    forms: readonly string[],
    language?: string,
    extraCall2Keys?: (rowsByForm: ReadonlyMap<string, readonly TermRow[]>) => readonly string[]
) {
    const rowsByForm = new Map<string, TermRow[]>();
    const read = async (terms: string[]) => {
        for (const [term, rows] of await source.get(terms)) {
            rowsByForm.set(
                term,
                rows.filter((row) => order.has(row.dictionary))
            );
        }
    };
    const queried = new Set(forms);
    await read([...queried]);
    const unread = pruneRedirectTargets(rowsByForm, queried, language);
    if (extraCall2Keys) {
        const extra = extraCall2Keys(rowsByForm);
        if (extra.length > 0) {
            const seen = new Set(unread);
            for (const key of extra) {
                if (!queried.has(key) && !seen.has(key)) {
                    seen.add(key);
                    unread.push(key);
                }
            }
        }
    }
    if (unread.length > 0) await read(unread);
    const rowsOf: RowsOf = (term) => rowsByForm.get(term) ?? [];
    return rowsOf;
}

export interface SplitVerb {
    readonly spans: readonly [Span, Span];
    readonly lemmas: readonly string[];
}

/** Split verbs within each cue, in cue order. */
export type LineSplitVerbs = readonly SplitVerb[];

export async function analyzeSplitVerbs(
    source: TermSource,
    lines: readonly string[],
    dictionaries: readonly string[],
    language: string
): Promise<LineSplitVerbs[]> {
    if (language !== 'nl') return lines.map(() => []);
    const maxWords = Math.min(source.maxTermWords ?? MAX_PHRASE_WORDS, MAX_PHRASE_WORDS);
    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const keys = new Set<string>();
    const cues = lines.map((line) => {
        const words = splitWords(line);
        const plans = words.flatMap((word, index) => {
            if (!isDutchParticleCandidate(word.text)) return [];
            const plan = planDutchSeparable(line, words, index, maxWords);
            if (!plan.candidates.some((candidate) => candidate.particleIdx === index)) return [];
            for (const key of plan.lookupKeys) keys.add(key);
            return [{ index, plan }];
        });
        return { words, plans };
    });
    if (!keys.size) return lines.map(() => []);
    const rowsOf = await readWithTargets(source, order, [...keys], language);
    return cues.map(({ words, plans }) => {
        const claimed = new Map<number, number>();
        const pairs = plans.flatMap(({ index, plan }) => {
            const { accepted } = resolveDutchSeparable(plan, rowsOf, { definitions, isInflectionStub });
            if (!accepted || accepted.particleIdx !== index) return [];
            const { lemmas } = resolveForm(accepted.form, rowsOf, order, language);
            if (!lemmas.length) return [];
            const { verbIdx, particleIdx } = accepted;
            claimed.set(verbIdx, (claimed.get(verbIdx) ?? 0) + 1);
            claimed.set(particleIdx, (claimed.get(particleIdx) ?? 0) + 1);
            return [{ verbIdx, particleIdx, lemmas }];
        });
        return pairs
            .filter(({ verbIdx, particleIdx }) => claimed.get(verbIdx) === 1 && claimed.get(particleIdx) === 1)
            .map(({ verbIdx, particleIdx, lemmas }): SplitVerb => {
                const verb = words[verbIdx];
                const particle = words[particleIdx];
                return {
                    spans: [
                        { start: verb.start, end: verb.end },
                        { start: particle.start, end: particle.end },
                    ],
                    lemmas,
                };
            });
    });
}

/** One subtitle word as annotations, i+1 and the Anki cache read it. */
export interface WordAnalysis {
    /** The capitalized Dutch form has only proper-name senses in the selected dictionaries. */
    readonly properName?: true;
    /** A multi-word form with its own dictionary definition, suitable for a whole-phrase annotation. */
    readonly phraseHeadword?: true;
    /** As the word card's Known uses them; empty when no selected dictionary defines the word or a target. */
    readonly lemmas: readonly string[];
    /** The first meaning in dictionary order, as plain text. */
    readonly gloss?: string;
    /** The lowest frequency rank of the word or its lemmas; absent when no dictionary ranks them. */
    readonly frequency?: number;
}

/**
 * Words analyzed one at a time, without the cue around them, so phrases are not offered. The lowercase form comes
 * first, as at the start of a line: subtitles capitalize far more sentence starts than names.
 */
export async function analyzeWords(
    source: TermSource,
    words: readonly string[],
    dictionaries: readonly string[],
    language?: string
): Promise<WordAnalysis[]> {
    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const formsOf = (word: string) => {
        const form = normalizeTerm(word);
        return [...new Set([form.toLowerCase(), form])];
    };
    const rowsOf = await readWithTargets(source, order, [...new Set(words.flatMap(formsOf))], language);
    return words.map((word) => {
        for (const form of formsOf(word)) {
            const { lemmas, senses, meta } = resolveForm(form, rowsOf, order, language);
            if (senses.length === 0) continue;
            const gloss = senses.flatMap((sense) => sense.glosses.map(glossText)).find((text) => text.length > 0);
            const phraseHeadword = form.includes(' ') && senses.some((sense, i) => !sense.via && !meta[i].isStub);
            const properName =
                language === 'nl' && /^\p{Lu}/u.test(form) && meta.every((m) => m.pos.size === 1 && m.pos.has('propn'));
            return {
                lemmas,
                gloss,
                ...(phraseHeadword && { phraseHeadword: true }),
                ...(properName && { properName: true }),
            };
        }
        return { lemmas: [] };
    });
}
