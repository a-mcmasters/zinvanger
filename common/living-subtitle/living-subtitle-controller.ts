import type { IndexedSubtitleModel, PostMineAction, SubtitleModel } from '@project/common';
import { subtitleKey } from '@project/common/subtitle-reader/subtitle-stream';
import { escapeHtmlText, HAS_LETTER_REGEX, removeSubtitleHtml } from '@project/common/util';
import type { Yomitan } from '@project/common/yomitan';
import type { Candidate, LookupResult, SenseGroup, SenseSelection, Span } from '@project/common/term-dictionary';
import type { AsbplayerSettings } from '@project/common/settings';
import { splitWords } from '@project/common/term-dictionary/lookup';
import { glossesHtml, nodesToHtml } from '@project/common/term-dictionary/render';

export interface LivingSubtitleTarget {
    readonly video: string;
    readonly cue: IndexedSubtitleModel;
    readonly surrounding: readonly SubtitleModel[];
}

export interface LivingSubtitleWord {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

/** The engine's splitter, so a click hits the same word the dictionary looks up (`'s`, `'n` keep their apostrophe). */
export const livingSubtitleWords = (text: string): LivingSubtitleWord[] =>
    splitWords(text).map((word) => ({ ...word, text: word.text.normalize('NFC') }));

export const livingSubtitleCueWords = (text: string) => livingSubtitleWords(removeSubtitleHtml(text));

/** The dictionary form to show beside a word, or undefined when it is the word itself ("Hij" → "hij" is not). */
export const distinctLemma = (word: string, lemma?: string) =>
    lemma && lemma.toLowerCase() !== word.toLowerCase() ? lemma : undefined;

/** Only the main subtitle track (the language being learned) is clickable; a translation track shown alongside is not. */
export const livingSubtitleActionable = (cue: IndexedSubtitleModel) =>
    cue.track === 0 && !cue.textImage && cue.text.trim() !== '';

export type LivingSubtitleResult =
    | { status: 'idle' | 'pending' }
    | { status: 'success'; text: string }
    | { status: 'error'; message: string };

export type { SenseSelection } from '@project/common/term-dictionary';

export type LivingSubtitleSenseAction = SenseSelection & { readonly type: 'select-sense' | 'toggle-sense' };

type SuccessfulDefinition = {
    status: 'success';
    lookup: LookupResult;
    selected: SenseSelection;
    /** Until Add or Remove is used, mining follows the active meaning. */
    included?: readonly SenseSelection[];
};

export type LivingSubtitleDefinitionResult =
    | Exclude<LivingSubtitleResult, { status: 'success' }>
    | SuccessfulDefinition;

export const includedSenses = ({ included, selected }: SuccessfulDefinition): readonly SenseSelection[] =>
    included ?? [selected];

/** A word-card lookup: the HTML-stripped cue and the clicked word's UTF-16 span in it. */
export interface WordLookupRequest {
    readonly cue: string;
    readonly span: Span;
    readonly retry: boolean;
}

/** A miss is a result; rejects with a `livingSubtitle.error` key. */
export type WordLookup = (request: WordLookupRequest) => Promise<LookupResult>;

/** What a word-card lookup reads besides the click (track 1's provider and language, the dictionary list). */
export const wordLookupSourceOf = ({
    dictionaryTracks,
    termDictionaries,
}: Pick<AsbplayerSettings, 'dictionaryTracks' | 'termDictionaries'>) =>
    JSON.stringify([
        dictionaryTracks[0]?.dictionaryProvider,
        dictionaryTracks[0]?.dictionaryLanguage,
        termDictionaries,
    ]);

export const sameSense = (a: SenseSelection, b: SenseSelection) => a.candidate === b.candidate && a.sense === b.sense;

/** The selected meaning and the candidate it belongs to, when the lookup found one. */
export const selectedSense = (
    definition: LivingSubtitleDefinitionResult
): { candidate: Candidate; sense: SenseGroup } | undefined => {
    if (definition.status !== 'success' || definition.lookup.kind !== 'found') return undefined;
    const candidate = definition.lookup.candidates[definition.selected.candidate];
    return { candidate, sense: candidate.senses[definition.selected.sense] };
};

export const dutchNounWithArticle = (sense?: SenseGroup) => {
    if (!sense?.dutchArticle) return undefined;
    const leadingArticle = /^(?:de|het)(?=\s)/i.exec(sense.headword)?.[0];
    return leadingArticle
        ? { article: leadingArticle, afterArticle: sense.headword.slice(leadingArticle.length) }
        : { article: sense.dutchArticle, afterArticle: ` ${sense.headword}` };
};

/** The forms Known stores: the selected meaning's headword when it came through a deinflection, else the candidate's. */
export const knownLemmas = (definition: LivingSubtitleDefinitionResult): readonly string[] => {
    const selected = selectedSense(definition);
    if (!selected) return [];
    return selected.sense.via === undefined ? selected.candidate.lemmas : [selected.sense.headword];
};

/** A meaning's glosses, led by its lemma when the clicked form is an inflection of it. */
const minedMeaning = (sense: SenseGroup) => {
    const glosses = glossesHtml(sense);
    return sense.via === undefined || !glosses ? glosses : `<i>${nodesToHtml([sense.headword])}</i><br>${glosses}`;
};

/** The included meanings as Anki field HTML, built from allowed elements and escaped dictionary names. */
export const minedDefinition = (definition: LivingSubtitleDefinitionResult): string | undefined => {
    if (definition.status !== 'success' || definition.lookup.kind !== 'found') return undefined;
    const { candidates } = definition.lookup;
    const meanings = includedSenses(definition).map(({ candidate, sense }) => candidates[candidate].senses[sense]);
    if (meanings.length === 1) return minedMeaning(meanings[0]) || undefined;
    return (
        meanings
            .map((sense) => `<div><b>${nodesToHtml([sense.dictionary])}</b><br>${minedMeaning(sense)}</div>`)
            .join('') || undefined
    );
};

export const wordCardFieldValues = (
    { word, definition }: Pick<LivingSubtitleState, 'word' | 'definition'>,
    includeDutchArticle: boolean
) => {
    const noun = includeDutchArticle ? dutchNounWithArticle(selectedSense(definition)?.sense) : undefined;
    return {
        word: noun ? escapeHtmlText(noun.article + noun.afterArticle) : word?.text,
        definition: minedDefinition(definition),
    };
};

export interface LivingSubtitleState {
    target?: LivingSubtitleTarget;
    captured: boolean;
    /** The original subtitle selection, including its spelling and offsets. */
    word?: LivingSubtitleWord;
    definition: LivingSubtitleDefinitionResult;
    mining: LivingSubtitleResult;
    /** Absent when the word has no letters, so it cannot be marked known. */
    known?: LivingSubtitleResult;
}

const actionTimeoutMs = 10_000;
const definitionTimeoutMs = 5_000;

/** The Yomitan provider: one candidate holding Yomitan's gloss of the clicked word. */
export const lookUpWithYomitan = async (
    yomitan: Yomitan,
    { cue, span }: Pick<WordLookupRequest, 'cue' | 'span'>
): Promise<LookupResult> => {
    const word = cue.slice(span.start, span.end).normalize('NFC');
    let text: string;
    let lemmas: readonly string[];
    try {
        text = (await yomitan.gloss(word)) ?? '';
        // Read from the same Yomitan response as the gloss, so normally no second request.
        lemmas = (await yomitan.lemmatize(word)) ?? [];
    } catch {
        throw new Error('dictionaryUnavailable');
    }
    if (!text) return { kind: 'miss', word };
    const sense = {
        headword: lemmas[0] ?? word,
        dictionary: 'Yomitan',
        definitionTags: '',
        termTags: '',
        glosses: [text],
    };
    return { kind: 'found', candidates: [{ form: word, span, lemmas, senses: [sense] }] };
};

/** The web app reports the result of a submitted card through its own dialog or alerts. */
export type LivingSubtitleMineOutcome = 'saved' | 'dialog' | 'submitted';

interface Actions {
    pause(): void;
    lookup: WordLookup;
    /**
     * Resolves when a card is saved or handed off to the UI responsible for reporting the result. Without a post-mine
     * action, the card's own default applies.
     */
    mine(state: Readonly<LivingSubtitleState>, postMineAction?: PostMineAction): Promise<LivingSubtitleMineOutcome>;
    /** Saves the word as known for the profile active at the call; rejects unless the save is confirmed. */
    markKnown(word: string, lemmas: readonly string[]): Promise<void | 'stale'>;
    render(state: Readonly<LivingSubtitleState>): void;
}

const initialState = (): LivingSubtitleState => ({
    captured: false,
    definition: { status: 'idle' },
    mining: { status: 'idle' },
});

const sameTarget = (a: LivingSubtitleTarget, b: LivingSubtitleTarget) =>
    a.video === b.video &&
    subtitleKey(a.cue) === subtitleKey(b.cue) &&
    a.cue.text === b.cue.text &&
    a.cue.start === b.cue.start &&
    a.cue.end === b.cue.end;

/** Video-local interaction state. Timing, rendering and transport belong to adapters. */
export default class LivingSubtitleController {
    private state = initialState();
    private generation = 0;
    private definitionRequest = 0;
    private definitionLookup?: Promise<unknown>;
    private knownRequest = 0;
    private disposed = false;

    constructor(private readonly actions: Actions) {}

    private emit() {
        if (!this.disposed) this.actions.render({ ...this.state });
    }

    hover(target: LivingSubtitleTarget) {
        if (this.disposed || this.state.captured) return;
        if (!this.state.target || !sameTarget(this.state.target, target)) {
            this.clear();
            this.state.target = target;
        }
        this.emit();
    }

    /** After any subtitle update: `resolve` returns the current cue with the same source key, if any. */
    reconcile(resolve: (target: LivingSubtitleTarget) => LivingSubtitleTarget | undefined) {
        if (!this.state.target) return;
        const match = resolve(this.state.target);
        if (!match || !sameTarget(this.state.target, match)) {
            this.clear();
            return;
        }
        // Same cue, possibly re-indexed by a progressive update: keep the interaction.
        this.state.target = match;
        this.emit();
    }

    get captured() {
        return this.state.captured;
    }

    get hasTarget() {
        return this.state.target !== undefined;
    }

    get hasWord() {
        return this.state.word !== undefined;
    }

    capture() {
        if (this.disposed || !this.state.target) return;
        this.state.captured = true;
        this.actions.pause();
        this.emit();
    }

    /** Escape: closes the word card, then the whole interaction. */
    escape() {
        if (this.state.word) this.closeWord();
        else this.clear();
    }

    closeWord() {
        ++this.definitionRequest;
        ++this.knownRequest;
        this.state.word = undefined;
        this.state.definition = { status: 'idle' };
        this.state.known = undefined;
        this.emit();
    }

    retryDefinition() {
        if (this.state.word) void this.selectWord(this.state.word, true);
    }

    async selectWord(selection: number | LivingSubtitleWord, retry = false) {
        const target = this.state.target;
        const word =
            typeof selection === 'number' ? target && livingSubtitleCueWords(target.cue.text)[selection] : selection;
        if (this.disposed || !target || !word) return;
        this.capture();
        if (this.state.word?.start !== word.start || this.state.word.end !== word.end) {
            ++this.knownRequest;
            this.state.known = HAS_LETTER_REGEX.test(word.text) ? { status: 'idle' } : undefined;
        }
        this.state.word = word;
        // "Mined" or a mining error belongs to the previous word.
        if (this.state.mining.status !== 'pending') this.state.mining = { status: 'idle' };
        const request = ++this.definitionRequest;
        const generation = this.generation;
        this.state.definition = { status: 'pending' };
        this.emit();
        const span = { start: word.start, end: word.end };
        const lookup = this.lookup({ cue: removeSubtitleHtml(target.cue.text), span, retry });
        this.definitionLookup = lookup;
        const result = await lookup;
        if (generation !== this.generation || request !== this.definitionRequest) return;
        this.state.definition = result;
        this.emit();
    }

    applySenseAction(action: LivingSubtitleSenseAction) {
        if (action.type === 'select-sense') this.selectSense(action.candidate, action.sense);
        else this.toggleIncludedSense(action.candidate, action.sense);
    }

    /** Picks the active meaning for Known and for mining before Add or Remove is used. */
    selectSense(candidate: number, sense: number) {
        const { definition } = this.state;
        if (definition.status !== 'success' || definition.lookup.kind !== 'found') return;
        if (definition.lookup.candidates[candidate]?.senses[sense] === undefined) return;
        this.state.definition = { ...definition, selected: { candidate, sense } };
        this.emit();
    }

    toggleIncludedSense(candidate: number, sense: number) {
        const { definition } = this.state;
        if (definition.status !== 'success' || definition.lookup.kind !== 'found') return;
        if (definition.lookup.candidates[candidate]?.senses[sense] === undefined) return;
        const selection = { candidate, sense };
        const included = includedSenses(definition);
        this.state.definition = {
            ...definition,
            included: included.some((item) => sameSense(item, selection))
                ? included.filter((item) => !sameSense(item, selection))
                : [...included, selection],
        };
        this.emit();
    }

    private async lookup(request: WordLookupRequest): Promise<LivingSubtitleDefinitionResult> {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const lookup = await Promise.race([
                this.actions.lookup(request),
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('dictionaryUnavailable')), definitionTimeoutMs);
                }),
            ]);
            const selected = (lookup.kind === 'found' && lookup.bestMatches?.[0]) || { candidate: 0, sense: 0 };
            return { status: 'success', lookup, selected };
        } catch (error) {
            return { status: 'error', message: error instanceof Error ? error.message : String(error) };
        } finally {
            clearTimeout(timeout);
        }
    }

    async mine(postMineAction?: PostMineAction) {
        // A shortcut can come before the meaning (the Mine button cannot): wait for the lookup, which times out.
        const word = this.state.word;
        while (word && this.state.definition.status === 'pending') {
            await this.definitionLookup;
            if (this.state.word !== word) return;
        }
        const { definition } = this.state;
        if (
            this.disposed ||
            !this.state.word ||
            this.state.mining.status === 'pending' ||
            (definition.status === 'success' && definition.included?.length === 0)
        ) {
            return;
        }
        this.capture(); // hold the sentence, so the next cue cannot replace it while the card exports
        const generation = this.generation;
        const snapshot = { ...this.state };
        this.state.mining = { status: 'pending' };
        this.emit();
        try {
            const outcome = await this.actions.mine(snapshot, postMineAction);
            if (generation !== this.generation) return;
            if (outcome === 'submitted') {
                this.clear();
                return;
            }
            this.state.mining = outcome === 'dialog' ? { status: 'idle' } : { status: 'success', text: '' };
        } catch (error) {
            if (generation !== this.generation) return;
            this.state.mining = { status: 'error', message: error instanceof Error ? error.message : String(error) };
        }
        this.emit();
    }

    async markKnown() {
        const { word, definition, known } = this.state;
        // Wait for the lookup: its lemmas are the forms the status resolver queries.
        if (this.disposed || !word || !known || known.status === 'pending' || definition.status === 'pending') return;
        const request = ++this.knownRequest;
        const generation = this.generation;
        this.state.known = { status: 'pending' };
        this.emit();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        let result: LivingSubtitleResult;
        try {
            const outcome = await Promise.race([
                this.actions.markKnown(word.text, knownLemmas(definition)),
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('timeout')), actionTimeoutMs);
                }),
            ]);
            if (generation !== this.generation || request !== this.knownRequest) return;
            if (outcome === 'stale') {
                this.clear();
                return;
            }
            result = { status: 'success', text: '' };
        } catch (error) {
            result = { status: 'error', message: error instanceof Error ? error.message : String(error) };
        } finally {
            clearTimeout(timeout);
        }
        if (generation !== this.generation || request !== this.knownRequest) return;
        this.state.known = result;
        this.emit();
    }

    /** Resume, external seek, hidden subtitles and source/video replacement invalidate requests. */
    clear() {
        ++this.generation;
        this.state = initialState();
        this.emit();
    }

    dispose() {
        this.clear();
        this.disposed = true;
    }
}
