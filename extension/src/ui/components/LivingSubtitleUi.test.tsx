import { expect, it, jest } from '@jest/globals';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Bridge from '@/ui/bridge';
import LivingSubtitleUi from '@/ui/components/LivingSubtitleUi';
import type { LivingSubtitleViewModel } from '@/ui/components/LivingSubtitleUi';
import type { PhraseTranslationMessage, TabToExtensionCommand } from '@project/common';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/services/build-flags', () => ({ isFirefoxBuild: false }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const withFrame = async (
    check: (
        bridge: Bridge,
        container: HTMLElement,
        state: LivingSubtitleViewModel,
        onMessage: ReturnType<typeof jest.fn>
    ) => void | Promise<void>
) => {
    const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        value: class {
            observe() {}
            disconnect() {}
        },
    });
    const dimensions = { x: 0, y: 0, top: 0, left: 0, width: 360, height: 54, right: 360, bottom: 54 };
    const measure = jest
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockReturnValue({ ...dimensions, toJSON: () => dimensions });
    const bridge = new Bridge();
    const onMessage = jest.fn();
    bridge.addServerMessageListener(onMessage);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const state: LivingSubtitleViewModel = {
        selectionId: 7,
        themeType: 'dark',
        showDictionaryDetails: false,
        word: 'kom',
        definition: { status: 'idle' },
        mining: { status: 'idle' },
        known: { status: 'idle' },
        maxWidth: 640,
        maxHeight: 360,
    };
    try {
        act(() => root.render(<LivingSubtitleUi bridge={bridge} />));
        const message = { command: 'updateState', state };
        act(() => bridge.sendMessageFromClient(message));
        await check(bridge, container, state, onMessage);
    } finally {
        act(() => root.unmount());
        container.remove();
        measure.mockRestore();
        if (originalObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalObserver);
        else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
};

it('reports its first size even when the hidden frame receives no ResizeObserver callback', () =>
    withFrame((_bridge, _container, _state, onMessage) =>
        expect(onMessage).toHaveBeenCalledWith({ command: 'size', width: 360, height: 54 })
    ));

it('sends a phrase for translation from the word-card frame only after its button is pressed', async () => {
    const sendMessage = jest.fn(async ({ message }: TabToExtensionCommand<PhraseTranslationMessage>) =>
        message.request.kind === 'available' ? true : 'come on'
    );
    Object.defineProperty(globalThis, 'browser', { configurable: true, value: { runtime: { sendMessage } } });
    try {
        await withFrame(async (bridge, container, state, onMessage) => {
            const context = 'Nou, kom op!';
            const update = {
                command: 'updateState',
                state: {
                    ...state,
                    word: 'kom op',
                    definition: { status: 'phrase-miss', selectionId: 7, context, translation: { status: 'idle' } },
                },
            };
            await act(async () => bridge.sendMessageFromClient(update));
            expect(sendMessage.mock.calls).toEqual([
                [
                    {
                        sender: 'asbplayer-video-tab',
                        message: { command: 'phrase-translation', request: { kind: 'available' } },
                    },
                ],
            ]);
            const button = [...container.querySelectorAll('button')].find(
                (item) => item.textContent === 'livingSubtitle.translateInContext'
            );
            await act(async () => button!.click());
            expect(sendMessage).toHaveBeenLastCalledWith({
                sender: 'asbplayer-video-tab',
                message: { command: 'phrase-translation', request: { kind: 'translate', text: 'kom op', context } },
            });
            expect(onMessage).toHaveBeenCalledWith({
                command: 'action',
                selectionId: 7,
                action: { type: 'phrase-translation', selectionId: 7, result: { status: 'success', text: 'come on' } },
            });
        });
    } finally {
        Reflect.deleteProperty(globalThis, 'browser');
    }
});
