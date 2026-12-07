import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ThemeProvider } from '@mui/material/styles';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { PostMineAction, phraseTranslationSettingsChangedEvent } from '@project/common';
import type { IndexedSubtitleModel, RequestPhraseTranslation } from '@project/common';
import { ApplyStrategy, defaultSettings, getFullyKnownTokenStatus, SettingsProvider } from '@project/common/settings';
import { MockSettingsStorage } from '@project/common/settings/mock-settings-storage';
import { createTheme } from '@project/common/theme';
import { Yomitan } from '@project/common/yomitan';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { dutchDictionary } from '@project/common/term-dictionary/fixtures/client';
import en from '@project/common/locales/en.json';
import VideoPlayer from '@project/common/app/components/VideoPlayer';
import { MiningContext } from '@project/common/app/services/mining-context';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('@project/common/app/components/subtitles.css', () => ({}));
jest.mock('@project/common/living-subtitle/word-card-highlight.css', () => ({}));

/** The channel to the app window: records what the player sends and lets the test push subtitles. */
const channels: any[] = [];

jest.mock('@project/common/app/services/player-channel', () => ({
    __esModule: true,
    default: class {
        callbacks: { [name: string]: (...args: any[]) => void } = {};
        copy = jest.fn();
        tokensWereModified = jest.fn();
        constructor() {
            channels.push(this);
            return new Proxy(this, {
                get: (target: any, name: string) => {
                    if (name in target) return target[name];
                    if (name.startsWith('on')) {
                        return (callback: any) => {
                            target.callbacks[name] = callback;
                            return () => {};
                        };
                    }
                    return () => {};
                },
            });
        }
    },
}));

const cue: IndexedSubtitleModel = {
    text: 'Hij zet koffie.',
    start: 0,
    end: 5000,
    originalStart: 0,
    originalEnd: 5000,
    track: 0,
    index: 0,
};

const builtInDutchSettings: typeof defaultSettings = {
    ...defaultSettings,
    dictionaryTracks: defaultSettings.dictionaryTracks.map((track) => ({
        ...track,
        dictionaryProvider: 'builtIn',
        dictionaryLanguage: 'nl',
    })),
};

const dictionaryProvider = {
    saveRecordLocalBulk: jest.fn(async (_profile: string | undefined, inputs: { token: string }[]) => ({
        savedTokens: inputs.map(({ token }) => [token]),
        deletedTokens: [],
    })),
};

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

beforeAll(async () => {
    Object.defineProperty(screen, 'orientation', { value: { addEventListener() {}, removeEventListener() {} } });
    jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } } });
});

describe('VideoPlayer', () => {
    let root: Root;
    let container: HTMLDivElement;
    let settingsProvider: SettingsProvider;

    const mockMissingYomitanEntry = () => {
        jest.mocked(Yomitan.prototype.gloss).mockResolvedValue(null);
        jest.mocked(Yomitan.prototype.lemmatize).mockResolvedValue([]);
    };

    beforeEach(async () => {
        settingsProvider = new SettingsProvider(new MockSettingsStorage());
        await settingsProvider.addProfile('Dutch');
        await settingsProvider.addProfile('Other');
        await settingsProvider.setActiveProfile('Dutch');
        dictionaryProvider.saveRecordLocalBulk.mockClear();
        channels.length = 0;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        jest.spyOn(Yomitan.prototype, 'gloss').mockImplementation(async (word) => `meaning of ${word}`);
        jest.spyOn(Yomitan.prototype, 'lemmatize').mockResolvedValue(['zetten']);
    });

    afterEach(() => {
        act(() => root.unmount());
        window.getSelection()?.removeAllRanges();
        container.remove();
        delete (document as any).caretPositionFromPoint;
    });

    const renderPlayer = async (
        cues = [cue],
        settings = defaultSettings,
        termDictionaries?: TermDictionaryClient,
        requestPhraseTranslation?: RequestPhraseTranslation
    ) => {
        const onAnkiDialogRequest = jest.fn();
        await act(async () =>
            root.render(
                <ThemeProvider theme={createTheme('dark')}>
                    <VideoPlayer
                        settings={settings}
                        settingsProvider={settingsProvider}
                        dictionaryProvider={dictionaryProvider as any}
                        termDictionaries={termDictionaries}
                        profile="Dutch"
                        extension={
                            {
                                supportsAppIntegration: false,
                                supportsAppPhraseTranslation: !!requestPhraseTranslation,
                                requestPhraseTranslation,
                            } as any
                        }
                        supportsDictionaryPlayback={false}
                        videoFile="blob:video"
                        channel="channel"
                        popOut={false}
                        miningContext={new MiningContext()}
                        ankiDialogOpen={false}
                        onAnkiDialogRequest={onAnkiDialogRequest}
                        onSettingsChanged={() => {}}
                        onAnkiDialogRewind={() => {}}
                        onError={() => {}}
                    />
                </ThemeProvider>
            )
        );
        const channel = channels[0];
        await act(async () => channel.callbacks.onReady(10, 'video.mp4'));
        await act(async () => channel.callbacks.onSubtitles(cues, ['subs.srt', 'translation.srt']));
        await flush();
        const subtitle = container.querySelector<HTMLElement>('[data-asb-subtitle-index="0"]')!;
        expect(subtitle).not.toBeNull();
        return { channel, subtitle, onAnkiDialogRequest };
    };

    const shortcutSettings = (clickToMineDefaultAction = defaultSettings.clickToMineDefaultAction) => ({
        ...defaultSettings,
        clickToMineDefaultAction,
        keyBindSet: {
            ...defaultSettings.keyBindSet,
            copySubtitle: { keys: 'ctrl+shift+z' },
            ankiExport: { keys: 'ctrl+shift+x' },
            updateLastCard: { keys: 'ctrl+shift+u' },
            exportCard: { keys: 'ctrl+shift+e' },
        },
    });

    const pressCtrlShift = async (key: string) => {
        const keyCode = key.toUpperCase().charCodeAt(0);
        await act(async () => {
            document.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key,
                    keyCode,
                    which: keyCode,
                    ctrlKey: true,
                    shiftKey: true,
                    bubbles: true,
                })
            );
            document.dispatchEvent(
                new KeyboardEvent('keyup', {
                    key,
                    keyCode,
                    which: keyCode,
                    ctrlKey: true,
                    shiftKey: true,
                    bubbles: true,
                })
            );
        });
        await flush();
    };

    /** A click on the on-video subtitle at a text offset (jsdom has no layout to hit-test). */
    const clickAt = async (target: HTMLElement, node: Node, offset: number, shiftKey = false) => {
        (document as any).caretPositionFromPoint = () => ({ offsetNode: node, offset });
        await act(async () => target.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, shiftKey })));
        await flush();
    };

    const cardButton = (label: string) =>
        [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
            (button) => button.textContent === label
        );

    it('mines a reverse drag as full words while preserving the original native selection', async () => {
        const line = { ...cue, text: 'Hij zet,  <i>koffie</i>.' };
        const { channel, subtitle } = await renderPlayer([line]);
        const start = subtitle.firstChild!;
        const end = subtitle.querySelector('i')!.firstChild!;
        const selection = window.getSelection()!;
        selection.setBaseAndExtent(end, 3, start, 5);
        const copied = selection.toString();
        await act(async () => subtitle.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
        await flush();
        expect(copied).toBe('et,  kof');
        expect(selection.toString()).toBe(copied);
        expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('zet,  koffie');
        expect(cardButton('Translate in context')).toBeUndefined();
        await act(async () => cardButton('Mine')!.click());
        expect(channel.copy.mock.calls[0].slice(0, 3)).toEqual([
            expect.objectContaining({ text: line.text }),
            [expect.objectContaining({ text: line.text })],
            expect.objectContaining({ word: 'zet,  koffie', definition: 'meaning of zet, koffie' }),
        ]);
    });

    it('offers translation only after an exact phrase miss and mines the translation as plain text', async () => {
        const translate = jest.fn<RequestPhraseTranslation>(async (request) =>
            request.kind === 'available' ? true : '<steam> & coffee'
        );
        const line = { ...cue, text: '<i>Hij</i> zet koffie.' };
        const { channel, subtitle } = await renderPlayer([line], defaultSettings, undefined, translate);
        const node = subtitle.lastChild!;
        mockMissingYomitanEntry();
        await clickAt(subtitle, node, 8);
        expect(cardButton('Translate in context')).toBeUndefined();
        expect(translate).not.toHaveBeenCalled();
        await clickAt(subtitle, node, 2, true);
        expect(translate.mock.calls).toEqual([[{ kind: 'available' }]]);
        expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('zet koffie');
        translate.mockResolvedValueOnce(false);
        await act(async () => window.dispatchEvent(new Event(phraseTranslationSettingsChangedEvent)));
        expect(cardButton('Translate in context')).toBeUndefined();
        await act(async () => window.dispatchEvent(new Event(phraseTranslationSettingsChangedEvent)));
        await act(async () => cardButton('Translate in context')!.click());
        expect(translate).toHaveBeenLastCalledWith({ kind: 'translate', text: 'zet koffie', context: cue.text });
        await act(async () => cardButton('Mine')!.click());
        expect(channel.copy.mock.calls[0][0].text).toBe(line.text);
        expect(channel.copy.mock.calls[0][2]).toMatchObject({
            word: 'zet koffie',
            definition: '&lt;steam&gt; &amp; coffee',
        });
    });

    it('keeps a dictionary error distinct from a miss and mines a miss without a translation key', async () => {
        const translate = jest.fn<RequestPhraseTranslation>(async () => false);
        const { channel, subtitle } = await renderPlayer([cue], defaultSettings, undefined, translate);
        const node = subtitle.firstChild!;
        await clickAt(subtitle, node, 5);
        await clickAt(subtitle, node, 11, true);
        expect(cardButton('Translate in context')).toBeUndefined();
        expect(translate).not.toHaveBeenCalled();
        jest.mocked(Yomitan.prototype.gloss).mockRejectedValueOnce(new Error('offline'));
        await clickAt(subtitle, node, 11, true);
        expect(cardButton('Retry')).toBeDefined();
        expect(translate).not.toHaveBeenCalled();
        mockMissingYomitanEntry();
        await act(async () => cardButton('Retry')!.click());
        expect(translate.mock.calls).toEqual([[{ kind: 'available' }]]);
        expect(cardButton('Translate in context')).toBeUndefined();
        await act(async () => cardButton('Mine')!.click());
        expect(channel.copy.mock.calls[0][2].word).toBe('zet koffie');
        expect(channel.copy.mock.calls[0][2].definition).toBeUndefined();
    });

    it('keeps a phrase mineable when the whole subtitle exceeds the hosted translation limit', async () => {
        const line = { ...cue, text: cue.text + 'a'.repeat(4000) };
        const translate = jest.fn<RequestPhraseTranslation>(async () => true);
        const { channel, subtitle } = await renderPlayer([line], defaultSettings, undefined, translate);
        mockMissingYomitanEntry();
        await clickAt(subtitle, subtitle.firstChild!, 5);
        await clickAt(subtitle, subtitle.firstChild!, 11, true);
        expect(cardButton('Translate in context')).toBeUndefined();
        expect(translate).not.toHaveBeenCalled();
        await act(async () => cardButton('Mine')!.click());
        expect(channel.copy.mock.calls[0][2].word).toBe('zet koffie');
    });

    it('allows translation retries and drops a previous phrase answer after a new selection', async () => {
        let finish!: (text: string) => void;
        const translate = jest
            .fn<RequestPhraseTranslation>()
            .mockResolvedValueOnce(true)
            .mockRejectedValueOnce(new Error('offline'))
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            )
            .mockResolvedValue(true);
        const { channel, subtitle } = await renderPlayer([cue], defaultSettings, undefined, translate);
        const node = subtitle.firstChild!;
        mockMissingYomitanEntry();
        await clickAt(subtitle, node, 5);
        await clickAt(subtitle, node, 11, true);
        await act(async () => cardButton('Translate in context')!.click());
        expect(cardButton('Mine')?.disabled).toBe(false);
        expect(container.textContent).toContain('Translation failed');
        await act(async () => cardButton('Translate in context')!.click());
        await clickAt(subtitle, node, 1, true);
        await act(async () => finish('stale meaning'));
        expect(container.textContent).not.toContain('stale meaning');
        await act(async () => cardButton('Mine')!.click());
        expect(channel.copy.mock.calls[0][2].word).toBe('Hij zet');
        expect(channel.copy.mock.calls[0][2].definition).toBeUndefined();
    });

    it('clicking a word in the on-video subtitle opens its word card, and Mine mines it with that word', async () => {
        const translation = { ...cue, text: 'He makes coffee.', track: 1, index: 1 };
        const { channel, subtitle } = await renderPlayer([cue, translation], {
            ...defaultSettings,
            includeDutchArticleInAnkiWord: true,
        });

        await clickAt(subtitle, subtitle.firstChild!, 5); // inside "zet"

        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="zet"]');
        expect(card).not.toBeNull();
        expect(card!.textContent).toContain('meaning of zet');
        const mine = [...card!.querySelectorAll('button')].find((button) => button.textContent === 'Mine')!;
        expect(mine).toBeDefined();

        await act(async () => mine.click());
        await flush();

        expect(channel.copy).toHaveBeenCalledTimes(1);
        const [minedSubtitle, surroundingSubtitles, cardTextFieldValues] = channel.copy.mock.calls[0];
        expect(minedSubtitle).toMatchObject({ text: cue.text, start: cue.start, end: cue.end });
        expect(surroundingSubtitles).toEqual([cue]);
        expect(cardTextFieldValues).toMatchObject({ word: 'zet', definition: 'meaning of zet' });
    });

    it('opens opbellen on either side of a subtitle break and mines the clicked word and cue', async () => {
        const dictionary = dutchDictionary([
            ['belt', '', '', '', 0, [['bellen', ['v']]], 0, ''],
            ['bellen', '', 'v', '', 0, ['to ring'], 0, ''],
            ['belt op', '', '', '', 0, [['opbellen', ['v']]], 0, ''],
            ['opbellen', '', 'v', '', 0, ['to call by phone'], 0, ''],
        ]);
        const first = { ...cue, text: '📞 Ze belt haar broer' };
        const translation = { ...cue, text: 'She calls her brother.', index: 1, track: 1 };
        const next = { ...cue, text: 'op', index: 2, originalStart: 5000, originalEnd: 7000, start: 5000, end: 7000 };
        const third = {
            ...cue,
            text: 'Ze is thuis.',
            index: 3,
            originalStart: 7100,
            originalEnd: 8000,
            start: 7100,
            end: 8000,
        };
        const { channel, subtitle } = await renderPlayer(
            [first, translation, next, third],
            builtInDutchSettings,
            dictionary
        );
        const openAndMine = async (element: HTMLElement, line: IndexedSubtitleModel, word: string) => {
            await clickAt(element, element.firstChild!, line.text.indexOf(word) + 1);
            const card = container.querySelector('[role="dialog"]')!;
            expect(card.getAttribute('aria-label')).toBe(word);
            expect(card.querySelector('strong')?.textContent).toContain('opbellen');
            await act(async () => cardButton('Mine')!.click());
            const [mined, surrounding, fields] = channel.copy.mock.lastCall;
            expect(mined.text).toBe(line.text);
            expect(surrounding).toEqual([mined]);
            expect(fields).toEqual({ word, definition: '<i>opbellen</i><br>to call by phone' });
        };
        await openAndMine(subtitle, first, 'belt');
        await act(async () => {
            const video = container.querySelector('video')!;
            video.currentTime = 5.1;
            video.dispatchEvent(new Event('seeking'));
            video.dispatchEvent(new Event('seeked'));
        });
        await openAndMine(container.querySelector<HTMLElement>('[data-asb-subtitle-index="2"]')!, next, 'op');
    });

    it.each<[boolean, string]>([
        [false, 'Huizen'],
        [true, 'het huis'],
    ])('shows het huis and mines the expected spelling with Dutch articles set to %s', async (enabled, word) => {
        const dictionary = dutchDictionary([
            ['huizen', '', '', '', 0, [['huis', ['plural']]], 0, ''],
            ['huis', '', 'n neut', '', 0, ['house'], 0, ''],
        ]);
        const sentence = { ...cue, text: 'Huizen staan hier.' };
        const { channel, subtitle } = await renderPlayer(
            [sentence],
            { ...builtInDutchSettings, includeDutchArticleInAnkiWord: enabled },
            dictionary
        );
        await clickAt(subtitle, subtitle.firstChild!, 1);
        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Huizen"]')!;
        expect(card.querySelector('strong')?.textContent).toContain('het huis');

        const buttons = [...card.querySelectorAll('button')];
        await act(async () => buttons.find((button) => button.textContent === 'Known')!.click());
        await flush();
        expect(channel.tokensWereModified).toHaveBeenCalledWith(['Huizen', 'huis']);
        await act(async () => buttons.find((button) => button.textContent === 'Mine')!.click());
        await flush();
        const [mined, , fields] = channel.copy.mock.calls[0];
        expect(mined.text).toBe(sentence.text);
        expect(fields).toEqual({ word, definition: '<i>huis</i><br>house' });
    });

    it('clicking the second word of an i+1 phrase opens and mines the whole phrase', async () => {
        const { channel, subtitle } = await renderPlayer([{ ...cue, text: 'En ik ga voor een...' }]);
        subtitle.innerHTML = 'En ik <span data-asb-i-plus-one data-asb-token-start="6">ga voor</span> een...';
        const phrase = subtitle.querySelector<HTMLElement>('[data-asb-i-plus-one]')!;
        await clickAt(phrase, phrase.firstChild!, 5);

        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="ga voor"]');
        expect(card?.textContent).toContain('meaning of ga voor');
        const mine = [...card!.querySelectorAll('button')].find((button) => button.textContent === 'Mine')!;
        await act(async () => mine.click());
        await flush();
        expect(channel.copy.mock.calls[0][2]).toMatchObject({ word: 'ga voor', definition: 'meaning of ga voor' });
    });

    it.each(['Rode  kaart', 'RODE KAART'])(
        'shows and saves the selected %s with Dutch article export on',
        async (phrase) => {
            const dictionary = dutchDictionary([['rode kaart', '', 'n fem', '', 0, ['red card'], 0, '']]);
            const sentence = { ...cue, text: `${phrase} voor hem.` };
            const { channel, subtitle } = await renderPlayer(
                [sentence],
                { ...builtInDutchSettings, includeDutchArticleInAnkiWord: true },
                dictionary
            );
            await clickAt(subtitle, subtitle.firstChild!, 7);
            await clickAt(subtitle, subtitle.firstChild!, 2, true);
            const card = container.querySelector('[role="dialog"]')!;
            expect(card.getAttribute('aria-label')).toBe(phrase);
            expect(card.querySelector('strong')?.textContent).toBe(`${phrase} → de rode kaart`);
            await act(async () => cardButton('Mine')!.click());
            expect(channel.copy.mock.calls[0][0].text).toBe(sentence.text);
            expect(channel.copy.mock.calls[0][2]).toEqual({ word: phrase, definition: 'red card' });
        }
    );

    it('Known saves the clicked word to the active profile and asks the app to refresh its annotations', async () => {
        const { channel, subtitle } = await renderPlayer();
        await clickAt(subtitle, subtitle.firstChild!, 5);
        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="zet"]')!;
        const known = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Known')!;

        await act(async () => known.click());
        await flush();

        expect(dictionaryProvider.saveRecordLocalBulk).toHaveBeenCalledWith(
            'Dutch',
            [{ token: 'zet', status: getFullyKnownTokenStatus(), lemmas: ['zetten'], states: [] }],
            ApplyStrategy.ADD
        );
        expect(channel.tokensWereModified).toHaveBeenCalledWith(['zet', 'zetten']);
        expect(card.textContent).toContain('✓ Marked known');
        expect(card.textContent).toContain('Mine');
    });

    it('drops a pending Known confirmation after the profile changes in storage', async () => {
        const { channel, subtitle } = await renderPlayer();
        await clickAt(subtitle, subtitle.firstChild!, 5);
        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="zet"]')!;
        const known = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Known')!;
        let complete!: (result: { savedTokens: string[][]; deletedTokens: never[] }) => void;
        dictionaryProvider.saveRecordLocalBulk.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    complete = resolve;
                })
        );

        await act(async () => known.click());
        expect(dictionaryProvider.saveRecordLocalBulk).toHaveBeenCalledWith(
            'Dutch',
            expect.any(Array),
            ApplyStrategy.ADD
        );
        await act(async () => {
            await settingsProvider.setActiveProfile('Other');
            complete({ savedTokens: [['zet']], deletedTokens: [] });
        });

        expect(container.contains(card)).toBe(false);
        expect(channel.tokensWereModified).not.toHaveBeenCalled();
    });

    it('lets the app report the outcome of a direct export', async () => {
        const { channel, subtitle } = await renderPlayer([cue], {
            ...defaultSettings,
            clickToMineDefaultAction: PostMineAction.exportCard,
        });
        await clickAt(subtitle, subtitle.firstChild!, 5);
        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="zet"]')!;
        const mine = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Mine')!;

        await act(async () => mine.click());

        expect(channel.copy).toHaveBeenCalledTimes(1);
        expect(container.contains(card)).toBe(false);
    });

    it('mines the displayed position of a paused video even before the subtitle clock catches up', async () => {
        const { channel, subtitle } = await renderPlayer();
        await clickAt(subtitle, subtitle.firstChild!, 5);
        const video = container.querySelector('video')!;
        expect(video.paused).toBe(true);
        video.currentTime = 2.75;
        const card = container.querySelector<HTMLElement>('[role="dialog"][aria-label="zet"]')!;
        const mine = [...card.querySelectorAll('button')].find((button) => button.textContent === 'Mine')!;

        await act(async () => mine.click());

        expect(channel.copy.mock.calls[0][4]).toBe(2750);
    });

    it('opens the decoded word after a subtitle line break', async () => {
        const { subtitle } = await renderPlayer([{ ...cue, text: 'Drie<br>auto&#39;s' }]);

        await clickAt(subtitle, subtitle.lastChild!, 2);

        expect(container.querySelector(`[role="dialog"][aria-label="auto's"]`)).not.toBeNull();
    });

    it('dismisses the word card when seeking within the same cue', async () => {
        const { subtitle } = await renderPlayer();

        await clickAt(subtitle, subtitle.firstChild!, 5);
        expect(container.querySelector('[role="dialog"][aria-label="zet"]')).not.toBeNull();

        await act(async () => container.querySelector('video')!.dispatchEvent(new Event('seeking')));

        expect(container.querySelector('[role="dialog"][aria-label="zet"]')).toBeNull();
    });

    it.each([
        {
            name: 'exportCard',
            key: 'e',
            defaultAction: PostMineAction.showAnkiDialog,
            channelAction: PostMineAction.exportCard,
            opensDialog: false,
        },
        {
            name: 'updateLastCard',
            key: 'u',
            defaultAction: PostMineAction.showAnkiDialog,
            channelAction: PostMineAction.updateLastCard,
            opensDialog: false,
        },
        {
            name: 'copySubtitle',
            key: 'z',
            defaultAction: PostMineAction.showAnkiDialog,
            channelAction: PostMineAction.none,
            opensDialog: false,
        },
        {
            name: 'ankiExport',
            key: 'x',
            defaultAction: PostMineAction.exportCard,
            channelAction: PostMineAction.none,
            opensDialog: true,
        },
    ])(
        'mine shortcut ($name) mines the picked word with its own post-mine action',
        async ({ key, defaultAction, channelAction, opensDialog }) => {
            const { channel, subtitle, onAnkiDialogRequest } = await renderPlayer(
                [cue],
                shortcutSettings(defaultAction)
            );
            await clickAt(subtitle, subtitle.firstChild!, 5);
            expect(container.querySelector('[role="dialog"][aria-label="zet"]')).not.toBeNull();

            await pressCtrlShift(key);

            expect(channel.copy).toHaveBeenCalledTimes(1);
            const [minedSubtitle, surroundingSubtitles, cardTextFieldValues, , , postMineAction] =
                channel.copy.mock.calls[0];
            expect(minedSubtitle).toMatchObject({ text: cue.text, start: cue.start, end: cue.end });
            expect(surroundingSubtitles).toEqual([cue]);
            expect(cardTextFieldValues).toMatchObject({ word: 'zet', definition: 'meaning of zet' });
            expect(postMineAction).toBe(channelAction);
            if (opensDialog) {
                expect(onAnkiDialogRequest).toHaveBeenCalledTimes(1);
                expect(onAnkiDialogRequest.mock.calls[0][7]).toMatchObject({
                    word: 'zet',
                    definition: 'meaning of zet',
                });
            } else {
                expect(onAnkiDialogRequest).not.toHaveBeenCalled();
            }
            expect(container.querySelector('[role="dialog"][aria-label="zet"]')).toBeNull();
        }
    );

    it('mine shortcut waits for a pending meaning before mining the picked word', async () => {
        let resolveGloss!: (gloss: string) => void;
        jest.spyOn(Yomitan.prototype, 'gloss').mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveGloss = resolve;
                })
        );
        const { channel, subtitle } = await renderPlayer([cue], shortcutSettings(PostMineAction.showAnkiDialog));

        await clickAt(subtitle, subtitle.firstChild!, 5);
        await pressCtrlShift('e');
        expect(channel.copy).not.toHaveBeenCalled();

        await act(async () => resolveGloss('puts'));
        await flush();

        expect(channel.copy).toHaveBeenCalledTimes(1);
        expect(channel.copy.mock.calls[0][2]).toMatchObject({ word: 'zet', definition: 'puts' });
        expect(channel.copy.mock.calls[0][5]).toBe(PostMineAction.exportCard);
    });

    it('mine shortcut without a word card mines the current subtitle with no word', async () => {
        const { channel } = await renderPlayer([cue], shortcutSettings(PostMineAction.showAnkiDialog));

        await pressCtrlShift('e');

        expect(channel.copy).toHaveBeenCalledTimes(1);
        const [minedSubtitle, , cardTextFieldValues, , , postMineAction] = channel.copy.mock.calls[0];
        expect(minedSubtitle).toMatchObject({ text: cue.text, start: cue.start, end: cue.end });
        expect(cardTextFieldValues).toEqual({});
        expect(postMineAction).toBe(PostMineAction.exportCard);
    });

    it('forwarded bare channel copy uses the word card, while an explicit subtitle copy bypasses it', async () => {
        const { channel, subtitle } = await renderPlayer([cue], shortcutSettings(PostMineAction.showAnkiDialog));
        await clickAt(subtitle, subtitle.firstChild!, 5);

        const explicitCue: IndexedSubtitleModel = {
            ...cue,
            text: 'Andere zin.',
            start: 6000,
            end: 9000,
            originalStart: 6000,
            originalEnd: 9000,
            index: 1,
        };
        await act(async () =>
            channel.callbacks.onCopy(PostMineAction.exportCard, explicitCue, [explicitCue], { word: 'andere' })
        );
        await flush();

        expect(channel.copy).toHaveBeenCalledTimes(1);
        expect(channel.copy.mock.calls[0][0]).toMatchObject({ text: 'Andere zin.' });
        expect(channel.copy.mock.calls[0][2]).toEqual({ word: 'andere' });
        expect(container.querySelector('[role="dialog"][aria-label="zet"]')).not.toBeNull();

        await act(async () =>
            channel.callbacks.onCopy(PostMineAction.exportCard, undefined, undefined, { word: 'andere' })
        );
        await flush();

        expect(channel.copy).toHaveBeenCalledTimes(2);
        expect(channel.copy.mock.calls[1][0]).toMatchObject({ text: cue.text });
        expect(channel.copy.mock.calls[1][2]).toEqual({ word: 'andere' });
        expect(container.querySelector('[role="dialog"][aria-label="zet"]')).not.toBeNull();

        await act(async () =>
            channel.callbacks.onCopy(PostMineAction.exportCard, undefined, undefined, {
                text: undefined,
                word: undefined,
                definition: undefined,
                customFieldValues: undefined,
            })
        );
        await flush();

        expect(channel.copy).toHaveBeenCalledTimes(3);
        expect(channel.copy.mock.calls[2][0]).toMatchObject({ text: cue.text });
        expect(channel.copy.mock.calls[2][2]).toMatchObject({ word: 'zet', definition: 'meaning of zet' });
        expect(channel.copy.mock.calls[2][5]).toBe(PostMineAction.exportCard);
    });
});
