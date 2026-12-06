import type { Command, Fetcher, HttpPostMessage } from '@project/common';
import { ANKI_CONNECT_ACTIONS, Anki } from '@project/common/anki';
import { defaultSettings } from '@project/common/settings';
import HttpPostHandler from '@/handlers/video/http-post-handler';

const run = (body: unknown, sender = 'asbplayer-popup') =>
    new Promise<any>((resolve) => {
        const command: Command<HttpPostMessage> = {
            sender,
            message: { command: 'http-post', messageId: 'test-id', url: 'http://anki', body },
        };
        new HttpPostHandler().handle(command, {}, resolve);
    });

describe('HttpPostHandler', () => {
    const originalFetch = globalThis.fetch;
    let fetchMock: jest.Mock;

    beforeEach(() => {
        fetchMock = jest.fn().mockResolvedValue({ json: async () => ({ result: 1, error: null }) });
        (globalThis as any).fetch = fetchMock;
    });

    afterEach(() => {
        (globalThis as any).fetch = originalFetch;
    });

    it.each(ANKI_CONNECT_ACTIONS)('allows AnkiConnect action %s', async (action) => {
        await expect(run({ version: 6, action, params: {}, key: 'test-key' })).resolves.toEqual({
            result: 1,
            error: null,
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).action).toBe(action);
    });

    it('forwards requests shaped by Anki._executeAction', async () => {
        fetchMock.mockResolvedValue({ json: async () => ({ result: ['Dutch'], error: null }) });
        const fetcher: Fetcher = { fetch: (_url, body) => run(body, 'asbplayer-video') };
        const anki = new Anki(
            { ...defaultSettings, ankiConnectUrl: 'http://anki', ankiConnectApiKey: 'secret' },
            fetcher
        );

        await expect(anki.deckNames()).resolves.toEqual(['Dutch']);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            action: 'deckNames',
            version: 6,
            key: 'secret',
        });
    });

    it('rejects an action that is not allow-listed', async () => {
        await expect(run({ version: 6, action: 'deleteDecks', params: {} })).resolves.toEqual({
            error: 'Invalid request',
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects bodies with disallowed keys or a non-numeric version', async () => {
        await expect(run({ version: 6, action: 'version', unexpected: true })).resolves.toEqual({
            error: 'Invalid request',
        });
        await expect(run({ version: '6', action: 'version' })).resolves.toEqual({
            error: 'Invalid request',
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
