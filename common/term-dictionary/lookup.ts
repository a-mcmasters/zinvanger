import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { TermEntry, TermGloss, TermRedirect } from '@project/common/term-dictionary/format';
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
          /** One match per dictionary, in the learner's dictionary order. */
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

export async function lookup(source: TermSource, { cue, span, dictionaries }: LookupRequest): Promise<LookupResult> {
    const words = splitWords(cue);
    const ci = words.findIndex((w) => span.start >= w.start && span.start < w.end);
    if (ci < 0) return { kind: 'miss', word: cue.slice(span.start, span.end) };
    const clicked = words[ci];
    const lineStart = (i: number) => i === 0 || cue.slice(words[i - 1].end, words[i].start).includes('\n');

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

    // A separable verb split by other words, such as `zoek … op` for opzoeken: the clicked word with the last word of
    // its clause, as dictionaries list the split forms (`zoek op`). Only the clause end, so `ga op vakantie` stays `ga`.
    let last = ci;
    while (last + 1 < words.length && joinsPrevious(last + 1)) last++;
    const particle = normalizeTerm(words[last].text);
    // Adjacent, the pair is highlighted whole, as a phrase is.
    const splitSpan = { start: clicked.start, end: last === ci + 1 ? words[last].end : clicked.end };
    const splitForms: Form[] =
        last === ci || maxWords < 2
            ? []
            : wordForms.map(({ form }) => ({ form: `${form} ${particle}`, span: splitSpan }));

    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const rowsOf = await readWithTargets(
        source,
        order,
        [...wordForms, ...phrases, ...splitForms].map((f) => f.form)
    );
    const resolve = ({ form, span }: Form): Candidate => ({ form, span, ...resolveForm(form, rowsOf, order) });

    const resolved = phrases.flatMap((phrase) => {
        const candidate = resolve(phrase);
        if (candidate.senses.length === 0) return [];
        const own = hasDefinitions(rowsOf(phrase.form));
        return [{ ...phrase, candidate, own, dictionary: order.get(candidate.senses[0].dictionary)! }];
    });
    // Both case forms of a span rank by the span's best dictionary, so the lowercased line-start form stays first.
    const spanOf = (p: (typeof resolved)[number]) => `${p.own} ${p.span.start} ${p.span.end}`;
    const best = new Map<string, number>();
    for (const p of resolved) best.set(spanOf(p), Math.min(best.get(spanOf(p)) ?? Infinity, p.dictionary));
    resolved.sort(
        (a, b) =>
            b.words - a.words || best.get(spanOf(a))! - best.get(spanOf(b))! || a.start - b.start || a.exact - b.exact
    );
    // Only a form that just points to its verb: a pair with meanings of its own, like `'s avonds`, ranks as a phrase.
    const split = splitForms
        .filter(({ form }) => !hasDefinitions(rowsOf(form)))
        .map(resolve)
        .find((c) => c.senses.length > 0);
    const seen = new Set<string>(split ? [split.form] : []);
    const ranked = resolved.filter((p) => !seen.has(p.form) && seen.add(p.form));
    const candidates = [
        ...(split ? [split] : []),
        ...ranked.filter((p) => p.own).map((p) => p.candidate),
        ...wordForms.map(resolve).filter((c) => c.senses.length > 0),
        ...ranked.filter((p) => !p.own).map((p) => p.candidate),
    ];
    if (candidates.length === 0) return { kind: 'miss', word: clicked.text };

    // Compare phrases within one dictionary by length and position, independent of other dictionaries' matches.
    const phraseOrder = new Map(
        ranked
            .slice()
            .sort((a, b) => b.words - a.words || a.start - b.start || a.exact - b.exact)
            .map(({ form }, index) => [form, index])
    );
    const bestByDictionary = new Map<string, { tier: number; position: number; selection: SenseSelection }>();
    candidates.forEach(({ form, senses }, candidate) => {
        const position = phraseOrder.get(form) ?? Infinity;
        senses.forEach(({ dictionary, via }, sense) => {
            // A phrase can have a direct entry in one dictionary and only a redirect in another.
            const tier = form === split?.form ? -1 : position === Infinity ? 1 : via === undefined ? 0 : 2;
            const previous = bestByDictionary.get(dictionary);
            if (!previous || tier < previous.tier || (tier === previous.tier && position < previous.position)) {
                bestByDictionary.set(dictionary, { tier, position, selection: { candidate, sense } });
            }
        });
    });
    const bestMatches = dictionaries.flatMap((dictionary) => {
        const entry = bestByDictionary.get(dictionary);
        return entry ? [entry.selection] : [];
    });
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
    const ownLemma = senses.length > 0;
    // One step only: a target that itself only redirects, or does not exist, is dropped.
    const defined = redirects.filter((t) => hasDefinitions(rowsOf(t)));
    for (const target of defined) {
        for (const row of rowsOf(target)) {
            const glosses = definitions(row);
            if (glosses.length > 0) senses.push({ ...senseGroup(row, glosses), via: form });
        }
    }
    senses.sort(
        (a, b) =>
            Number(a.via !== undefined) - Number(b.via !== undefined) ||
            order.get(a.dictionary)! - order.get(b.dictionary)!
    );
    return { lemmas: ownLemma ? [form] : defined, senses };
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
