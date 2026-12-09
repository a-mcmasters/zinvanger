import TermDictionaryHandler from '@/handlers/term-dictionary/term-dictionary-handler';
import { MAX_ANALYZE_LINES, MAX_ANALYZE_LINE_LENGTH, unwrapResponse } from '@project/common/term-dictionary/client';
import splitVerbs from '@project/common/term-dictionary/fixtures/nl-split-verbs.json';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import type { LookupResult } from '@project/common/term-dictionary';

const found: LookupResult = {
    kind: 'found',
    candidates: [
        {
            form: 'ging',
            span: { start: 4, end: 8 },
            lemmas: ['gaan'],
            senses: [
                {
                    headword: 'gaan',
                    via: 'ging',
                    dictionary: 'nl-nl',
                    definitionTags: 'verb',
                    termTags: '',
                    glosses: [{ type: 'structured-content', content: { tag: 'li', content: 'zich verplaatsen' } }],
                },
            ],
        },
    ],
};

const client = (
    lookup: TermDictionaryClient['lookup'],
    analyze: TermDictionaryClient['analyze'] = async () => []
): TermDictionaryClient => ({
    location: 'extension',
    list: async () => [{ title: 'nl-nl', revision: '1', sourceLanguage: 'nl', status: 'ready' }],
    lookup,
    analyze,
});

/** A message through the handler and back, as the content script and the web app receive it. */
const send = <T>(handler: TermDictionaryHandler, message: object) =>
    new Promise<T>((resolve, reject) => {
        const respond = (response: any) => {
            try {
                resolve(unwrapResponse<T>(response));
            } catch (error) {
                reject(error);
            }
        };
        handler.handle({ sender: 'asbplayer-term-dictionary', message } as any, {}, respond);
    });

describe('TermDictionaryHandler', () => {
    it('validates line analysis before requesting it from the store', async () => {
        const lines = [splitVerbs[0].sentence];
        const analyzeLines = jest.fn(async () => [[]]);
        const handler = new TermDictionaryHandler({ ...client(jest.fn()), analyzeLines });
        const request = { command: 'term-dictionary-analyze-lines', lines, language: 'nl' };
        expect(await send(handler, request)).toEqual([[]]);
        expect(analyzeLines).toHaveBeenCalledWith({ lines, language: 'nl' });
        for (const invalid of [
            { lines: 'cue' },
            { lines: [3] },
            { lines: ['a'.repeat(MAX_ANALYZE_LINE_LENGTH + 1)] },
            { lines: Array(MAX_ANALYZE_LINES + 1).fill('cue') },
            { language: 0 },
        ]) {
            await expect(send(handler, { ...request, ...invalid })).rejects.toThrow('builtInUnavailable');
        }
        expect(analyzeLines).toHaveBeenCalledTimes(1);
    });
    it('returns the lookup result and the list as plain data', async () => {
        const lookup = jest.fn(async () => found);
        const handler = new TermDictionaryHandler(client(lookup));
        const request = {
            cue: 'Hij ging weg.',
            span: { start: 4, end: 8 },
            language: 'nl',
            context: { beforePrevious: 'Hallo.', before: 'Wie belde?', after: 'Dag.', afterNext: 'Tot morgen.' },
        };
        const result = await send<LookupResult>(handler, { command: 'term-dictionary-lookup', ...request });
        expect(result).toEqual(found);
        expect(JSON.parse(JSON.stringify(result))).toEqual(found); // survives extension messaging
        expect(lookup).toHaveBeenCalledWith(request);
        expect(await send(handler, { command: 'term-dictionary-list' })).toEqual([
            { title: 'nl-nl', revision: '1', sourceLanguage: 'nl', status: 'ready' },
        ]);
    });

    it('carries an error key back, and rejects a malformed request before the store', async () => {
        const lookup = jest.fn(async () => Promise.reject(new Error('noBuiltInDictionary')));
        const handler = new TermDictionaryHandler(client(lookup));
        const request = {
            command: 'term-dictionary-lookup',
            cue: 'Hij ging.',
            span: { start: 4, end: 8 },
            language: 'de',
        };
        await expect(send(handler, request)).rejects.toThrow('noBuiltInDictionary');
        await expect(send(handler, { ...request, span: { start: -1, end: 2 } })).rejects.toThrow('builtInUnavailable');
        await expect(send(handler, { ...request, cue: 7 })).rejects.toThrow('builtInUnavailable');
        for (const context of [
            null,
            [],
            { before: 12 },
            { after: 'x'.repeat(513) },
            { beforePrevious: 'x'.repeat(513) },
            { afterNext: 12 },
        ]) {
            await expect(send(handler, { ...request, context })).rejects.toThrow('builtInUnavailable');
        }
        expect(lookup).toHaveBeenCalledTimes(1);
    });

    it('analyzes words, and rejects a malformed analyze request before the store', async () => {
        const analyses = [{ lemmas: ['gaan'], gloss: 'zich verplaatsen' }, { lemmas: [] }];
        const analyze = jest.fn(async () => analyses);
        const handler = new TermDictionaryHandler(client(jest.fn(), analyze));
        const request = { command: 'term-dictionary-analyze', words: ['ging', 'xyz'], language: 'nl' };
        expect(await send(handler, request)).toEqual(analyses);
        expect(analyze).toHaveBeenCalledWith({ words: ['ging', 'xyz'], language: 'nl' });
        await expect(send(handler, { ...request, words: 'ging' })).rejects.toThrow('builtInUnavailable');
        await expect(send(handler, { ...request, words: [1] })).rejects.toThrow('builtInUnavailable');
        await expect(send(handler, { ...request, words: ['a'.repeat(257)] })).rejects.toThrow('builtInUnavailable');
        await expect(send(handler, { ...request, words: Array(20_001).fill('a') })).rejects.toThrow(
            'builtInUnavailable'
        );
        expect(analyze).toHaveBeenCalledTimes(1);
    });
});
