import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, jest } from '@jest/globals';
import { ThemeProvider } from '@mui/material/styles';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { Anki, exportCard } from '@project/common/anki';
import AnkiSettingsTab from '@project/common/components/AnkiSettingsTab';
import ChromeExtension from '@project/common/app/services/chrome-extension';
import { TutorialStep } from '@project/common/components/settings-model';
import en from '@project/common/locales/en.json';
import { SettingsProvider } from '@project/common/settings';
import { MockSettingsStorage } from '@project/common/settings/mock-settings-storage';
import { createTheme } from '@project/common/theme';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('maps a note type field to the picture on a newly exported card', async () => {
    const settingsProvider = new SettingsProvider(new MockSettingsStorage());
    await settingsProvider.set({ deck: 'Dutch', noteType: 'Mined sentence', sentenceField: 'Sentence' });
    const settings = await settingsProvider.getAll();
    const fetcher = {
        fetch: jest.fn(async (_url: string, { action }: { action: string }) => ({
            result: action === 'modelFieldNames' ? ['Sentence', 'Picture'] : 123,
            error: null,
        })),
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiSettingsTab
                            settings={settings}
                            anki={new Anki(settings, fetcher)}
                            onSettingChanged={(key, value) => settingsProvider.set({ [key]: value })}
                            tutorialStep={TutorialStep.done}
                            onTutorialStepChanged={() => {}}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );

        const imageLabel = Array.from(container.querySelectorAll('label')).find(
            (label) => label.textContent === en.settings.imageField
        );
        expect(imageLabel).toBeDefined();
        const menuButton = imageLabel!.parentElement!.querySelector('button')!;
        menuButton.getBoundingClientRect = () => new DOMRect(10, 10, 20, 20);
        await act(async () => menuButton.click());
        const pictureOption = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]')).find(
            (option) => option.textContent === 'Picture'
        );
        expect(pictureOption).toBeDefined();
        await act(async () => pictureOption!.click());
    } finally {
        act(() => root.unmount());
        container.remove();
    }

    const base64 = 'UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/u3O3+HKn07O7/5Bjt57ed2AAAA=';
    const noteId = await exportCard(
        {
            subtitle: { text: 'Ik zie een foto.', start: 0, end: 1000, originalStart: 0, originalEnd: 1000, track: 0 },
            subtitleFileName: 'episode.srt',
            surroundingSubtitles: [],
            image: { base64, extension: 'webp' },
            mediaTimestamp: 0,
        },
        await settingsProvider.getAll(),
        'default',
        fetcher
    );

    expect(noteId).toBe(123);
    expect(fetcher.fetch).toHaveBeenLastCalledWith(
        settings.ankiConnectUrl,
        expect.objectContaining({
            action: 'addNote',
            params: {
                note: expect.objectContaining({
                    picture: expect.objectContaining({ data: base64, fields: ['Picture'] }),
                }),
            },
        })
    );
});

it('edits the known-word decks on the main track only, keeping its other settings', async () => {
    const settingsProvider = new SettingsProvider(new MockSettingsStorage());
    const initial = await settingsProvider.getAll();
    const [main, ...others] = initial.dictionaryTracks;
    await settingsProvider.set({
        dictionaryTracks: [
            { ...main, dictionaryAnkiDecks: ['Dutch'], dictionaryYomitanUrl: 'http://yomitan' },
            ...others,
        ],
    });
    const settings = await settingsProvider.getAll();
    const onSettingChanged = jest.fn(async () => {});
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiSettingsTab
                            settings={settings}
                            anki={new Anki(settings, { fetch: jest.fn(async () => ({ result: [], error: null })) })}
                            onSettingChanged={onSettingChanged}
                            tutorialStep={TutorialStep.done}
                            onTutorialStepChanged={() => {}}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );
        const removeDutch = container.querySelector('.MuiChip-deleteIcon')!;
        await act(async () => removeDutch.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    } finally {
        act(() => root.unmount());
        container.remove();
    }

    expect(onSettingChanged).toHaveBeenCalledWith('dictionaryTracks', [
        { ...settings.dictionaryTracks[0], dictionaryAnkiDecks: [] },
        settings.dictionaryTracks[1],
        settings.dictionaryTracks[2],
    ]);
});

it('keeps Anki connected when fetching the word-field choices fails', async () => {
    jest.useFakeTimers();
    const settings = await new SettingsProvider(new MockSettingsStorage()).getAll();
    const fetcher = {
        fetch: jest.fn(async (_url: string, { action }: { action: string }) =>
            action === 'modelFieldNames'
                ? { result: null, error: 'note type unavailable' }
                : { result: { version: 6, deckNames: ['Dutch'], modelNames: ['Basic'] }[action] ?? null, error: null }
        ),
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiSettingsTab
                            settings={settings}
                            anki={new Anki(settings, fetcher)}
                            onSettingChanged={jest.fn(async () => {})}
                            tutorialStep={TutorialStep.done}
                            onTutorialStepChanged={() => {}}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );
        await act(async () => {
            await jest.advanceTimersByTimeAsync(1000);
        });

        expect(fetcher.fetch).toHaveBeenCalledWith(
            settings.ankiConnectUrl,
            expect.objectContaining({ action: 'modelFieldNames' })
        );
        expect(container.textContent).not.toContain('note type unavailable');
    } finally {
        act(() => root.unmount());
        container.remove();
        jest.useRealTimers();
    }
});

it.each([
    ['1.25.9', false],
    ['1.26.0', true],
])('gates both known-word source controls behind extension %s', async (version, supported) => {
    const extension = new ChromeExtension(version);
    const settings = await new SettingsProvider(new MockSettingsStorage()).getAll();
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiSettingsTab
                            settings={settings}
                            anki={new Anki(settings, { fetch: jest.fn(async () => ({ result: [], error: null })) })}
                            onSettingChanged={jest.fn(async () => {})}
                            tutorialStep={TutorialStep.done}
                            onTutorialStepChanged={() => {}}
                            knownWordsSupported={extension.supportsIPlusOne}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );

        for (const labelText of [en.settings.knownWordDecks, en.settings.knownWordFields]) {
            const label = [...container.querySelectorAll('label')].find((label) => label.textContent === labelText);
            expect(label).toBeDefined();
            const input = label?.parentElement?.querySelector<HTMLInputElement>('input[role="combobox"]');
            expect(input?.disabled).toBe(!supported);
        }
        if (!supported) expect(container.textContent).toContain(en.settings.knownWordsNeedExtensionUpdate);
    } finally {
        act(() => root.unmount());
        container.remove();
        extension.unbind();
    }
});

it('maps the source, URL and tags that Open in Anki sends', async () => {
    const settingsProvider = new SettingsProvider(new MockSettingsStorage());
    await settingsProvider.set({ deck: 'Dutch', noteType: 'Mined sentence', sentenceField: 'Sentence' });
    const settings = await settingsProvider.getAll();
    const fetcher = {
        fetch: jest.fn(async (_url: string, { action }: { action: string }) => ({
            result: action === 'modelFieldNames' ? ['Sentence', 'Bron', 'Link'] : 123,
            error: null,
        })),
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const labelled = (text: string) =>
        Array.from(container.querySelectorAll('label')).find((label) => label.textContent === text);
    const pick = async (labelText: string, optionText: string) => {
        const label = labelled(labelText);
        expect(label).toBeDefined();
        const menuButton = label!.parentElement!.querySelector('button')!;
        menuButton.getBoundingClientRect = () => new DOMRect(10, 10, 20, 20);
        await act(async () => menuButton.click());
        const option = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]')).find(
            (option) => option.textContent === optionText
        );
        expect(option).toBeDefined();
        await act(async () => option!.click());
    };

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiSettingsTab
                            settings={settings}
                            anki={new Anki(settings, fetcher)}
                            onSettingChanged={(key, value) => settingsProvider.set({ [key]: value })}
                            tutorialStep={TutorialStep.done}
                            onTutorialStepChanged={() => {}}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );

        for (const text of [en.settings.sourceField, en.settings.urlField, en.settings.tags]) {
            expect(labelled(text)?.control).toBeInstanceOf(HTMLInputElement);
        }
        await pick(en.settings.sourceField, 'Bron');
        await pick(en.settings.urlField, 'Link');
        const tagsInput = labelled(en.settings.tags)?.parentElement?.querySelector('input');
        expect(tagsInput).toBeDefined();
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => {
            setValue.call(tagsInput, 'zinvanger, tv');
            tagsInput!.dispatchEvent(new Event('input', { bubbles: true }));
        });
    } finally {
        act(() => root.unmount());
        container.remove();
    }

    await exportCard(
        {
            subtitle: { text: 'Ik zie een foto.', start: 0, end: 1000, originalStart: 0, originalEnd: 1000, track: 0 },
            subtitleFileName: 'episode.mkv',
            surroundingSubtitles: [],
            url: 'https://example.com/watch',
            mediaTimestamp: 347000,
        },
        await settingsProvider.getAll(),
        'gui',
        fetcher
    );

    expect(fetcher.fetch).toHaveBeenLastCalledWith(
        settings.ankiConnectUrl,
        expect.objectContaining({
            action: 'guiAddCards',
            params: {
                note: expect.objectContaining({
                    tags: ['zinvanger', 'tv'],
                    fields: expect.objectContaining({
                        Bron: expect.stringContaining('episode.mkv'),
                        Link: 'https://example.com/watch',
                    }),
                }),
            },
        })
    );
});
