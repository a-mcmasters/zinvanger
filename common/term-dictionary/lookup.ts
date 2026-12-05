import {
    FOLLOWING_PREPOSITIONS,
    planDutchSeparable,
    resolveDutchSeparable,
} from '@project/common/term-dictionary/dutch-separable';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { TermEntry, TermGloss, TermRedirect } from '@project/common/term-dictionary/format';
import { contextText, splitGloss } from '@project/common/term-dictionary/gloss-content';
import { glossText } from '@project/common/term-dictionary/render';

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
    /** The clicked word. Only `start` picks it; the cue supplies the phrases around it. */
    readonly span: Span;
    /** Titles in display order, already filtered to the track's language. */
    readonly dictionaries: readonly string[];
    readonly language: string;
}

export type DefinitionGloss = Exclude<TermGloss, TermRedirect>;

export interface SenseGroup {
    readonly headword: string;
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

function containsText(content: unknown): boolean {
    if (typeof content === 'string') return content.trim().length > 0;
    if (Array.isArray(content)) return content.some(containsText);
    return typeof content === 'object' && content !== null && 'content' in content && containsText(content.content);
}

const definitions = (row: TermRow) =>
    row.glosses.filter((g): g is DefinitionGloss => {
        if (typeof g === 'string') return containsText(g);
        if (isRedirect(g) || g.type === 'image') return false;
        return containsText(g.type === 'text' ? g.text : g.content);
    });
const hasDefinitions = (rows: readonly TermRow[]) => rows.some((row) => definitions(row).length > 0);
const hasOwnNonStubDefinitions = (rows: readonly TermRow[]) =>
    rows.some((row) => definitions(row).some((g) => !isInflectionStub(g)));

interface Form {
    readonly form: string;
    readonly span: Span;
}

interface Phrase extends Form {
    readonly words: number;
    /** Index of the first word. */
    readonly start: number;
    /** 0 for the lowercased line-start form, 1 for the form as written. */
    readonly exact: number;
}

// shortcut: phrases over 16 words are never offered (wty-nl-nl's longest headword has 14); raise it for a dictionary with longer ones.
const MAX_PHRASE_WORDS = 16;

// Verb forms that also spell a noun (`was` wax, `kan` jug, `staat` state) or reach the possessive zijn (`is`).
const VERB_FORMS = new Set([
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
]);
const isVerbSense = (sense: SenseGroup) => sense.definitionTags.split(' ').some((tag) => /^v[ti]?$/i.test(tag));

export async function lookup(
    source: TermSource,
    { cue, span, dictionaries, language }: LookupRequest
): Promise<LookupResult> {
    const words = splitWords(cue);
    const ci = words.findIndex((w) => span.start >= w.start && span.start < w.end);
    if (ci < 0) return { kind: 'miss', word: cue.slice(span.start, span.end) };
    const clicked = words[ci];
    const lineStart = (i: number) => i === 0 || cue.slice(words[i - 1].end, words[i].start).includes('\n');
    const normalizedLower = (i: number) => normalizeTerm(words[i].text).toLowerCase();

    const word = normalizeTerm(clicked.text);
    const lower = word.toLowerCase();
    const wordForms: Form[] = [...new Set(lineStart(ci) ? [lower, word] : [word, lower])].map((form) => ({
        form,
        span: { start: clicked.start, end: clicked.end },
    }));
    // Contiguous runs covering the click. Punctuation between words breaks a run.
    const phrases: Phrase[] = [];
    const maxWords = Math.min(source.maxTermWords ?? MAX_PHRASE_WORDS, MAX_PHRASE_WORDS);
    const joinsPrevious = (i: number) => cue.slice(words[i - 1].end, words[i].start).trim() === '';
    for (let start = ci; start >= 0 && ci - start < maxWords; start--) {
        if (start < ci && !joinsPrevious(start + 1)) break;
        for (let end = Math.max(ci, start + 1); end < words.length && end - start < maxWords; end++) {
            if (end > ci && !joinsPrevious(end)) break;
            const parts = words.slice(start, end + 1).map((w) => normalizeTerm(w.text));
            const phrase = { span: { start: words[start].start, end: words[end].end }, words: parts.length, start };
            if (lineStart(start)) {
                phrases.push({ ...phrase, form: [parts[0].toLowerCase(), ...parts.slice(1)].join(' '), exact: 0 });
            }
            phrases.push({ ...phrase, form: parts.join(' '), exact: 1 });
        }
    }

    const dutchPlan = language === 'nl' ? planDutchSeparable(cue, words, ci, maxWords) : undefined;

    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const rowsOf = await readWithTargets(source, order, [
        ...wordForms.map((f) => f.form),
        ...phrases.map((f) => f.form),
        ...(dutchPlan?.lookupKeys ?? []),
    ]);
    // The word card offers each meaning on its own; bulk analysis keeps a row's glosses whole.
    const resolve = ({ form, span }: Form): Candidate => {
        const { lemmas, senses } = resolveForm(form, rowsOf, order);
        const meanings = senses.flatMap((sense) =>
            sense.glosses.flatMap(splitGloss).map((g) => ({ ...sense, glosses: [g] }))
        );
        return { form, span, lemmas, senses: meanings };
    };

    const resolved = phrases.flatMap((phrase) => {
        const candidate = resolve(phrase);
        if (candidate.senses.length === 0) return [];
        const own = hasOwnNonStubDefinitions(rowsOf(phrase.form));
        const multiWordRedirect = !own && candidate.lemmas.some((lemma) => lemma.includes(' '));
        return [
            { ...phrase, candidate, own, multiWordRedirect, dictionary: order.get(candidate.senses[0].dictionary)! },
        ];
    });
    // Both case forms of a span rank by the span's best dictionary, so the lowercased line-start form stays first.
    const tierOf = (p: (typeof resolved)[number]) => (p.own ? 0 : p.multiWordRedirect ? 1 : 2);
    const spanOf = (p: (typeof resolved)[number]) => `${tierOf(p)} ${p.span.start} ${p.span.end}`;
    const best = new Map<string, number>();
    for (const p of resolved) best.set(spanOf(p), Math.min(best.get(spanOf(p)) ?? Infinity, p.dictionary));
    resolved.sort(
        (a, b) =>
            b.words - a.words || best.get(spanOf(a))! - best.get(spanOf(b))! || a.start - b.start || a.exact - b.exact
    );

    const dutchResolution = dutchPlan
        ? resolveDutchSeparable(dutchPlan, rowsOf, order, { definitions, isInflectionStub })
        : undefined;
    const separable = dutchResolution?.accepted ? resolve(dutchResolution.accepted) : undefined;
    const acceptedSeparable = separable && separable.senses.length > 0 ? separable : undefined;
    const rejectedAdjacent = dutchResolution?.rejectedAdjacentForms ?? new Set<string>();

    const seen = new Set<string>(acceptedSeparable ? [acceptedSeparable.form] : []);
    const ranked = resolved.filter((p) => !seen.has(p.form) && seen.add(p.form));
    const isContainedInCluster = (p: (typeof ranked)[number]) =>
        dutchResolution?.accepted !== undefined &&
        dutchResolution.accepted.kind !== 'finite' &&
        acceptedSeparable !== undefined &&
        p.span.start >= acceptedSeparable.span.start &&
        p.span.end <= acceptedSeparable.span.end &&
        p.span.end - p.span.start < acceptedSeparable.span.end - acceptedSeparable.span.start;
    const candidates = [
        ...ranked.filter((p) => p.own && !isContainedInCluster(p)).map((p) => p.candidate),
        ...ranked.filter((p) => p.multiWordRedirect && !isContainedInCluster(p)).map((p) => p.candidate),
        ...(acceptedSeparable ? [acceptedSeparable] : []),
        ...ranked.filter((p) => (p.own || p.multiWordRedirect) && isContainedInCluster(p)).map((p) => p.candidate),
        ...wordForms.map(resolve).filter((c) => c.senses.length > 0),
        ...ranked
            .filter((p) => !p.own && !p.multiWordRedirect && !rejectedAdjacent.has(p.form.toLowerCase()))
            .map((p) => p.candidate),
    ];
    if (candidates.length === 0) return { kind: 'miss', word: clicked.text };

    // The top candidate is the longest defined phrase, a split verb or the word; the cue picks its meaning.
    const [top] = candidates;
    const termWords = (text: string) => splitWords(text).map((w) => normalizeTerm(w.text.toLowerCase()));
    // The span's own words too: `mee te nemen` must not vote for a sense of nemen.
    const matched = new Set([...termWords(top.form), ...termWords(cue.slice(top.span.start, top.span.end))]);
    const clauseBreak = /[.!?;\n]/;
    const before = cue.slice(0, clicked.start).split(clauseBreak).at(-1) ?? '';
    const after = cue.slice(clicked.start).split(clauseBreak, 1)[0];
    const context = new Set(termWords(before + after).filter((w) => w.length >= 4 && !matched.has(w)));
    const overlap = (text: string) => termWords(text).filter((w) => context.has(w));
    // A clicked `was` is the verb unless an article or preposition makes it a noun (`de schone was`, `van was`); `is` spells no noun.
    const isLemmaVerb = (s: SenseGroup) => s.via !== undefined && isVerbSense(s);
    const precededByPreposition =
        dutchPlan !== undefined &&
        ci - 1 >= dutchPlan.clauseStart &&
        FOLLOWING_PREPOSITIONS.has(normalizedLower(ci - 1));
    const verbOnly =
        dutchPlan !== undefined &&
        top.form.toLowerCase() === lower &&
        VERB_FORMS.has(lower) &&
        (lower === 'is' || (!dutchPlan.isPrecededByDeterminer(ci) && !precededByPreposition)) &&
        top.senses.some(isLemmaVerb);
    const eligible = (s: SenseGroup) => !verbOnly || isLemmaVerb(s);
    let sense = Math.max(0, top.senses.findIndex(eligible));
    let bestScore = 0;
    if (context.size > 0 && top.senses.length > 1) {
        top.senses.forEach((s, index) => {
            if (!eligible(s)) return;
            const { definition, examples } = contextText(s.glosses[0]);
            const terms = new Set(overlap(definition));
            const score = examples.reduce(
                (best, example) => Math.max(best, new Set([...terms, ...overlap(example)]).size),
                terms.size
            );
            if (score > bestScore) {
                sense = index;
                bestScore = score;
            }
        });
    }
    const bestMatches = [{ candidate: 0, sense }];
    return { kind: 'found', candidates, bestMatches };
}

type RowsOf = (term: string) => readonly TermRow[];

/** Reads the forms, then the targets their deinflection glosses name, keeping only the selected dictionaries. */
async function readWithTargets(source: TermSource, order: ReadonlyMap<string, number>, forms: readonly string[]) {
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
    const targets = new Set(
        [...rowsByForm.values()].flatMap((rows) =>
            rows.flatMap((row) => row.glosses.filter(isRedirect).map((g) => g[0]))
        )
    );
    const unread = [...targets].filter((t) => !queried.has(t));
    if (unread.length > 0) await read(unread);
    const rowsOf: RowsOf = (term) => rowsByForm.get(term) ?? [];
    return rowsOf;
}

const DUTCH_INFLECTION_STUB =
    /^(?:(?:eerste|tweede|derde)\s+persoon\b|(?:enkelvoud|meervoud)\s+(?:tegenwoordige|verleden)\s+tijd\b|verleden\s+tijd\s+van\b|voltooid\s+deelwoord\s+van\b|gebiedende\s+wijs\s+van\b|vormt\s+de\s+(?:gebiedende\s+wijs|voltooid|verleden)\b)/i;

const ENGLISH_INFLECTION_STUB =
    /^(?:(?:first|second|third)(?:\/(?:first|second|third))*-person\s+(?:singular|plural)\b|(?:singular|plural)\s+(?:(?:dependent|subordinate)-clause\s+)?(?:present|past|imperative|subjunctive)\b|(?:present|past)\s+(?:indicative|participle|subjunctive)\s+of\b|(?:inflection|conjugation|form)\s+of\b)/i;

function isInflectionStub(gloss: DefinitionGloss): boolean {
    const text = glossText(gloss).trim();
    return DUTCH_INFLECTION_STUB.test(text) || ENGLISH_INFLECTION_STUB.test(text);
}

/** A form's senses and lemmas: its own definitions, then those of its defined deinflection targets. */
function resolveForm(form: string, rowsOf: RowsOf, order: ReadonlyMap<string, number>) {
    const senses: SenseGroup[] = [];
    const redirects: string[] = [];
    for (const row of rowsOf(form)) {
        const glosses = definitions(row);
        if (glosses.length > 0) senses.push(senseGroup(row, glosses));
        for (const gloss of row.glosses) {
            if (isRedirect(gloss) && gloss[0] !== form && !redirects.includes(gloss[0])) redirects.push(gloss[0]);
        }
    }
    // One step only: a target that itself only redirects, or does not exist, is dropped.
    const defined = redirects.filter((t) => hasDefinitions(rowsOf(t)));
    // A form whose own rows only name the inflection (`heeft`: derde persoon … van hebben) ranks them after its target.
    const onlyStubs = defined.length > 0 && senses.every((sense) => sense.glosses.every(isInflectionStub));
    for (const target of defined) {
        for (const row of rowsOf(target)) {
            const glosses = definitions(row);
            if (glosses.length > 0) senses.push({ ...senseGroup(row, glosses), via: form });
        }
    }
    const rank = (sense: SenseGroup) => (sense.via !== undefined ? 1 : onlyStubs ? 2 : 0);
    senses.sort((a, b) => rank(a) - rank(b) || order.get(a.dictionary)! - order.get(b.dictionary)!);
    return { lemmas: senses.length > 0 && rank(senses[0]) === 0 ? [form] : defined, senses };
}

/** One subtitle word as annotations, i+1 and the Anki cache read it. */
export interface WordAnalysis {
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
    dictionaries: readonly string[]
): Promise<WordAnalysis[]> {
    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const formsOf = (word: string) => {
        const form = normalizeTerm(word);
        return [...new Set([form.toLowerCase(), form])];
    };
    const rowsOf = await readWithTargets(source, order, [...new Set(words.flatMap(formsOf))]);
    return words.map((word) => {
        for (const form of formsOf(word)) {
            const { lemmas, senses } = resolveForm(form, rowsOf, order);
            if (senses.length === 0) continue;
            const gloss = senses.flatMap((sense) => sense.glosses.map(glossText)).find((text) => text.length > 0);
            return { lemmas, gloss };
        }
        return { lemmas: [] };
    });
}

const senseGroup = (row: TermRow, glosses: readonly DefinitionGloss[]): SenseGroup => ({
    headword: row.term,
    dictionary: row.dictionary,
    definitionTags: row.definitionTags,
    termTags: row.termTags,
    glosses,
});
