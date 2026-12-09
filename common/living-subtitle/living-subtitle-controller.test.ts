import type { IndexedSubtitleModel } from '@project/common';
import LivingSubtitleController, {
    distinctLemma,
    livingSubtitleWords,
    lookUpWithYomitan,
    minedDefinition,
    wordCardFieldValues,
    wordLookupContext,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type {
    LivingSubtitleState,
    LivingSubtitleTarget,
    WordLookupRequest,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type { LookupResult, SenseGroup } from '@project/common/term-dictionary';
import type { Yomitan } from '@project/common/yomitan';
import { dutchSplitVerbDictionary } from '@project/common/term-dictionary/fixtures/client';
import splitVerbs from '@project/common/term-dictionary/fixtures/nl-split-verbs.json';
import { splitWords } from '@project/common/term-dictionary/lookup';

const cue = (text: string, overrides: Partial<IndexedSubtitleModel> = {}): IndexedSubtitleModel => ({
    text,
    start: 1000,
    end: 2000,
    originalStart: 1000,
    originalEnd: 2000,
    track: 0,
    index: 0,
    ...overrides,
});

const target = (text: string, overrides: Partial<IndexedSubtitleModel> = {}): LivingSubtitleTarget => ({
    video: 'video',
    cue: cue(text, overrides),
    surrounding: [],
});

const deferred = () => {
    let resolve!: (value: string) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const sense = (headword: string, gloss: string, via?: string): SenseGroup => ({
    headword,
    via,
    dictionary: 'nl-nl',
    definitionTags: '',
    termTags: '',
    glosses: [gloss],
});

const setup = (found?: (word: string, text: string) => LookupResult) => {
    const lookups: { word: string; result: ReturnType<typeof deferred> }[] = [];
    const mines: { state: LivingSubtitleState; result: ReturnType<typeof deferred> }[] = [];
    const knowns: { word: string; lemmas: readonly string[]; result: ReturnType<typeof deferred> }[] = [];
    const actions = {
        pause: jest.fn(),
        lookup: jest.fn(({ cue, span }: WordLookupRequest) => {
            const word = cue.slice(span.start, span.end);
            const result = deferred();
            lookups.push({ word, result });
            return result.promise.then(
                (text): LookupResult =>
                    found?.(word, text) ??
                    (text
                        ? {
                              kind: 'found',
                              candidates: [
                                  { form: word, span, lemmas: [`${word}-lemma`], senses: [sense(word, text)] },
                              ],
                          }
                        : { kind: 'miss', word })
            );
        }),
        mine: jest.fn((state: LivingSubtitleState) => {
            const result = deferred();
            mines.push({ state, result });
            return result.promise.then((outcome) => (outcome === 'dialog' ? 'dialog' : 'saved'));
        }),
        markKnown: jest.fn((word: string, lemmas: readonly string[]) => {
            const result = deferred();
            knowns.push({ word, lemmas, result });
            return result.promise.then(() => undefined);
        }),
        render: jest.fn(),
    };
    const controller = new LivingSubtitleController(actions);
    const state = (): LivingSubtitleState => actions.render.mock.lastCall![0];
    return { controller, actions, lookups, mines, knowns, state };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('wordLookupContext', () => {
    const lines = [
        cue('Nog eerder.', { start: 0, end: 300, index: 0 }),
        cue('<i>De telefoon</i> gaat.', { start: 400, end: 900, index: 1 }),
        cue('Translation', { index: 2, track: 1 }),
        cue('Hij neemt op.', { index: 3 }),
        cue('Translation', { index: 4, track: 1 }),
        cue('Hallo?', { start: 3500, end: 4000, index: 5 }),
    ];
    it('reads up to two same-track neighbors on either side', () => {
        expect(wordLookupContext(lines, lines[3])).toEqual({
            beforePrevious: 'Nog eerder.',
            before: 'De telefoon gaat.',
            after: 'Hallo?',
        });
        expect(wordLookupContext(lines, lines[1])).toEqual({
            before: 'Nog eerder.',
            after: 'Hij neemt op.',
            afterNext: 'Hallo?',
        });
        const afterPause = lines.map((line) => (line.index === 5 ? { ...line, start: 3501 } : line));
        expect(wordLookupContext(afterPause, lines[1])).toEqual({ before: 'Nog eerder.', after: 'Hij neemt op.' });
        expect(wordLookupContext([lines[0]], lines[0])).toBeUndefined();
    });

    it('stops at a pause, overlap, empty cue, and stale cue index', () => {
        const current = lines[3];
        const changed = (previous: IndexedSubtitleModel, following: IndexedSubtitleModel) => [
            lines[0],
            previous,
            lines[2],
            current,
            lines[4],
            following,
        ];
        expect(
            wordLookupContext(changed({ ...lines[1], end: 1001 }, { ...lines[5], start: 3501 }), current)
        ).toBeUndefined();
        expect(
            wordLookupContext(changed({ ...lines[1], text: ' ' }, { ...lines[5], text: 'x'.repeat(513) }), current)
        ).toBeUndefined();
        expect(wordLookupContext(lines, { ...current, index: 1 })).toBeUndefined();
        const long = 'x'.repeat(600);
        expect(
            wordLookupContext(
                changed({ ...lines[1], text: long + ' telefoon' }, { ...lines[5], text: 'Hallo ' + long }),
                current
            )
        ).toEqual({ beforePrevious: 'Nog eerder.', before: 'telefoon', after: 'Hallo' });
    });
});

describe('livingSubtitleWords', () => {
    it('keeps diacritics and internal apostrophes or hyphens, without punctuation', () => {
        expect(livingSubtitleWords("“Zo'n café-avond, hè?” zei ze.").map((word) => word.text)).toEqual([
            "Zo'n",
            'café-avond',
            'hè',
            'zei',
            'ze',
        ]);
        expect(livingSubtitleWords('—').length).toBe(0);
    });

    it("keeps a leading apostrophe, so 's and 'n reach their own entries", () => {
        expect(livingSubtitleWords("'s Avonds is 't 'n z’n feest.").map((word) => word.text)).toEqual([
            "'s",
            'Avonds',
            'is',
            "'t",
            "'n",
            'z’n',
            'feest',
        ]);
    });
});

describe('lookUpWithYomitan', () => {
    const yomitan = (gloss: string | null, lemmas: string[]) =>
        ({ gloss: jest.fn(async () => gloss), lemmatize: jest.fn(async () => lemmas) }) as unknown as Yomitan;

    it("returns Yomitan's gloss as one candidate for the clicked word", async () => {
        const result = await lookUpWithYomitan(yomitan('to go', ['gaan']), {
            cue: 'Hij ging weg.',
            span: { start: 4, end: 8 },
        });
        expect(result).toEqual({
            kind: 'found',
            candidates: [
                {
                    form: 'ging',
                    span: { start: 4, end: 8 },
                    lemmas: ['gaan'],
                    senses: [
                        {
                            headword: 'gaan',
                            dictionary: 'Yomitan',
                            definitionTags: '',
                            termTags: '',
                            glosses: ['to go'],
                        },
                    ],
                },
            ],
        });
    });

    it('reports an empty gloss as a miss and a failed request as unavailable', async () => {
        const span = { start: 0, end: 3 };
        await expect(lookUpWithYomitan(yomitan(null, []), { cue: 'Xyz', span })).resolves.toEqual({
            kind: 'miss',
            word: 'Xyz',
        });
        const broken = { gloss: async () => Promise.reject(new Error('down')) } as unknown as Yomitan;
        await expect(lookUpWithYomitan(broken, { cue: 'Xyz', span })).rejects.toThrow('dictionaryUnavailable');
    });
});

describe('distinctLemma', () => {
    it('shows only a dictionary form that is a different word', () => {
        expect(distinctLemma('hadden', 'hebben')).toBe('hebben');
        expect(distinctLemma('Hij', 'hij')).toBeUndefined();
        expect(distinctLemma('zet', undefined)).toBeUndefined();
        expect(distinctLemma('zet', '')).toBeUndefined();
    });
});

describe('minedDefinition', () => {
    const found = (senses: SenseGroup[], included?: { candidate: number; sense: number }[]) =>
        minedDefinition({
            status: 'success',
            lookup: { kind: 'found', candidates: [{ form: 'leeft', span: { start: 0, end: 5 }, lemmas: [], senses }] },
            selected: { candidate: 0, sense: 0 },
            included,
        });
    const wtyLeven = {
        ...sense('leven', '', 'leeft'),
        glosses: [
            {
                type: 'structured-content' as const,
                content: [
                    { tag: 'div', data: { content: 'preamble' }, content: { tag: 'details', content: 'Etymology' } },
                    {
                        tag: 'ol',
                        data: { content: 'glosses' },
                        content: { tag: 'li', content: ['to live', { tag: 'details', content: 'Ze leeft.' }] },
                    },
                    { tag: 'div', data: { content: 'backlink' }, content: 'Wiktionary | Kaikki' },
                ],
            },
        ],
    };

    it('mines only the meaning of a WTY entry, led by the lemma the clicked inflection came through', () => {
        expect(found([wtyLeven])).toBe('<i>leven</i><br>to live');
    });

    it('leads with no lemma when the clicked form has its own meaning', () => {
        expect(found([sense('leeft', 'lives')])).toBe('lives');
    });

    it('escapes the lemma and labels several included meanings with their dictionaries', () => {
        const odd = { ...sense('<b>leven</b>', 'to live', 'leeft'), dictionary: 'wty & co' };
        expect(
            found(
                [odd, sense('leeft', 'lives')],
                [
                    { candidate: 0, sense: 0 },
                    { candidate: 0, sense: 1 },
                ]
            )
        ).toBe(
            '<div><b>wty &amp; co</b><br><i>&lt;b&gt;leven&lt;/b&gt;</i><br>to live</div>' +
                '<div><b>nl-nl</b><br>lives</div>'
        );
    });

    it('mines nothing, not a bare lemma, when no meaning is left', () => {
        const onlyExamples = {
            ...sense('leven', '', 'leeft'),
            glosses: [{ type: 'structured-content' as const, content: { tag: 'details', content: 'Ze leeft.' } }],
        };
        expect(found([onlyExamples])).toBeUndefined();
        expect(
            minedDefinition({
                status: 'success',
                lookup: { kind: 'miss', word: 'xyz' },
                selected: { candidate: 0, sense: 0 },
            })
        ).toBeUndefined();
        expect(minedDefinition({ status: 'pending' })).toBeUndefined();
    });
});

it('preserves literal characters in the Anki Word field for a manually selected phrase', () => {
    const text = 'een <i> & twee';
    const word = { text, start: 0, end: text.length, manualPhrase: true } as const;
    expect(wordCardFieldValues({ word, definition: { status: 'idle' } }, true).word).toBe('een &lt;i&gt; &amp; twee');
});

it('treats a dictionary noun as text in the Anki Word field and mines the included meanings', () => {
    const word = { text: 'Woord', start: 0, end: 5 };
    const senses: SenseGroup[] = [{ ...sense("a'tje & <b>", 'letter'), dutchArticle: 'het' }, sense('woord', 'word')];
    const definition = {
        status: 'success',
        lookup: { kind: 'found', candidates: [{ form: word.text, span: word, senses, lemmas: [] }] },
        selected: { candidate: 0, sense: 0 },
        included: [{ candidate: 0, sense: 1 }],
    } as const;
    expect(wordCardFieldValues({ word, definition }, true)).toEqual({
        word: "het a'tje &amp; &lt;b&gt;",
        definition: 'word',
    });
    expect(
        wordCardFieldValues({ word, definition: { ...definition, selected: definition.included[0] } }, true).word
    ).toBe('Woord');
});

it.each([
    ['de volle mep', 'de', 'mep'],
    ['het naadje van de kous', 'het', 'kous'],
] as const)('keeps the existing article in the mined noun "%s"', (headword, dutchArticle, text) => {
    const word = { text, start: headword.lastIndexOf(text), end: headword.length };
    const span = { start: 0, end: headword.length };
    const senses = [{ ...sense(headword, 'meaning'), dutchArticle }];
    const definition = {
        status: 'success',
        lookup: { kind: 'found', candidates: [{ form: headword, span, senses, lemmas: [headword] }] },
        selected: { candidate: 0, sense: 0 },
    } as const;
    expect(wordCardFieldValues({ word, definition }, true).word).toBe(headword);
});

describe('LivingSubtitleController', () => {
    it('hover shows a target without pausing; capture pauses and freezes it', () => {
        const { controller, actions, state } = setup();
        controller.hover(target('Een zin.'));
        expect(actions.pause).not.toHaveBeenCalled();
        expect(state().target?.cue.text).toBe('Een zin.');

        controller.hover(target('Tweede zin.', { index: 1, start: 3000, end: 4000 }));
        expect(state().target?.cue.text).toBe('Tweede zin.');

        controller.capture();
        expect(actions.pause).toHaveBeenCalledTimes(1);
        controller.hover(target('Derde zin.', { index: 2, start: 5000, end: 6000 }));
        expect(state().target?.cue.text).toBe('Tweede zin.');
        expect(state().captured).toBe(true);
    });

    it('keeps the target across unrelated or re-indexing updates, and clears on replacement', () => {
        const { controller, state } = setup();
        controller.hover(target('Een zin.', { source: { loadId: 'load', cueId: 3 } }));
        controller.capture();

        controller.reconcile((current) => ({ ...current, cue: { ...current.cue, index: 7 } }));
        expect(state().target?.cue.index).toBe(7);
        expect(state().captured).toBe(true);

        controller.reconcile((current) => ({ ...current, cue: { ...current.cue, text: 'Een andere zin.' } }));
        expect(state().target).toBeUndefined();
    });

    it('clears on offset change, missing cue or a different video', () => {
        for (const resolve of [
            (current: LivingSubtitleTarget) => ({ ...current, cue: { ...current.cue, start: 1500, end: 2500 } }),
            () => undefined,
            (current: LivingSubtitleTarget) => ({ ...current, video: 'other' }),
        ]) {
            const { controller, state } = setup();
            controller.hover(target('Een zin.'));
            controller.reconcile(resolve);
            expect(state().target).toBeUndefined();
        }
    });

    it('requests a definition only on explicit selection and ignores stale answers', async () => {
        const { controller, lookups, state } = setup();
        controller.hover(target('Hij zet de koffie.'));
        expect(lookups).toHaveLength(0);

        void controller.selectWord(1);
        void controller.selectWord(3);
        expect(lookups.map((lookup) => lookup.word)).toEqual(['zet', 'koffie']);
        lookups[1].result.resolve('coffee');
        await flush();
        lookups[0].result.resolve('puts');
        await flush();
        expect(state().word?.text).toBe('koffie');
        expect(state().definition).toMatchObject({ status: 'success', selected: { candidate: 0, sense: 0 } });
        expect(minedDefinition(state().definition)).toBe('coffee');
    });

    it('drops answers for a previous sentence', async () => {
        const { controller, lookups, state } = setup();
        controller.hover(target('Hij zet.'));
        void controller.selectWord(1);
        controller.clear();
        controller.hover(target('Een andere zin.', { index: 1, start: 3000, end: 4000 }));
        lookups[0].result.resolve('puts');
        await flush();
        expect(state().definition).toEqual({ status: 'idle' });
        expect(state().word).toBeUndefined();
    });

    it('keeps the word while the definition fails, and retries', async () => {
        const { controller, lookups, state } = setup();
        controller.hover(target('Hij zet.'));
        void controller.selectWord(1);
        lookups[0].result.reject(new Error('unavailable'));
        await flush();
        expect(state().definition).toEqual({ status: 'error', message: 'unavailable' });

        controller.retryDefinition();
        expect(lookups).toHaveLength(2);
        expect(state().word?.text).toBe('zet');
    });

    it('escape closes the word card, then the interaction', () => {
        const { controller, actions, lookups, state } = setup();
        controller.hover(target('Een twee drie.'));
        void controller.selectWord(2);
        expect(actions.pause).toHaveBeenCalled();
        expect(lookups[0].word).toBe('drie');

        controller.escape();
        expect(state().word).toBeUndefined();
        expect(state().target).toBeDefined();
        controller.escape();
        expect(state().target).toBeUndefined();
    });

    it('waits for a pending meaning before mining, and drops the mine if the word changes', async () => {
        const { controller, lookups, mines } = setup();
        controller.hover(target('Hij zet.'));
        void controller.selectWord(1);
        const mining = controller.mine();
        await flush();
        expect(mines).toHaveLength(0);
        lookups[0].result.resolve('puts');
        await flush();
        expect(mines).toHaveLength(1);
        expect(minedDefinition(mines[0].state.definition)).toBe('puts');

        mines[0].result.resolve('');
        await mining;
        void controller.selectWord(0);
        const dropped = controller.mine();
        controller.closeWord();
        lookups.at(-1)!.result.resolve('he');
        await dropped;
        expect(mines).toHaveLength(1);
    });

    it('waits for the first export before another selection in the same cue can mine', async () => {
        const { controller, lookups, mines, state } = setup();
        controller.hover(target('Een twee drie.'));
        void controller.selectWord({ start: 0, end: 8, text: 'Een twee', manualPhrase: true });
        lookups[0].result.resolve('one two');
        await flush();
        const firstMine = controller.mine();
        void controller.selectWord({ start: 4, end: 13, text: 'twee drie', manualPhrase: true });
        lookups[1].result.resolve('two three');
        await flush();
        expect(state().mining.status).toBe('pending');
        await controller.mine();
        expect(mines).toHaveLength(1);
        mines[0].result.resolve('saved');
        await firstMine;
        expect(state().mining.status).toBe('idle');
        void controller.mine();
        expect(mines[1].state.word?.text).toBe('twee drie');
        mines[1].result.resolve('saved');
    });

    it('mines the clicked word once per request with a snapshot, and keeps it on failure', async () => {
        const { controller, lookups, mines, state } = setup();
        controller.hover(target('Hij zet.'));
        void controller.mine();
        expect(mines).toHaveLength(0); // no word clicked yet
        void controller.selectWord(1);
        lookups[0].result.resolve('puts');
        await flush();
        void controller.mine();
        void controller.mine();
        expect(mines).toHaveLength(1);
        expect(mines[0].state.word?.text).toBe('zet');
        expect(minedDefinition(mines[0].state.definition)).toBe('puts');
        expect(state().mining.status).toBe('pending');
        expect(state().captured).toBe(true); // the next cue cannot replace a sentence being mined

        mines[0].result.reject(new Error('Anki is closed'));
        await flush();
        expect(state().mining).toEqual({ status: 'error', message: 'Anki is closed' });
        expect(state().word?.text).toBe('zet');
        void controller.selectWord(0);
        expect(state().mining).toEqual({ status: 'idle' }); // the error was about "zet"
        void controller.selectWord(1);
        lookups.at(-1)!.result.resolve('puts');
        await flush();

        void controller.mine();
        mines[1].result.resolve('');
        await flush();
        expect(state().mining.status).toBe('success');

        void controller.mine();
        mines[2].result.resolve('dialog'); // the Anki dialog may still be cancelled
        await flush();
        expect(state().mining.status).toBe('idle');
    });

    it('renders nothing after dispose and ignores late results', async () => {
        const { controller, actions, lookups } = setup();
        controller.hover(target('Hij zet.'));
        void controller.selectWord(1);
        controller.dispose();
        const renders = actions.render.mock.calls.length;
        lookups[0].result.resolve('puts');
        await flush();
        controller.hover(target('Hij zet.'));
        expect(actions.render.mock.calls.length).toBe(renders);
    });

    it('keeps a late lookup and a completed mine on their own selections', async () => {
        const { controller, lookups, mines, state } = setup();
        const line = target('Hij zet koffie.');
        void controller.selectGesture(line, { kind: 'drag', anchor: { start: 0, end: 3 }, end: { start: 4, end: 7 } });
        void controller.selectGesture(line, { kind: 'drag', anchor: { start: 8, end: 14 }, end: { start: 4, end: 7 } });
        lookups[1].result.resolve('makes coffee');
        await flush();
        void controller.mine();
        expect(mines[0].state.word?.text).toBe('zet koffie');
        void controller.selectGesture(line, { kind: 'drag', anchor: { start: 0, end: 3 }, end: { start: 8, end: 14 } });
        lookups[2].result.resolve('');
        lookups[0].result.resolve('late meaning');
        mines[0].result.resolve('saved');
        await flush();
        expect(state()).toMatchObject({
            word: { text: 'Hij zet koffie' },
            mining: { status: 'idle' },
            definition: { status: 'phrase-miss' },
        });
    });

    describe('meanings', () => {
        // `beter` has its own meaning and redirects to `goed`.
        const beter = (word: string, text: string): LookupResult => ({
            kind: 'found',
            candidates: [
                {
                    form: word,
                    span: { start: 4, end: 9 },
                    lemmas: [word],
                    senses: [sense(word, text), { ...sense('goed', 'good', word), dictionary: 'nl-en <test>' }],
                },
            ],
        });

        const opened = async () => {
            const setup_ = setup(beter);
            setup_.controller.hover(target('Het beter.'));
            void setup_.controller.selectWord(1);
            setup_.lookups[0].result.resolve('better');
            await flush();
            return setup_;
        };

        it('selects the first meaning, and Known and Mine follow a selected one', async () => {
            const { controller, knowns, mines, state } = await opened();
            expect(minedDefinition(state().definition)).toBe('better');

            controller.selectSense(0, 1);
            expect(state().definition).toMatchObject({ selected: { candidate: 0, sense: 1 } });
            void controller.markKnown();
            expect(knowns[0]).toMatchObject({ word: 'beter', lemmas: ['goed'] });
            void controller.mine();
            expect(minedDefinition(mines[0].state.definition)).toBe('<i>goed</i><br>good'); // the lemma of an inflection leads
            expect(mines[0].state.word?.text).toBe('beter'); // the surface word, whatever meaning wins
        });

        it('mines included meanings with their dictionary names and keeps them separate from Known', async () => {
            const { controller, knowns, mines, state } = await opened();
            controller.toggleIncludedSense(0, 1);
            void controller.markKnown();
            expect(knowns[0]).toMatchObject({ word: 'beter', lemmas: ['beter'] });
            void controller.mine();
            expect(minedDefinition(mines[0].state.definition)).toBe(
                '<div><b>nl-nl</b><br>better</div><div><b>nl-en &lt;test&gt;</b><br><i>goed</i><br>good</div>'
            );

            controller.toggleIncludedSense(0, 0);
            expect(minedDefinition(state().definition)).toBe('<i>goed</i><br>good');
            expect(minedDefinition(mines[0].state.definition)).toContain('better');
            controller.toggleIncludedSense(0, 1);
            expect(minedDefinition(state().definition)).toBeUndefined();
            mines[0].result.resolve('saved');
            knowns[0].result.resolve('');
            await flush();
            await controller.mine();
            expect(mines).toHaveLength(1);
        });

        it("marks the candidate's own form Known for its own meaning", async () => {
            const { controller, knowns } = await opened();
            void controller.markKnown();
            expect(knowns[0]).toMatchObject({ word: 'beter', lemmas: ['beter'] });
        });

        it('ignores a selection outside the result', async () => {
            const { controller, state } = await opened();
            controller.selectSense(1, 0);
            controller.selectSense(0, 2);
            expect(state().definition).toMatchObject({ selected: { candidate: 0, sense: 0 } });
        });
    });

    describe('Known', () => {
        it('stores the compound lemma when Known is clicked on either split-verb piece', async () => {
            const [
                {
                    sentence,
                    pairs: [{ verb, particle, lemma }],
                },
            ] = splitVerbs;
            const dictionary = dutchSplitVerbDictionary();
            const markKnown = jest.fn(async () => {});
            const controller = new LivingSubtitleController({
                pause: jest.fn(),
                lookup: (request) => dictionary.lookup({ ...request, language: 'nl' }),
                mine: jest.fn(),
                markKnown,
                render: jest.fn(),
            });
            controller.hover(target(sentence));
            for (const word of [particle, verb]) {
                await controller.selectWord(splitWords(sentence).findIndex((part) => part.text === word));
                await controller.markKnown();
                expect(markKnown).toHaveBeenLastCalledWith(lemma, [lemma]);
            }
        });
        const opened = async (text = 'Hij zet de koffie.', index = 1, meaning = 'puts') => {
            const setup_ = setup();
            setup_.controller.hover(target(text));
            void setup_.controller.selectWord(index);
            setup_.lookups.at(-1)!.result.resolve(meaning);
            await flush();
            return setup_;
        };

        it('saves the clicked word with the lookup lemmas once, and confirms', async () => {
            const { controller, knowns, state } = await opened();
            void controller.markKnown();
            void controller.markKnown(); // a double click while saving
            expect(knowns).toEqual([expect.objectContaining({ word: 'zet', lemmas: ['zet-lemma'] })]);
            expect(state().known?.status).toBe('pending');

            knowns[0].result.resolve('');
            await flush();
            expect(state().known?.status).toBe('success');
            expect(state().word?.text).toBe('zet'); // the card stays open
        });

        it('waits for the lookup, so the save stores the forms the status resolver queries', async () => {
            const { controller, lookups, knowns } = setup();
            controller.hover(target('Hij liep.'));
            void controller.selectWord(1);
            void controller.markKnown();
            expect(knowns).toHaveLength(0);

            lookups[0].result.resolve('walked');
            await flush();
            void controller.markKnown();
            expect(knowns).toEqual([expect.objectContaining({ word: 'liep', lemmas: ['liep-lemma'] })]);
        });

        it('saves the surface form alone when the lookup failed', async () => {
            const { controller, lookups, knowns } = setup();
            controller.hover(target('Hij zet.'));
            void controller.selectWord(1);
            lookups[0].result.reject(new Error('dictionaryUnavailable'));
            await flush();
            void controller.markKnown();
            expect(knowns[0]).toMatchObject({ word: 'zet', lemmas: [] });
        });

        it('times out a stalled lookup after five seconds, permits Known and mining, and retries', async () => {
            jest.useFakeTimers();
            try {
                const { controller, lookups, knowns, mines, state, actions } = setup();
                controller.hover(target('Hij liep.'));
                void controller.selectWord(1);
                await jest.advanceTimersByTimeAsync(4_999);
                expect(state().definition.status).toBe('pending');
                await jest.advanceTimersByTimeAsync(1);

                expect(state().definition).toEqual({ status: 'error', message: 'dictionaryUnavailable' });
                void controller.markKnown();
                expect(knowns[0]).toMatchObject({ word: 'liep', lemmas: [] });

                void controller.mine();
                await jest.advanceTimersByTimeAsync(0);
                expect(mines).toHaveLength(1);
                expect(mines[0].state.definition.status).toBe('error');
                mines[0].result.resolve('');
                await jest.advanceTimersByTimeAsync(0);

                controller.retryDefinition();
                expect(actions.lookup).toHaveBeenLastCalledWith({
                    cue: 'Hij liep.',
                    span: { start: 4, end: 8 },
                    retry: true,
                });
                lookups[1].result.resolve('walked');
                await jest.advanceTimersByTimeAsync(0);
                lookups[0].result.resolve('stale');
                await jest.advanceTimersByTimeAsync(0);
                expect(minedDefinition(state().definition)).toBe('walked');
            } finally {
                jest.useRealTimers();
            }
        });

        it('offers no Known for a word without letters', async () => {
            const { controller, knowns, state } = await opened('Om 2024 uur.', 1, '');
            void controller.markKnown();
            expect(knowns).toHaveLength(0);
            expect(state().known).toBeUndefined();
        });

        it('reports a rejected write, and a retry confirms once', async () => {
            const { controller, knowns, state, actions } = await opened();
            void controller.markKnown();
            knowns[0].result.reject(new Error('quota'));
            await flush();
            expect(state().known).toEqual({ status: 'error', message: 'quota' });

            void controller.markKnown();
            knowns[1].result.resolve('');
            await flush();
            expect(state().known?.status).toBe('success');
            const confirmations = actions.render.mock.calls.filter(([s]) => s.known?.status === 'success');
            expect(confirmations).toHaveLength(1);
        });

        it('gives up on a write that never answers', async () => {
            jest.useFakeTimers();
            try {
                const { controller, lookups, state } = setup();
                controller.hover(target('Hij zet.'));
                void controller.selectWord(1);
                lookups[0].result.resolve('puts');
                await jest.advanceTimersByTimeAsync(0);
                void controller.markKnown();
                await jest.advanceTimersByTimeAsync(10_000);
                expect(state().known).toEqual({ status: 'error', message: 'timeout' });
            } finally {
                jest.useRealTimers();
            }
        });

        it('drops a confirmation after close, word change or clear', async () => {
            for (const leave of [
                (controller: LivingSubtitleController) => controller.closeWord(),
                (controller: LivingSubtitleController) => void controller.selectWord(3),
                (controller: LivingSubtitleController) => controller.clear(),
            ]) {
                const { controller, knowns, state } = await opened();
                void controller.markKnown();
                leave(controller);
                knowns[0].result.resolve('');
                await flush();
                expect(state().known ?? { status: 'idle' }).toEqual({ status: 'idle' });
            }
        });

        it('keeps the Known result across a definition retry', async () => {
            const { controller, knowns, lookups, state } = await opened();
            void controller.markKnown();
            knowns[0].result.resolve('');
            await flush();
            controller.retryDefinition();
            expect(lookups).toHaveLength(2);
            expect(state().known?.status).toBe('success');
        });
    });
});
