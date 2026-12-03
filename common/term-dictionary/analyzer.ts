import type { AsbplayerSettings, DictionaryTrack } from '@project/common/settings';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { splitWords } from '@project/common/term-dictionary/lookup';
import type { WordAnalysis } from '@project/common/term-dictionary/lookup';
import { HAS_LETTER_REGEX } from '@project/common/util';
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
>;

// Keeps each request well inside the web app relay's 10 s timeout.
const ANALYZE_BATCH_SIZE = 2000;

/**
 * Words analyzed by the imported dictionaries; never sends text to Yomitan. Words split with the word card's splitter,
 * and the text between them is its own token, so offsets match the subtitle text. Pitch accent and readings are not
 * supplied.
 */
export class BuiltInAnalyzer implements WordAnalyzer {
    private readonly analyses = new Map<string, WordAnalysis>();

    constructor(
        private readonly client: TermDictionaryClient | undefined,
        private readonly language: string,
        /** As Yomitan's: a word no dictionary defines is its own lemma, so it can still be collected. */
        private readonly lemmaTokenFallback = false,
        /** The profile's dictionary switches, when not the active profile's. */
        private readonly termDictionaries?: AsbplayerSettings['termDictionaries']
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

    async tokenize(text: string): Promise<TokenizedText> {
        return this.tokenizeBulk([text]);
    }

    async tokenizeBulk(texts: string[]): Promise<TokenizedText> {
        const tokens = texts.flatMap(segment);
        await this.prefetch(tokens.map(([part]) => part.text));
        return tokens;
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
    }

    private async analysis(token: string): Promise<WordAnalysis> {
        if (!HAS_LETTER_REGEX.test(token)) return { lemmas: [] };
        await this.prefetch([token]);
        return this.analyses.get(token)!;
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
}

/** Words and the text between them, in order, one part per token. */
function segment(text: string): TokenPart[][] {
    const tokens: TokenPart[][] = [];
    let offset = 0;
    for (const word of splitWords(text)) {
        if (word.start > offset) tokens.push([{ text: text.slice(offset, word.start), reading: '' }]);
        tokens.push([{ text: word.text, reading: '' }]);
        offset = word.end;
    }
    if (offset < text.length) tokens.push([{ text: text.slice(offset), reading: '' }]);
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
    }
): WordAnalyzer =>
    dt.dictionaryProvider === 'builtIn'
        ? new BuiltInAnalyzer(
              termDictionaries,
              dt.dictionaryLanguage,
              options?.lemmaTokenFallback,
              options?.termDictionarySettings
          )
        : yomitan();
