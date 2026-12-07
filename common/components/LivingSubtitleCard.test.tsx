import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, jest } from '@jest/globals';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import LivingSubtitleCard from '@project/common/components/LivingSubtitleCard';
import type { LivingSubtitleAction } from '@project/common/components/LivingSubtitleCard';
import en from '@project/common/locales/en.json';
import type {
    LivingSubtitleDefinitionResult,
    SenseSelection,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type { LookupResult } from '@project/common/term-dictionary';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sense = (headword: string, dictionary: string, glosses: unknown[], via?: string) => ({
    headword,
    via,
    dictionary,
    definitionTags: 'verb',
    termTags: '',
    glosses: glosses as never,
});

const lookup: LookupResult = {
    kind: 'found',
    candidates: [
        {
            form: 'ging',
            span: { start: 4, end: 8 },
            lemmas: ['gaan'],
            senses: [
                sense(
                    'gaan',
                    'wty-nl-nl',
                    [
                        {
                            type: 'structured-content',
                            content: [
                                { tag: 'ol', content: [{ tag: 'li', content: 'zich verplaatsen' }] },
                                {
                                    tag: 'details',
                                    content: [{ tag: 'summary', content: '1 voorbeeld' }, 'Ik ga naar huis.'],
                                },
                                {
                                    tag: 'details',
                                    data: { content: 'details-entry-Etymology' },
                                    content: [{ tag: 'summary', content: 'Etymology' }, 'Old Dutch'],
                                },
                                {
                                    tag: 'details',
                                    data: { content: 'details-entry-Grammar' },
                                    content: [{ tag: 'summary', content: 'Grammar' }, 'Irregular'],
                                },
                            ],
                        },
                    ],
                    'ging'
                ),
                sense('gaan', 'wty-nl-en', ['to go'], 'ging'),
            ],
        },
        {
            form: 'ging na',
            span: { start: 4, end: 11 },
            lemmas: ['nagaan'],
            senses: [sense('nagaan', 'wty-nl-en', ['to check'], 'ging na')],
        },
    ],
};

it('shows the suggested meaning, with alternatives and their details available', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onAction = jest.fn<(action: LivingSubtitleAction) => void>();
    const render = (
        sense: number,
        candidate = 0,
        included?: readonly SenseSelection[],
        showDictionaryDetails = false
    ) =>
        act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <LivingSubtitleCard
                        word="ging"
                        definition={{ status: 'success', lookup, selected: { candidate, sense }, included }}
                        mining={{ status: 'idle' }}
                        known={{ status: 'idle' }}
                        showDictionaryDetails={showDictionaryDetails}
                        onAction={onAction}
                    />
                </I18nextProvider>
            )
        );
    await render(0);
    const visibleMeanings = () => [...container.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]')];
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const [suggested] = visibleMeanings();
    expect(visibleMeanings()).toHaveLength(1);
    const labels = () =>
        [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent);
    // One meaning on screen, and it is the whole selection: nothing to add, remove or filter to.
    expect(labels().filter((l) => /^(Add|Remove) ·/.test(l ?? ''))).toEqual([]);
    expect(labels()).not.toContain('Show selected');
    expect(suggested.getAttribute('aria-checked')).toBe('true');
    expect(suggested.textContent).toContain('via ging');
    expect(suggested.textContent).toContain('wty-nl-nl');
    expect(suggested.querySelector('details')).toBeNull();
    expect(suggested.textContent).not.toContain('Etymology');
    expect(suggested.textContent).not.toContain('Grammar');
    expect(suggested.textContent).not.toContain('verb');
    expect(container.querySelector('strong')?.textContent).toBe('ging → gaan');
    expect(container.querySelector('[title="wty-nl-nl"]')?.textContent).toBe('wty-nl-nl');

    await render(0, 0, undefined, true);
    expect(visibleMeanings()[0].textContent).toContain('Etymology');
    expect(visibleMeanings()[0].querySelector('details summary')?.textContent).toBe('1 voorbeeld');
    expect(visibleMeanings()[0].textContent).toContain('Grammar');
    expect(visibleMeanings()[0].textContent).toContain('verb');
    expect(toggle().textContent).toBe('All meanings');
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    const expanded = visibleMeanings();
    expect(expanded).toHaveLength(3);
    expect(labels().filter((l) => /^(Add|Remove) ·/.test(l ?? ''))).toHaveLength(3);
    expect(labels()).toContain('Show selected');
    await act(async () => expanded[1].click());
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 0, sense: 1 });
    await act(async () => expanded[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 0, sense: 1 });
    await act(async () => expanded[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 1, sense: 0 });
    await render(1);
    expect(expanded.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    await act(async () => expanded[2].click());
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 1, sense: 0 });
    await render(0, 1);
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 1, sense: 0 });
    expect(visibleMeanings()[0].textContent).toContain('to check');
    expect(visibleMeanings().map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true']);
    await render(0, 0, [{ candidate: 1, sense: 0 }]);

    const button = (label: string) =>
        [...container.querySelectorAll('button')].find(
            (item) => (item.getAttribute('aria-label') ?? item.textContent) === label
        )!;
    await act(async () => button('Add · gaan · wty-nl-nl').click());
    expect(onAction).toHaveBeenLastCalledWith({ type: 'toggle-sense', candidate: 0, sense: 0 });
    await render(0, 1, [
        { candidate: 1, sense: 0 },
        { candidate: 0, sense: 0 },
    ]);
    expect(button('Mine 2 meanings').disabled).toBe(false);
    await act(async () => button('Show selected').click());
    expect(visibleMeanings()).toHaveLength(2);
    expect(button('Remove · gaan · wty-nl-nl')).toBeDefined();
    expect(button('Remove · nagaan · wty-nl-en')).toBeDefined();
    await act(async () => button('Mine 2 meanings').click());
    expect(onAction).toHaveBeenLastCalledWith('mine');

    const remove = button('Remove · nagaan · wty-nl-en');
    remove.focus();
    await act(async () => remove.click());
    await render(0, 1, [{ candidate: 0, sense: 0 }]);
    expect(document.activeElement).toBe(container.querySelector('[role="radiogroup"]'));
    const [remaining] = visibleMeanings();
    await act(async () => remaining.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
    expect(onAction).toHaveBeenLastCalledWith({ type: 'select-sense', candidate: 0, sense: 0 });
    act(() => root.unmount());
});

it('disables Mine while the definition is pending or audio access is missing', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onAction = jest.fn<(action: LivingSubtitleAction) => void>();
    const render = (definition: LivingSubtitleDefinitionResult, needsCapturePermission = false) =>
        act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <LivingSubtitleCard
                        word="zet"
                        definition={definition}
                        mining={{ status: 'idle' }}
                        needsCapturePermission={needsCapturePermission}
                        onAction={onAction}
                    />
                </I18nextProvider>
            )
        );

    await render({ status: 'pending' });
    const mine = () =>
        [...container.querySelectorAll('button')].find((button) => button.textContent === 'Mine') as HTMLButtonElement;
    expect(mine().disabled).toBe(true);

    const definitionError = {
        status: 'error',
        message: 'dictionaryUnavailable',
    } satisfies LivingSubtitleDefinitionResult;
    await render(definitionError, true);
    expect(mine().disabled).toBe(true);
    expect(container.textContent).toContain(
        'Click Zinvanger in the browser toolbar or Extensions menu to enable audio recording.'
    );
    await act(async () => mine().click());
    expect(onAction).not.toHaveBeenCalled();

    await render(definitionError);
    expect(mine().disabled).toBe(false);
    await act(async () => mine().click());
    expect(onAction).toHaveBeenCalledWith('mine');
    act(() => root.unmount());
});
