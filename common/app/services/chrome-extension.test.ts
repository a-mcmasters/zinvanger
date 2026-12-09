import ChromeExtension from '@project/common/app/services/chrome-extension';
import { AppExtensionDictionaryStorage } from '@project/common/app/services/app-extension-dictionary-storage';
import splitVerbs from '@project/common/term-dictionary/fixtures/nl-split-verbs.json';

it('relays line analysis on 1.30 and leaves it unavailable on older extensions', async () => {
    const older = new ChromeExtension('1.29.0');
    const newer = new ChromeExtension('1.30.0');
    const post = jest.spyOn(window, 'postMessage').mockImplementation(({ message }) => {
        queueMicrotask(() =>
            window.dispatchEvent(
                new MessageEvent('message', {
                    source: window,
                    data: {
                        sender: 'asbplayer-extension-to-player',
                        message: { messageId: message.messageId, response: { result: [[]] } },
                    },
                })
            )
        );
    });
    try {
        const lines = [splitVerbs[0].sentence];
        expect(older.termDictionaries.analyzeLines).toBeUndefined();
        await expect(newer.termDictionaries.analyzeLines?.({ lines, language: 'nl' })).resolves.toEqual([[]]);
        expect(post).toHaveBeenCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ command: 'term-dictionary-analyze-lines', lines, language: 'nl' }),
            })
        );
    } finally {
        post.mockRestore();
        older.unbind();
        newer.unbind();
    }
});

it('uses whole-term analysis with an older extension and never waits on its phrase translation channel', async () => {
    const extension = new ChromeExtension('1.28.0');
    jest.spyOn(extension, 'supportsAppSentenceTranslation', 'get').mockReturnValue(true);
    let gloss: string | undefined = 'makes coffee';
    const post = jest.spyOn(window, 'postMessage').mockImplementation(({ message }) => {
        queueMicrotask(() =>
            window.dispatchEvent(
                new MessageEvent('message', {
                    source: window,
                    data: {
                        sender: 'asbplayer-extension-to-player',
                        message: { messageId: message.messageId, response: { result: [{ lemmas: [], gloss }] } },
                    },
                })
            )
        );
    });
    try {
        await expect(extension.requestPhraseTranslation({ kind: 'available' })).resolves.toBeUndefined();
        expect(post).not.toHaveBeenCalled();
        const request = {
            cue: 'Hij zet koffie.',
            span: { start: 4, end: 14 },
            language: 'nl',
            exact: true,
            context: { after: 'voor iedereen.' },
        };
        await expect(extension.termDictionaries.lookup(request)).resolves.toMatchObject({
            kind: 'found',
            candidates: [{ form: 'zet koffie', span: request.span, senses: [{ glosses: [gloss] }] }],
        });
        expect(post).toHaveBeenLastCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ command: 'term-dictionary-analyze', words: ['zet koffie'] }),
            })
        );
        gloss = undefined;
        await expect(extension.termDictionaries.lookup(request)).resolves.toEqual({ kind: 'miss', word: 'zet koffie' });
    } finally {
        post.mockRestore();
        extension.unbind();
    }
});

it('relays neighboring cues alongside the original word and offsets', async () => {
    const extension = new ChromeExtension('1.29.0');
    const request = {
        cue: '📞 Ze belt',
        span: { start: 6, end: 10 },
        language: 'nl',
        context: { after: 'haar broer', afterNext: 'op.' },
    };
    const post = jest.spyOn(window, 'postMessage').mockImplementation(({ message }) => {
        queueMicrotask(() =>
            window.dispatchEvent(
                new MessageEvent('message', {
                    source: window,
                    data: {
                        sender: 'asbplayer-extension-to-player',
                        message: { messageId: message.messageId, response: { result: { kind: 'miss', word: 'belt' } } },
                    },
                })
            )
        );
    });
    try {
        await expect(extension.termDictionaries.lookup(request)).resolves.toEqual({ kind: 'miss', word: 'belt' });
        expect(post).toHaveBeenCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ command: 'term-dictionary-lookup', ...request }),
            })
        );
    } finally {
        post.mockRestore();
        extension.unbind();
    }
});

it.each<[string, boolean, boolean]>([
    ['1.27.0', false, false],
    ['1.28.0', true, false],
    ['1.29.0', true, true],
])('gates word lookup settings for extension %s', (version, details, articles) => {
    const extension = new ChromeExtension(version);
    try {
        expect(extension.supportsBuiltInDictionaries).toBe(true);
        expect(extension.termDictionaries.supportsDictionaryDetails).toBe(details);
        expect(extension.termDictionaries.supportsDutchNounArticles).toBe(articles);
    } finally {
        extension.unbind();
    }
});

describe('i+1 extension compatibility', () => {
    it.each([
        ['1.25.9', false],
        ['1.26.0', true],
    ])('requests the cache source behind extension %s only when supported', async (version, supported) => {
        const extension = new ChromeExtension(version);
        try {
            const request = jest.spyOn(extension, 'dictionaryGetAnkiCacheSource').mockResolvedValue('source');
            const storage = new AppExtensionDictionaryStorage(extension);

            expect(extension.supportsIPlusOne).toBe(supported);
            await expect(storage.getAnkiCacheSource('Dutch', 0)).resolves.toBe(supported ? 'source' : undefined);
            expect(request).toHaveBeenCalledTimes(supported ? 1 : 0);
        } finally {
            extension.unbind();
        }
    });
});

describe('ChromeExtension.supportsSidePanel', () => {
    let displayMode: string;
    const created: ChromeExtension[] = [];

    beforeEach(() => {
        displayMode = 'browser';
        window.matchMedia = jest.fn((query: string) => ({
            matches: query === `(display-mode: ${displayMode})`,
        })) as unknown as typeof window.matchMedia;
    });

    afterEach(() => {
        created.splice(0).forEach((ext) => ext.unbind());
        delete (window as { matchMedia?: unknown }).matchMedia; // jsdom has no matchMedia of its own
    });

    // Feature flag stays true, as when installing the app moves the tab into an app window without a reload (#42)
    const extension = () => {
        const ext = new ChromeExtension('1.20.0', {}, undefined, { sidePanel: true });
        created.push(ext);
        return ext;
    };

    it('allows the side panel in a normal browser tab', () => {
        expect(extension().supportsSidePanel).toBe(true);
    });

    it('refuses it once the same page is in an installed-app window, including fullscreen', () => {
        const ext = extension();
        displayMode = 'standalone';
        expect(ext.supportsSidePanel).toBe(false);
        displayMode = 'fullscreen';
        expect(ext.supportsSidePanel).toBe(false);
    });

    it('refuses it when the display mode cannot be read', () => {
        delete (window as { matchMedia?: unknown }).matchMedia;
        expect(extension().supportsSidePanel).toBe(false);
    });
});
