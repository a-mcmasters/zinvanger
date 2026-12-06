import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, jest } from '@jest/globals';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import TermDictionariesSettings from '@project/common/components/TermDictionariesSettings';
import en from '@project/common/locales/en.json';
import { defaultSettings } from '@project/common/settings';
import type { AsbplayerSettings } from '@project/common/settings';
import { MissingLanguageError } from '@project/common/term-dictionary';
import type { DictionaryEntry, TermDictionary } from '@project/common/term-dictionary';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

it('imports a ZIP, asks for a missing language, and places the new dictionary last and on', async () => {
    const entries: DictionaryEntry[] = [{ title: 'nl-nl', revision: '1', sourceLanguage: 'nl', status: 'ready' }];
    const imported: DictionaryEntry = { title: 'old-nl', revision: '2', sourceLanguage: 'nl', status: 'ready' };
    const importArchive = jest.fn(async (_bytes: Uint8Array, options?: { language?: string }) => {
        if (!options?.language) throw new MissingLanguageError('old-nl');
        entries.push(imported);
        return imported;
    });
    const client: TermDictionaryClient = {
        location: 'app',
        list: async () => [...entries],
        lookup: async () => ({ kind: 'miss', word: '' }),
        analyze: async () => [],
        store: { import: importArchive, remove: jest.fn() } as unknown as TermDictionary,
    };
    let settings: AsbplayerSettings = { ...defaultSettings, termDictionaries: [{ title: 'nl-nl', enabled: true }] };
    const changes: Partial<AsbplayerSettings>[] = [];
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = () =>
        act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <TermDictionariesSettings
                        client={client}
                        settings={settings}
                        onSettingsChanged={(change) => {
                            changes.push(change);
                            settings = { ...settings, ...change };
                        }}
                    />
                </I18nextProvider>
            )
        );
    await render();
    await flush();
    expect(container.textContent).toContain('nl-nl');
    expect(container.textContent).toContain("Stored in this browser's web app");

    const input = container.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    const file = new File([new Uint8Array([1])], 'old-nl.zip');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(1) });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await flush();
    expect(container.textContent).toContain('old-nl does not say which language it defines');

    const language = container.querySelector<HTMLInputElement>('input[type="text"]:not([role="combobox"])')!;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
        valueSetter.call(language, 'nl');
        language.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Import')!;
    await act(async () => submit.click());
    await flush();
    await render();

    expect(importArchive).toHaveBeenLastCalledWith(expect.any(Uint8Array), expect.objectContaining({ language: 'nl' }));
    expect(changes.at(-1)).toEqual({
        termDictionaries: [
            { title: 'nl-nl', enabled: true },
            { title: 'old-nl', enabled: true },
        ],
    });
    expect(container.textContent).toContain('old-nl');
    expect(container.textContent).not.toContain('does not say which language');
    act(() => root.unmount());
});

it.each<[string, boolean | undefined, boolean | undefined]>([
    ['nl', undefined, undefined],
    ['nl', true, true],
    ['nl', true, false],
    ['nl', false, false],
    ['de', true, true],
])('saves supported lookup options for %s, details %s, articles %s', async (language, details, articles) => {
    const client: TermDictionaryClient = {
        location: 'extension',
        supportsDictionaryDetails: details,
        supportsDutchNounArticles: articles,
        list: async () => [],
        lookup: async () => ({ kind: 'miss', word: '' }),
        analyze: async () => [],
    };
    const settings: AsbplayerSettings = {
        ...defaultSettings,
        dictionaryTracks: defaultSettings.dictionaryTracks.map((track, index) =>
            index === 0 ? { ...track, dictionaryProvider: 'builtIn', dictionaryLanguage: language } : track
        ),
    };
    const onSettingsChanged = jest.fn();
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            <I18nextProvider i18n={i18n}>
                <TermDictionariesSettings client={client} settings={settings} onSettingsChanged={onSettingsChanged} />
            </I18nextProvider>
        )
    );
    await flush();
    const labels = [...container.querySelectorAll('label')];
    const label = labels.find((l) => l.textContent?.includes('grammar and etymology'));
    expect(Boolean(label)).toBe(details !== false);
    if (label) {
        await act(async () => label.querySelector('input')!.click());
        expect(onSettingsChanged).toHaveBeenLastCalledWith({ showDictionaryDetails: true });
    }
    const articleSwitch = labels.find((l) => l.textContent?.includes('Dutch articles'))?.querySelector('input');
    expect(Boolean(articleSwitch)).toBe(language === 'nl' && articles !== false);
    if (articleSwitch) {
        expect(articleSwitch.checked).toBe(false);
        await act(async () => articleSwitch.click());
        expect(onSettingsChanged).toHaveBeenLastCalledWith({ includeDutchArticleInAnkiWord: true });
    }
    act(() => root.unmount());
});
