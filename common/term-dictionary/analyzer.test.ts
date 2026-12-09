import { describe, expect, it, jest } from '@jest/globals';
import { BuiltInAnalyzer, wordAnalyzerFor } from '@project/common/term-dictionary/analyzer';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import type { WordAnalysis } from '@project/common/term-dictionary';
import { defaultSettings } from '@project/common/settings';
import { Yomitan } from '@project/common/yomitan';

const known: Record<string, WordAnalysis> = {
    ging: { lemmas: ['gaan'], gloss: 'zich verplaatsen', frequency: 40 },
    'z’n': { lemmas: ["z'n"] },
};

const fakeClient = () => {
    const analyze = jest.fn(async ({ words }: { words: readonly string[] }) =>
        words.map((word) => known[word] ?? { lemmas: [] })
    );
    const client: TermDictionaryClient = {
        location: 'extension',
        list: async () => [],
        lookup: async () => ({ kind: 'miss', word: '' }),
        analyze,
    };
    return { client, analyze };
};

const texts = (tokens: readonly (readonly { text: string }[])[]) => tokens.map((parts) => parts[0].text);

describe('BuiltInAnalyzer', () => {
    it('splits a cue into words and the text between them, keeping every offset', async () => {
        const { client } = fakeClient();
        const analyzer = new BuiltInAnalyzer(client, 'nl');
        const cue = '— Hij ging,\nz’n huis uit!';
        const tokens = await analyzer.tokenize(cue);
        expect(texts(tokens)).toEqual(['— ', 'Hij', ' ', 'ging', ',\n', 'z’n', ' ', 'huis', ' ', 'uit', '!']);
        expect(() => analyzer.verifyTokenizeResult(cue, tokens)).not.toThrow();
    });

    it('analyzes a batch of cues in one request, then answers from it', async () => {
        const { client, analyze } = fakeClient();
        const analyzer = new BuiltInAnalyzer(client, 'nl');
        await analyzer.tokenizeBulk(['Hij ging.', 'Ik ging, z’n hond ging mee.']);
        expect(analyze).toHaveBeenCalledTimes(1);
        expect(analyze.mock.calls[0][0]).toEqual({
            words: ['Hij', 'ging', 'Ik', 'z’n', 'hond', 'mee'],
            language: 'nl',
        });
        expect(await analyzer.lemmatize('ging')).toEqual(['gaan']);
        expect(await analyzer.gloss('ging')).toBe('zich verplaatsen');
        expect(await analyzer.frequency('ging')).toBe(40);
        expect(await analyzer.lemmatize('hond')).toEqual([]);
        expect(await analyzer.gloss('hond')).toBeNull();
        expect(await analyzer.pitchAccent()).toBeNull();
        expect(await analyzer.lemmatize(', ')).toEqual([]);
        expect(analyze).toHaveBeenCalledTimes(1);
    });

    it('groups dictionary-confirmed study phrases within each Dutch cue and preserves their offsets', async () => {
        const { client, analyze } = fakeClient();
        analyze.mockImplementation(async ({ words }) =>
            words.map(
                (word): WordAnalysis =>
                    ['kom op', 'dol op'].includes(word) ? { lemmas: [word], phraseHeadword: true } : { lemmas: [word] }
            )
        );
        const analyzer = new BuiltInAnalyzer(client, 'nl', false, undefined, true);
        const cues = ['Kom op!', 'Ik kom op de fiets.', 'Ze is dol\nop ijs.', 'of zo', 'dol', 'op'];
        const tokens = texts(await analyzer.tokenizeBulk(cues));
        expect(tokens).toContain('Kom op');
        expect(tokens).toContain('dol\nop');
        expect(tokens).not.toContain('of zo'); // Older dictionary clients return only lemmas.
        expect(tokens).not.toContain('kom op'); // Literal preposition after "ik kom".
        expect(tokens.slice(-2)).toEqual(['dol', 'op']);
        expect(tokens.join('')).toBe(cues.join(''));
        expect(await analyzer.lemmatize('dol\nop')).toEqual(['dol op']);
        expect(analyze).toHaveBeenCalledTimes(1);
        expect(texts(await new BuiltInAnalyzer(client, 'de', false, undefined, true).tokenize('dol op'))).toEqual([
            'dol',
            ' ',
            'op',
        ]);
    });

    it('groups the Dutch dismissal only at utterance boundaries and with a dictionary definition', async () => {
        const { client, analyze } = fakeClient();
        const cue = 'Laat maar, ik ben hier weg.';
        const split = ['Laat', ' ', 'maar', ', ', 'ik', ' ', 'ben', ' ', 'hier', ' ', 'weg', '.'];
        const analyzer = new BuiltInAnalyzer(client, 'nl', false, undefined, true);
        expect(texts(await analyzer.tokenize(cue))).toEqual(split);

        analyze.mockImplementation(async ({ words }) =>
            words.map(
                (word): WordAnalysis => ({
                    lemmas: [word],
                    ...(word === 'laat maar' && { phraseHeadword: true }),
                })
            )
        );
        analyzer.resetCache();
        expect(texts(await analyzer.tokenize(cue))).toEqual(['Laat maar', ...split.slice(3)]);
        expect(texts(await analyzer.tokenize('Ik ga. Laat maar!'))).toContain('Laat maar');
        expect(texts(await analyzer.tokenize('Laat maar zien.'))).toEqual(['Laat', ' ', 'maar', ' ', 'zien', '.']);
        expect(texts(await analyzer.tokenize('Ik laat maar één vriend toe.'))).toContain('maar');
        expect(texts(await analyzer.tokenize('Dat laat maar, denk ik.'))).toContain('maar');
    });

    it('groups dictionary-defined ook alweer in direct recall questions and standalone fields', async () => {
        const { client, analyze } = fakeClient();
        const analyzer = new BuiltInAnalyzer(client, 'nl', false, undefined, true);
        const cue = 'Waar woonde hij ook alweer?';
        expect(texts(await analyzer.tokenize(cue))).toEqual([
            'Waar',
            ' ',
            'woonde',
            ' ',
            'hij',
            ' ',
            'ook',
            ' ',
            'alweer',
            '?',
        ]);

        analyze.mockImplementation(async ({ words }) =>
            words.map(
                (word): WordAnalysis => ({ lemmas: [word], ...(word === 'ook alweer' && { phraseHeadword: true }) })
            )
        );
        analyzer.resetCache();
        expect(texts(await analyzer.tokenize(cue))).toEqual([
            'Waar',
            ' ',
            'woonde',
            ' ',
            'hij',
            ' ',
            'ook alweer',
            '?',
        ]);
        expect(texts(await analyzer.tokenize('Goed, waar gingen die kinderen nou ook alweer heen?'))).toContain(
            'ook alweer'
        );
        expect(texts(await analyzer.tokenize('Ook alweer'))).toEqual(['Ook alweer']);
        const longContext =
            'de vriendelijke buurvrouw van het kleine hotel aan het einde van de lange straat achter het oude station';
        expect(texts(await analyzer.tokenize(`Waar ging ${longContext} ook alweer heen?`))).toContain('ook alweer');
        expect(texts(await analyzer.tokenize(`Wat vertelde hij ook alweer over ${longContext}?`))).toContain(
            'ook alweer'
        );
        const questions = 'Waar woonde hij ook alweer? Wie was zijn buurman ook alweer? Hij is er ook alweer geweest.';
        expect(texts(await analyzer.tokenize(questions)).filter((token) => token === 'ook alweer')).toHaveLength(2);

        for (const otherCue of [
            'Hij is er ook alweer geweest.',
            'Waar was het? Is hij er ook alweer geweest?',
            'Hij is er ook alweer geweest, waar dan?',
            'Waar woonde hij ook alweer. Wat denk jij?',
        ]) {
            expect(texts(await analyzer.tokenize(otherCue))).not.toContain('ook alweer');
        }
    });

    it('makes an undefined word its own lemma only with the token fallback', async () => {
        const { client } = fakeClient();
        expect(await new BuiltInAnalyzer(client, 'nl', true).lemmatize('hond')).toEqual(['hond']);
        expect(await new BuiltInAnalyzer(client, 'nl', true).lemmatize('...')).toEqual([]);
        expect(await new BuiltInAnalyzer(client, 'nl').lemmatize('hond')).toEqual([]);
    });

    it('retries a failed split-verb request on the next bulk tokenize, not cue by cue', async () => {
        const { client } = fakeClient();
        const cue = 'Wij spreken morgen af.';
        const pair = {
            spans: [
                { start: 4, end: 11 },
                { start: 19, end: 21 },
            ],
            lemmas: ['afspreken'],
        } as const;
        const analyzeLines = jest
            .fn<NonNullable<TermDictionaryClient['analyzeLines']>>()
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValue([[pair]]);
        const analyzer = new BuiltInAnalyzer({ ...client, analyzeLines }, 'nl');
        const lemmasOf = async (tokenize: Promise<readonly (readonly { lemmas?: readonly string[] }[])[]>) =>
            (await tokenize).flatMap((parts) => parts[0].lemmas ?? []);

        expect(await lemmasOf(analyzer.tokenizeBulk([cue]))).toEqual([]);
        expect(await lemmasOf(analyzer.tokenize(cue))).toEqual([]);
        expect(analyzeLines).toHaveBeenCalledTimes(1);
        expect(await lemmasOf(analyzer.tokenizeBulk([cue]))).toEqual(['afspreken', 'afspreken']);
        expect(await lemmasOf(analyzer.tokenize(cue))).toEqual(['afspreken', 'afspreken']);
        expect(analyzeLines).toHaveBeenCalledTimes(2);
    });

    it('splits a large batch into several requests', async () => {
        const { client, analyze } = fakeClient();
        const words = Array.from({ length: 4500 }, (_, i) => `w${i}x`);
        await new BuiltInAnalyzer(client, 'nl').tokenizeBulk([words.join(' ')]);
        expect(analyze.mock.calls.map(([request]) => request.words.length)).toEqual([2000, 2000, 500]);
    });

    it('rejects when the track has no dictionary client or no usable dictionaries', async () => {
        await expect(new BuiltInAnalyzer(undefined, 'nl').version()).rejects.toThrow('builtInUnavailable');
        const { client, analyze } = fakeClient();
        analyze.mockRejectedValueOnce(new Error('noBuiltInDictionary'));
        await expect(new BuiltInAnalyzer(client, 'de').version()).rejects.toThrow('noBuiltInDictionary');
    });

    it('is the word source of a built-in track only', () => {
        const { client } = fakeClient();
        const track = defaultSettings.dictionaryTracks[0];
        const yomitan = jest.fn(() => new Yomitan(track));
        expect(wordAnalyzerFor({ ...track, dictionaryProvider: 'builtIn' }, client, yomitan)).toBeInstanceOf(
            BuiltInAnalyzer
        );
        expect(yomitan).not.toHaveBeenCalled();
        expect(wordAnalyzerFor(track, client, yomitan)).toBeInstanceOf(Yomitan);
    });
});
