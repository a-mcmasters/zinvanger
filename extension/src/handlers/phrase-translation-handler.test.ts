import project from '@project/common/project';
import type { PhraseTranslationMessage, PhraseTranslationRequest } from '@project/common';
import PhraseTranslationHandler from '@/handlers/phrase-translation-handler';

let mockFirefox = false;
let mockPersonal = false;
jest.mock('@/services/build-flags', () => ({
    get isFirefoxBuild() {
        return mockFirefox;
    },
    get isPersonalHostedTranslationBuild() {
        return mockPersonal;
    },
}));

const extensionUrl = (path: string) => `chrome-extension://asb${path}`;
const frame = { id: 'asb', url: extensionUrl('/living-subtitle.html?lang=nl') };
const hosted = {
    id: 'asb',
    url: project.urls.app + '?video=v',
    origin: new URL(project.urls.app).origin,
    tab: { url: project.urls.app } as Browser.tabs.Tab,
};
const query = { kind: 'available' } as const;
const phrase = { kind: 'translate', text: 'zet koffie', context: 'Hij zet koffie.' } as const;
const key = '00000000-0000-0000-0000-000000000000:fx';
const handler = new PhraseTranslationHandler();
const send = (
    request: PhraseTranslationRequest,
    sender: Browser.runtime.MessageSender,
    source = 'asbplayer-video-tab'
) =>
    new Promise<boolean | string | undefined>((resolve) => {
        const message: PhraseTranslationMessage = { command: 'phrase-translation', request };
        if (!handler.handle({ sender: source, message }, sender, resolve)) resolve(undefined);
    });

describe('phrase translation permissions', () => {
    let apiKey: string;
    let optedIn: boolean;
    const fetch = jest.fn();

    beforeEach(() => {
        mockFirefox = false;
        mockPersonal = false;
        apiKey = '';
        optedIn = false;
        fetch
            .mockReset()
            .mockResolvedValue({ ok: true, json: async () => ({ translations: [{ text: 'makes coffee' }] }) });
        Object.defineProperty(globalThis, 'browser', {
            configurable: true,
            value: {
                runtime: { id: 'asb', getURL: extensionUrl },
                storage: { local: { get: async () => ({ deeplApiKey: apiKey, webAppDeeplTranslation: optedIn }) } },
            },
        });
        Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetch });
    });

    it('lets the extension word card check availability without billing, then translate with separate context', async () => {
        await expect(send(query, frame)).resolves.toBe(false);
        apiKey = 'short';
        await expect(send(query, frame)).resolves.toBe(false);
        apiKey = key;
        await expect(send(query, frame)).resolves.toBe(true);
        expect(fetch).not.toHaveBeenCalled();
        await expect(send(phrase, frame)).resolves.toBe('makes coffee');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
            text: ['zet koffie'],
            context: phrase.context,
            target_lang: 'EN-US',
        });
        apiKey = '';
        await expect(send(phrase, frame)).resolves.toBeUndefined();
    });

    it('requires the personal Chromium build, hosted URL and current opt-in for web requests', async () => {
        apiKey = key;
        optedIn = true;
        await expect(send(query, hosted, 'asbplayerv2')).resolves.toBeUndefined();
        mockPersonal = true;
        await expect(send(query, hosted, 'asbplayerv2')).resolves.toBe(true);
        await expect(send({ ...phrase, context: 'Iedereen zet koffie.' }, hosted, 'asbplayerv2')).resolves.toBe(
            'makes coffee'
        );
        optedIn = false;
        await expect(send(query, hosted, 'asbplayerv2')).resolves.toBe(false);
        await expect(send(phrase, hosted, 'asbplayerv2')).resolves.toBeUndefined();
        optedIn = true;
        for (const sender of [
            { ...hosted, url: new URL('/other', project.urls.app).href },
            { ...hosted, tab: { url: 'https://other.invalid' } as Browser.tabs.Tab },
            { ...hosted, origin: 'null' },
        ]) {
            await expect(send(phrase, sender, 'asbplayerv2')).resolves.toBeUndefined();
        }
        mockFirefox = true;
        await expect(send(query, hosted, 'asbplayerv2')).resolves.toBeUndefined();
        await expect(send(phrase, frame)).resolves.toBeUndefined();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('rejects streaming pages, other frames, single words and text outside the cue', async () => {
        apiKey = key;
        for (const sender of [
            { id: 'asb', url: 'https://video.invalid/' },
            { ...frame, id: 'other' },
            { ...frame, url: extensionUrl('/anki-lookup.html') },
        ]) {
            await expect(send(phrase, sender)).resolves.toBeUndefined();
        }
        await expect(send({ ...phrase, text: 'koffie' }, frame)).resolves.toBeUndefined();
        await expect(send({ ...phrase, text: 'zet thee' }, frame)).resolves.toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });
});
