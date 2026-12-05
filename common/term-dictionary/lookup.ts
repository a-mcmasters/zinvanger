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

// Dutch separable-verb particles. `om` and `goed` are left out (`om … te` is usually the purpose construction).
const SEPARABLE_PARTICLES = new Set([
    'aan',
    'achter',
    'af',
    'bekend',
    'bij',
    'binnen',
    'buiten',
    'deel',
    'dicht',
    'door',
    'heen',
    'in',
    'kennis',
    'klaar',
    'kwijt',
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
    'plaats',
    'rond',
    'samen',
    'schoon',
    'stil',
    'tegen',
    'tegemoet',
    'teleur',
    'terecht',
    'terug',
    'toe',
    'uit',
    'vast',
    'voor',
    'voorbij',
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

const FOLLOWING_PREPOSITIONS = new Set([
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

export async function lookup(source: TermSource, { cue, span, dictionaries }: LookupRequest): Promise<LookupResult> {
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

    // A separable verb split by other words, such as `zoek … op` for opzoeken: the clicked word paired with the last
    // word of its clause or a qualifying mid-clause particle, or a clicked particle looking back to its finite verb.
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
    // `de was`, or across an inflected adjective (`de schone was`). Split-verb checks skip capitalized words so German
    // nouns like `die Leute` do not suppress `stehen … auf`; Dutch `VERB_FORMS` still sees `De Nederlandse staat`.
    const isPrecededByDeterminer = (idx: number, allowCapitalizedAdj = false) =>
        isArticleBefore(idx, idx - 1) ||
        (isArticleBefore(idx, idx - 2) &&
            (allowCapitalizedAdj || !/^\p{Lu}/u.test(words[idx - 1].text)) &&
            normalizedLower(idx - 1).endsWith('e'));
    // shortcut: `er`/`daar`/`hier`/`waar` earlier in the clause usually strands a preposition (`waar ik op heb gewacht`,
    // `daar geen tijd voor`, `Daar is niets aan te doen`), so a particle after one never joins a verb; existential `er`
    // and locative `daar`/`hier` (`Vergeet niet daar uit te stappen`) intentionally fall back to the bare word (ZIN-52).
    const strandsParticle = (idx: number) => {
        for (let i = clauseStart; i < idx; i++) if (PRONOMINAL_ADVERBS.has(normalizedLower(i))) return true;
        return false;
    };
    const isSeparableParticleAt = (idx: number) => {
        const w = normalizedLower(idx);
        if (idx === last) return SEPARABLE_PARTICLES.has(w);
        return MID_CLAUSE_PARTICLES.has(w) && idx + 1 <= last && FOLLOWING_PREPOSITIONS.has(normalizedLower(idx + 1));
    };
    const splitForms: Form[] = [];
    if (maxWords >= 2 && last > ci && !isPrecededByDeterminer(ci)) {
        for (let p = last; p > ci; p--) {
            if (p < last && (!isSeparableParticleAt(p) || strandsParticle(p))) continue;
            const particle = normalizeTerm(words[p].text);
            // Adjacent, the pair is highlighted whole, as a phrase is.
            const splitSpan = { start: clicked.start, end: p === ci + 1 ? words[p].end : clicked.end };
            splitForms.push(...wordForms.map(({ form }) => ({ form: `${form} ${particle}`, span: splitSpan })));
        }
        // When `en` joins coordinated objects (`Ik haal Jan en Piet op`), fall back to the punctuation-end particle.
        if (punctLast > last && normalizedLower(last + 1) === 'en') {
            const particle = normalizeTerm(words[punctLast].text);
            const splitSpan = { start: clicked.start, end: clicked.end };
            splitForms.push(...wordForms.map(({ form }) => ({ form: `${form} ${particle}`, span: splitSpan })));
        }
    }
    const particleIsNoun =
        ci - 1 >= clauseStart &&
        DETERMINERS.has(normalizedLower(ci - 1)) &&
        (NOUN_PARTICLES.has(lower) || !PRONOUN_DETERMINERS.has(normalizedLower(ci - 1)));
    if (maxWords >= 2 && !particleIsNoun && isSeparableParticleAt(ci) && !strandsParticle(ci)) {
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
            splitForms.push({
                form: `${vw} ${lower}`,
                span: { start: v === ci - 1 ? words[v].start : clicked.start, end: clicked.end },
            });
        }
    }

    // A separable verb split by `te` (`op te laden`) or 1-2 helper verbs (`op wil laden`, `op zou moeten zoeken`).
    let joinedParticleIdx: number | undefined;
    if (ci >= 2 && joinsPrevious(ci) && joinsPrevious(ci - 1)) {
        const prev1 = normalizedLower(ci - 1);
        const prev2 = normalizedLower(ci - 2);
        if (prev1 === 'te') {
            if (SEPARABLE_PARTICLES.has(prev2)) joinedParticleIdx = ci - 2;
        } else if (HELPER_VERBS.has(prev1) && ci === last) {
            // Only the clause-final verb: in `me in moet gaan verdiepen`, `in` belongs to verdiepen, not gaan.
            if (SEPARABLE_PARTICLES.has(prev2)) {
                joinedParticleIdx = ci - 2;
            } else if (
                ci >= 3 &&
                joinsPrevious(ci - 2) &&
                HELPER_VERBS.has(prev2) &&
                SEPARABLE_PARTICLES.has(normalizedLower(ci - 3))
            ) {
                joinedParticleIdx = ci - 3;
            }
        }
    }
    const isDirectionalPostposition =
        joinedParticleIdx !== undefined &&
        joinedParticleIdx > clauseStart &&
        DIRECTION_NOUNS.has(normalizedLower(joinedParticleIdx - 1));
    const teForms: Form[] =
        joinedParticleIdx !== undefined && !strandsParticle(joinedParticleIdx) && !isDirectionalPostposition
            ? [
                  {
                      form: normalizedLower(joinedParticleIdx) + lower,
                      span: { start: words[joinedParticleIdx].start, end: clicked.end },
                  },
              ]
            : [];

    const order = new Map(dictionaries.map((title, i) => [title, i]));
    const rowsOf = await readWithTargets(
        source,
        order,
        [...wordForms, ...phrases, ...splitForms, ...teForms].map((f) => f.form)
    );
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
        ...teForms.map(resolve).filter((c) => c.senses.length > 0),
        ...ranked.filter((p) => p.own).map((p) => p.candidate),
        ...(split ? [split] : []),
        ...wordForms.map(resolve).filter((c) => c.senses.length > 0),
        ...ranked.filter((p) => !p.own).map((p) => p.candidate),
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
    const precededByPreposition = ci - 1 >= clauseStart && FOLLOWING_PREPOSITIONS.has(normalizedLower(ci - 1));
    const verbOnly =
        top.form.toLowerCase() === lower &&
        VERB_FORMS.has(lower) &&
        (lower === 'is' || (!isPrecededByDeterminer(ci, true) && !precededByPreposition)) &&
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
    /^(?:(?:first|second|third)(?:\/(?:first|second|third))*-person\s+(?:singular|plural)\b|(?:singular|plural)\s+(?:present|past|imperative|subjunctive)\b|(?:present|past)\s+(?:indicative|participle|subjunctive)\s+of\b|(?:inflection|conjugation|form)\s+of\b)/i;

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
