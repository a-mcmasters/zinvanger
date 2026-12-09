import type { AsbplayerSettings, DictionaryTrack } from '@project/common/settings';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { MAX_ANALYZE_LINES, MAX_ANALYZE_LINE_LENGTH } from '@project/common/term-dictionary/client';
import { splitWords } from '@project/common/term-dictionary/lookup';
import type { LineSplitVerbs, Word, WordAnalysis } from '@project/common/term-dictionary/lookup';
import { dutchStudyPhrases, normalizeDutchStudyTerm } from '@project/common/term-dictionary/dutch-study-phrases';
import { HAS_LETTER_REGEX } from '@project/common/util';
import { asbError } from '@project/common/util/log';
import type { TokenizedText, TokenPart, Yomitan } from '@project/common/yomitan';

/** What annotations, i+1 and the Anki cache ask of a track's word source. */
export type WordAnalyzer = Pick<
    Yomitan,
    | 'version'
    | 'getSupportsBulkFrequency'
    | 'getSupportsBulkGloss'
    | 'getSupportsBulkPitchAccent'
    | 'getSupportsTermEntriesBulk'
    | 'tokenize'
    | 'tokenizeBulk'
    | 'verifyTokenizeResult'
    | 'lemmatize'
    | 'frequency'
    | 'gloss'
    | 'pitchAccent'
    | 'termEntriesBulk'
    | 'inferFrequencyModesFromTokenOccurrences'
    | 'resetCache'
> & {
    isProperName?(token: string): boolean;
    /** Tokenizes texts and prefetches entries for already-segmented tokens in the same batch. */
    tokenizeBulkWithPrefetch?(texts: string[], extraTokens: readonly string[]): Promise<TokenizedText>;
};

// Keeps each request well inside the web app relay's 10 s timeout.
const ANALYZE_BATCH_SIZE = 2000;

/**
 * Words analyzed by the imported dictionaries; never sends text to Yomitan. Words split with the word card's splitter,
 * and the text between them is its own token, so offsets match the subtitle text. Pitch accent and readings are not
 * supplied.
 */
export class BuiltInAnalyzer implements WordAnalyzer {
    private readonly analyses = new Map<string, WordAnalysis>();
    private readonly splitVerbs = new Map<string, LineSplitVerbs>();
    /** Lines whose split-verb request failed: plain words until the next bulk tokenize retries them. */
    private readonly failedSplitVerbLines = new Set<string>();

    constructor(
        private readonly client: TermDictionaryClient | undefined,
        private readonly language: string,
        /** As Yomitan's: a word no dictionary defines is its own lemma, so it can still be collected. */
        private readonly lemmaTokenFallback = false,
        /** The profile's dictionary switches, when not the active profile's. */
        private readonly termDictionaries?: AsbplayerSettings['termDictionaries'],
        private readonly studyPhrases = false
    ) {}

    /** Rejects when the track has no usable dictionaries. */
    async version() {
        await this.analyze([]);
        return 'built-in';
    }

    getSupportsBulkFrequency = () => true;
    getSupportsBulkGloss = () => true;
    getSupportsBulkPitchAccent = () => true;
    getSupportsTermEntriesBulk = () => false;

    // A build tokenizes in bulk, then cue by cue: only the bulk pass retries failed lines, so both passes agree.
    async tokenize(text: string): Promise<TokenizedText> {
        return this.tokenizeTexts([text], undefined, false);
    }

    tokenizeBulk(texts: string[]): Promise<TokenizedText> {
        return this.tokenizeBulkWithPrefetch(texts);
    }

    tokenizeBulkWithPrefetch(texts: string[], extraTokens?: readonly string[]): Promise<TokenizedText> {
        return this.tokenizeTexts(texts, extraTokens, true);
    }

    private async tokenizeTexts(
        texts: string[],
        extraTokens: readonly string[] | undefined,
        retryFailedSplitVerbs: boolean
    ): Promise<TokenizedText> {
        const cues = texts.map((text) => ({
            text,
            words: splitWords(text),
            phrases: this.studyPhrases && this.language === 'nl' ? dutchStudyPhrases(text) : [],
        }));
        const terms = cues.flatMap(({ words, phrases }) => [...words, ...phrases].map((word) => word.text));
        if (extraTokens) {
            for (const token of extraTokens) terms.push(this.analysisKey(token));
        }
        await this.prefetch(terms);
        await this.prefetchSplitVerbs(texts, retryFailedSplitVerbs);
        return cues.flatMap(({ text, words, phrases }) =>
            segment(
                text,
                words,
                phrases.filter((phrase) => this.analyses.get(phrase.text)?.phraseHeadword),
                this.splitVerbs.get(text)
            )
        );
    }

    verifyTokenizeResult(originalText: string, tokenizeRes: TokenizedText): void {
        const text = tokenizeRes.map((t) => t.map((p) => p.text).join('')).join('');
        if (text !== originalText) throw new Error(`Tokenize result does not match the original text: ${originalText}`);
    }

    async lemmatize(token: string): Promise<readonly string[]> {
        const { lemmas } = await this.analysis(token);
        return lemmas.length === 0 && this.lemmaTokenFallback && HAS_LETTER_REGEX.test(token) ? [token] : lemmas;
    }

    async frequency(token: string) {
        return (await this.analysis(token)).frequency ?? null;
    }

    /** Annotation building has already lemmatized the token. */
    isProperName(token: string): boolean {
        return this.analyses.get(token)?.properName === true;
    }

    async gloss(token: string) {
        return (await this.analysis(token)).gloss ?? null;
    }

    // A capability gap: imported dictionaries carry no pitch accent.
    async pitchAccent() {
        return null;
    }

    async termEntriesBulk() {}

    inferFrequencyModesFromTokenOccurrences() {}

    resetCache() {
        this.analyses.clear();
        this.splitVerbs.clear();
        this.failedSplitVerbLines.clear();
    }

    private async analysis(token: string): Promise<WordAnalysis> {
        if (!HAS_LETTER_REGEX.test(token)) return { lemmas: [] };
        token = this.analysisKey(token);
        await this.prefetch([token]);
        return this.analyses.get(token)!;
    }

    private analysisKey(token: string): string {
        if (this.studyPhrases && this.language === 'nl' && /\s/u.test(token)) {
            return normalizeDutchStudyTerm(token);
        }
        return token;
    }

    private async prefetch(tokens: readonly string[]) {
        const missing = [...new Set(tokens)].filter((t) => HAS_LETTER_REGEX.test(t) && !this.analyses.has(t));
        for (let i = 0; i < missing.length; i += ANALYZE_BATCH_SIZE) {
            const words = missing.slice(i, i + ANALYZE_BATCH_SIZE);
            const analyses = await this.analyze(words);
            words.forEach((word, j) => this.analyses.set(word, analyses[j] ?? { lemmas: [] }));
        }
    }

    private analyze(words: readonly string[]) {
        if (!this.client) return Promise.reject(new Error('builtInUnavailable'));
        return this.client.analyze({ words, language: this.language, termDictionaries: this.termDictionaries });
    }

    private async prefetchSplitVerbs(texts: string[], retryFailed: boolean) {
        const client = this.client;
        if (this.language !== 'nl' || !client?.analyzeLines) return;
        const missing = [...new Set(texts)].filter(
            (text) =>
                text.length <= MAX_ANALYZE_LINE_LENGTH &&
                !this.splitVerbs.has(text) &&
                (retryFailed || !this.failedSplitVerbLines.has(text))
        );
        for (let i = 0; i < missing.length; i += MAX_ANALYZE_LINES) {
            const lines = missing.slice(i, i + MAX_ANALYZE_LINES);
            try {
                const results = await client.analyzeLines({
                    lines,
                    language: this.language,
                    termDictionaries: this.termDictionaries,
                });
                lines.forEach((line, j) => {
                    this.splitVerbs.set(line, results[j] ?? []);
                    this.failedSplitVerbLines.delete(line);
                });
            } catch (error) {
                asbError('annotations/tokenization', 'Split verb analysis failed:', error);
                for (const line of lines) this.failedSplitVerbLines.add(line);
            }
        }
    }
}

/** Words and the text between them, in order, one part per token. */
function segment(
    text: string,
    words: readonly Word[],
    phrases: readonly Word[],
    splitVerbs?: LineSplitVerbs
): TokenPart[][] {
    const tokens: TokenPart[][] = [];
    const partsByStart = splitVerbs?.length ? new Map<number, TokenPart>() : undefined;
    let offset = 0;
    let nextPhrase = 0;
    for (const word of words) {
        if (word.start < offset) continue;
        if (word.start > offset) tokens.push([{ text: text.slice(offset, word.start), reading: '' }]);
        const phrase = phrases[nextPhrase];
        if (phrase?.start === word.start) {
            offset = phrase.end;
            nextPhrase++;
        } else {
            offset = word.end;
        }
        const part = { text: text.slice(word.start, offset), reading: '' };
        tokens.push([part]);
        partsByStart?.set(word.start, part);
    }
    if (offset < text.length) tokens.push([{ text: text.slice(offset), reading: '' }]);
    for (const {
        spans: [verb, particle],
        lemmas,
    } of splitVerbs ?? []) {
        const verbPart = partsByStart?.get(verb.start);
        const particlePart = partsByStart?.get(particle.start);
        if (
            verbPart?.text.length === verb.end - verb.start &&
            particlePart?.text.length === particle.end - particle.start
        ) {
            verbPart.lemmas = lemmas;
            particlePart.lemmas = lemmas;
        }
    }
    return tokens;
}

/** The track's word source: the imported dictionaries for a built-in track, Yomitan otherwise. */
export const wordAnalyzerFor = (
    dt: DictionaryTrack,
    termDictionaries: TermDictionaryClient | undefined,
    yomitan: () => Yomitan,
    options?: {
        lemmaTokenFallback?: boolean;
        termDictionarySettings?: AsbplayerSettings['termDictionaries'];
        studyPhrases?: boolean;
    }
): WordAnalyzer =>
    dt.dictionaryProvider === 'builtIn'
        ? new BuiltInAnalyzer(
              termDictionaries,
              dt.dictionaryLanguage,
              options?.lemmaTokenFallback,
              options?.termDictionarySettings,
              options?.studyPhrases
          )
        : yomitan();
