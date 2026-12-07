import AnkiUiController from '@project/extension/src/controllers/anki-ui-controller';

const mockClient = { onMessage: jest.fn(), updateState: jest.fn(), sendMessage: jest.fn() };
const mockFrame = {
    bind: jest.fn(async () => true),
    client: jest.fn(async () => mockClient),
    clientIfLoaded: mockClient as unknown,
    hidden: true,
    show: jest.fn(() => {
        mockFrame.hidden = false;
    }),
    hide: jest.fn(() => {
        mockFrame.hidden = true;
    }),
    setCaptureHidden: jest.fn(),
    unbind: jest.fn(),
    set fetchOptions(_: unknown) {},
    set language(_: string) {},
};
jest.mock('@project/extension/src/services/ui-frame', () => ({
    __esModule: true,
    default: class UiFrame {},
    uiFrameForHtml: () => mockFrame,
}));
// This suite exercises the legacy live preview retained by Firefox.
jest.mock('@/services/build-flags', () => ({ isFirefoxBuild: true }));
jest.mock('@/services/tutorial', () => ({ isOnTutorialPage: () => false }));
jest.mock('@/services/translation-api-key', () => ({ getTranslationApiKey: async () => '' }));
jest.mock('@project/extension/src/services/localization-fetcher', () => ({ fetchLocalization: async () => ({}) }));
jest.mock('@project/extension/src/services/extension-global-state-provider', () => ({
    ExtensionGlobalStateProvider: class {
        getAll = async () => ({});
    },
}));

const fakeBinding = (overrides: Record<string, unknown> = {}) =>
    ({
        subscribed: true,
        video: { paused: false },
        pause: jest.fn(),
        play: jest.fn(),
        seek: jest.fn(),
        rerecord: jest.fn(),
        keyBindings: { unbind: jest.fn(), bind: jest.fn() },
        subtitleController: {},
        mobileVideoOverlayController: {},
        registeredVideoSrc: 'video',
        mediaGeneration: 0,
        url: () => 'https://example.com',
        subtitleFileName: () => 'subs.srt',
        currentTimeMs: 0,
        settings: {
            getSingle: async () => 'en',
            profiles: async () => [],
            activeProfile: async () => undefined,
        },
        ...overrides,
    }) as any;

const showMessage = { subtitle: { start: 0, end: 1000, text: 'hi' }, surroundingSubtitles: [] } as any;

describe('AnkiUiController', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFrame.clientIfLoaded = mockClient;
        mockFrame.hidden = true;
    });

    const controller = () => {
        const c = new AnkiUiController();
        c.updateSettings({ ankiConnectUrl: 'http://127.0.0.1:8765' } as any, {} as any);
        return c;
    };

    it('shows its full-page frame only after the dialog state is sent', async () => {
        await controller().show(fakeBinding(), showMessage);

        expect(mockClient.updateState).toHaveBeenCalled();
        expect(mockFrame.show).toHaveBeenCalledTimes(1);
        expect(mockClient.updateState.mock.invocationCallOrder[0]).toBeLessThan(
            mockFrame.show.mock.invocationCallOrder[0]
        );
    });

    it('does not show a frame that another open replaced while this one built its state', async () => {
        const binding = fakeBinding();
        binding.settings.profiles = async () => {
            mockFrame.clientIfLoaded = { replacement: true }; // e.g. a second open switched to the lookup frame
            return [];
        };

        await controller().show(binding, showMessage);
        expect(mockFrame.show).not.toHaveBeenCalled();
    });

    it('does not show its frame when building the dialog state fails', async () => {
        const binding = fakeBinding();
        binding.settings.profiles = () => Promise.reject(new Error('storage unavailable'));

        await expect(controller().show(binding, showMessage)).rejects.toThrow('storage unavailable');
        expect(mockFrame.show).not.toHaveBeenCalled();
    });

    const shows: [string, (c: AnkiUiController, binding: any) => Promise<void>][] = [
        ['show', (c, binding) => c.show(binding, showMessage)],
        ['showCardSelect', (c, binding) => c.showCardSelect(binding, showMessage)],
        ['showAfterRerecord', (c, binding) => c.showAfterRerecord(binding, showMessage)],
        ['showAfterRetakingScreenshot', (c, binding) => c.showAfterRetakingScreenshot(binding, showMessage)],
    ];

    const expectPlayerRestored = (binding: any) => {
        expect(binding.keyBindings.bind).toHaveBeenCalledWith(binding);
        expect(binding.subtitleController.forceHideSubtitles).toBe(false);
        expect(binding.mobileVideoOverlayController.forceHide).toBe(false);
        expect(binding.play).toHaveBeenCalled();
    };

    it.each(shows)('%s prepares the player as soon as the dialog is requested', async (_, open) => {
        const binding = fakeBinding();
        let preparedBeforeState = false;
        binding.settings.profiles = async () => {
            preparedBeforeState =
                binding.pause.mock.calls.length > 0 &&
                binding.keyBindings.unbind.mock.calls.length > 0 &&
                binding.subtitleController.forceHideSubtitles === true &&
                binding.mobileVideoOverlayController.forceHide === true;
            return [];
        };

        await open(controller(), binding);
        expect(preparedBeforeState).toBe(true);
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
        expect(binding.subtitleController.forceHideSubtitles).toBe(true);
        expect(binding.mobileVideoOverlayController.forceHide).toBe(true);
    });

    it.each(shows)('%s restores the player when building the dialog state fails', async (_, open) => {
        const binding = fakeBinding();
        binding.settings.profiles = () => Promise.reject(new Error('storage unavailable'));

        await expect(open(controller(), binding)).rejects.toThrow('storage unavailable');
        expectPlayerRestored(binding);
    });

    it.each(shows)('%s restores the player when the frame bridge times out', async (_, open) => {
        const binding = fakeBinding();
        mockFrame.client.mockRejectedValueOnce(new Error('timed out'));

        await expect(open(controller(), binding)).rejects.toThrow('timed out');
        expectPlayerRestored(binding);
    });

    it('does not resume a video the user had paused when the open fails', async () => {
        const binding = fakeBinding({ video: { paused: true } });
        mockFrame.client.mockRejectedValueOnce(new Error('timed out'));

        await expect(controller().show(binding, showMessage)).rejects.toThrow('timed out');
        expect(binding.keyBindings.bind).toHaveBeenCalled();
        expect(binding.play).not.toHaveBeenCalled();
    });

    it('keeps shortcuts off when an open fails under a dialog that is still visible', async () => {
        const binding = fakeBinding();
        mockFrame.hidden = false;
        mockFrame.client.mockRejectedValueOnce(new Error('timed out'));

        await expect(controller().show(binding, showMessage)).rejects.toThrow('timed out');
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
        expect(binding.subtitleController.forceHideSubtitles).toBe(true);
        expect(binding.play).not.toHaveBeenCalled();
    });

    it('leaves the player to an open still in flight when another one fails', async () => {
        const binding = fakeBinding();
        let finishSlowOpen!: () => void;
        binding.settings.profiles = () =>
            new Promise((resolve) => {
                finishSlowOpen = () => resolve([]);
            });
        const c = controller();
        const slow = c.show(binding, showMessage);
        await new Promise((r) => setTimeout(r, 0));
        mockFrame.client.mockRejectedValueOnce(new Error('timed out'));

        await expect(c.show(binding, showMessage)).rejects.toThrow('timed out');
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();

        finishSlowOpen();
        await slow;
        // The slower open still shows its card, so the player stays as that dialog needs it.
        expect(mockClient.updateState).toHaveBeenCalledTimes(1);
        expect(mockFrame.show).toHaveBeenCalledTimes(1);
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
    });

    it('does not build a frame for a video that was unbound while the dialog was opening', async () => {
        const binding = fakeBinding();
        binding.settings.getSingle = async () => {
            binding.subscribed = false; // e.g. YouTube swapped the video while the language was read
            return 'en';
        };

        await expect(controller().show(binding, showMessage)).rejects.toThrow('unbound');
        expect(mockFrame.bind).not.toHaveBeenCalled();
        expect(mockFrame.show).not.toHaveBeenCalled();
    });

    it('racing opens restore focus to the element focused before the dialog', async () => {
        const iframe = document.createElement('iframe');
        const input = document.createElement('input');
        document.body.append(iframe, input);
        input.focus();
        // The dialog takes focus when it is shown (MUI Dialog autofocus): the parent's activeElement becomes the iframe.
        mockFrame.show.mockImplementationOnce(() => {
            mockFrame.hidden = false;
            iframe.focus();
        });
        const binding = fakeBinding({ postMinePlayback: 2 });
        // Two opens race (e.g. the mine shortcut pressed twice); the second one's state takes a little longer.
        let slow = false;
        binding.settings.profiles = async () => {
            if (slow) await new Promise((r) => setTimeout(r, 10));
            slow = true;
            return [];
        };
        const c = controller();

        await Promise.all([c.show(binding, showMessage), c.show(binding, showMessage)]);
        expect(document.activeElement).toBe(iframe);

        // The user closes the dialog.
        const onMessage = mockClient.onMessage.mock.calls[0][0];
        onMessage({ command: 'resume', uiState: { dialogRequestedTimestamp: 0 }, cardExported: false });
        await new Promise((r) => setTimeout(r, 0));
        expect(document.activeElement).toBe(input);
        document.body.replaceChildren();
    });

    it('attaches streaming image preview capability for static images on seekable captures', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        const binding = fakeBinding({
            currentTimeMs: 6000,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn(),
        });

        await controller().show(binding, {
            ...showMessage,
            image: { base64: 'orig', extension: 'jpeg' },
        });
        expect(mockClient.updateState.mock.calls[0][0].streamingImagePreview).toEqual({
            sessionId: expect.any(String),
            ...bounds,
        });

        await controller().show(binding, {
            ...showMessage,
            image: { base64: 'drop', extension: 'png', name: 'dropped.png' },
        });
        expect(mockClient.updateState.mock.calls[1][0].streamingImagePreview).toEqual({
            sessionId: expect.any(String),
            ...bounds,
        });

        await controller().show(binding, {
            ...showMessage,
            image: { base64: 'anim', extension: 'webp', animated: true },
        });
        expect(mockClient.updateState.mock.calls[2][0].streamingImagePreview).toBeUndefined();
    });

    it('routes streaming frame capture, enforces session/range/concurrency, and serializes close', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        let resolveCapture!: (value: any) => void;
        let lastRequest: any;
        const binding = fakeBinding({
            currentTimeMs: 6000,
            postMinePlayback: 2,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn((req) => {
                lastRequest = req;
                return new Promise((resolve) => {
                    resolveCapture = resolve;
                });
            }),
        });
        const c = controller();
        await c.show(binding, {
            ...showMessage,
            image: { base64: 'orig', extension: 'jpeg' },
        });

        const sessionId = mockClient.updateState.mock.calls[0][0].streamingImagePreview.sessionId;
        const onMessage = mockClient.onMessage.mock.calls[0][0];

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-stale', sessionId: 'wrong', timestampMs: 5000 });
        await new Promise((r) => setTimeout(r, 0));
        expect(mockClient.sendMessage).toHaveBeenCalledWith({
            command: 'capture-streaming-frame-response',
            messageId: 'm-stale',
            result: expect.objectContaining({ ok: false, reason: 'stale' }),
        });

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-range', sessionId, timestampMs: 25000 });
        await new Promise((r) => setTimeout(r, 0));
        expect(mockClient.sendMessage).toHaveBeenCalledWith({
            command: 'capture-streaming-frame-response',
            messageId: 'm-range',
            result: expect.objectContaining({ ok: false, reason: 'unavailable' }),
        });

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-1', sessionId, timestampMs: 5000 });
        onMessage({ command: 'capture-streaming-frame', messageId: 'm-2', sessionId, timestampMs: 7000 });
        await new Promise((r) => setTimeout(r, 0));
        expect(binding.captureStreamingPreviewFrame).toHaveBeenCalledTimes(1);
        expect(mockClient.sendMessage).toHaveBeenCalledWith({
            command: 'capture-streaming-frame-response',
            messageId: 'm-2',
            result: expect.objectContaining({ ok: false, reason: 'busy' }),
        });

        onMessage({ command: 'resume', uiState: { dialogRequestedTimestamp: 0 }, cardExported: false });
        await new Promise((r) => setTimeout(r, 0));
        expect(lastRequest.isStillValid()).toBe(false);
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();

        resolveCapture({ ok: false, reason: 'stale', message: 'ended' });
        await new Promise((r) => setTimeout(r, 0));
        expect(binding.keyBindings.bind).toHaveBeenCalledWith(binding);
    });

    it('rejects capture-streaming-frame when mediaGeneration advances with an identical routing video src', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        const binding = fakeBinding({
            currentTimeMs: 6000,
            mediaGeneration: 3,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn(),
        });
        const c = controller();
        await c.show(binding, {
            ...showMessage,
            mediaTimestamp: 6000,
            image: { base64: 'orig', extension: 'jpeg' },
        });
        expect(binding.streamingImagePreviewBounds).toHaveBeenCalledWith(showMessage.subtitle, 6000);

        const sessionId = mockClient.updateState.mock.calls[0][0].streamingImagePreview.sessionId;
        const onMessage = mockClient.onMessage.mock.calls[0][0];

        binding.mediaGeneration = 4;
        onMessage({ command: 'capture-streaming-frame', messageId: 'm-gen', sessionId, timestampMs: 5000 });
        await new Promise((r) => setTimeout(r, 0));

        expect(binding.captureStreamingPreviewFrame).not.toHaveBeenCalled();
        expect(mockClient.sendMessage).toHaveBeenCalledWith({
            command: 'capture-streaming-frame-response',
            messageId: 'm-gen',
            result: expect.objectContaining({ ok: false, reason: 'stale' }),
        });
    });

    it('keeps a card detached from replacement media when the frame opens after the player changes episodes', async () => {
        let finishOpening!: (client: typeof mockClient) => void;
        mockFrame.client.mockImplementationOnce(() => new Promise((resolve) => (finishOpening = resolve)));
        const binding = fakeBinding({
            currentTimeMs: 6000,
            mediaGeneration: 3,
            streamingImagePreviewBounds: () => ({
                minTimestampMs: 1000,
                maxTimestampMs: 11000,
                initialTimestampMs: 6000,
            }),
        });
        const opening = controller().show(binding, {
            ...showMessage,
            mediaTimestamp: 6000,
            image: { base64: 'original-frame', extension: 'jpeg' },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        binding.mediaGeneration = 4;
        binding.currentTimeMs = 0;
        finishOpening(mockClient);
        await opening;

        const [card] = mockClient.updateState.mock.calls[0];
        expect(card.image.base64).toBe('original-frame');
        expect(card.streamingImagePreview).toBeUndefined();
        expect(card.dialogRequestedTimestamp).toBe(6000);

        const [onMessage] = mockClient.onMessage.mock.calls[0];
        onMessage({ command: 'resume', uiState: card, cardExported: true });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(binding.keyBindings.bind).toHaveBeenCalledWith(binding);
        expect(binding.seek).not.toHaveBeenCalled();
        expect(binding.play).not.toHaveBeenCalled();
    });

    it('does not drop a newer card or apply stale close actions when a new card opens during a queued close', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        let resolveCapture!: (value: any) => void;
        const binding = fakeBinding({
            currentTimeMs: 6000,
            postMinePlayback: 1,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn(
                () =>
                    new Promise((resolve) => {
                        resolveCapture = resolve;
                    })
            ),
        });
        const c = controller();
        await c.show(binding, {
            ...showMessage,
            mediaTimestamp: 6000,
            image: { base64: 'card-1', extension: 'jpeg' },
        });

        const sessionId1 = mockClient.updateState.mock.calls[0][0].streamingImagePreview.sessionId;
        const onMessage = mockClient.onMessage.mock.calls[0][0];

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-1', sessionId: sessionId1, timestampMs: 5000 });
        await new Promise((r) => setTimeout(r, 0));

        // Close card 1 (queued behind the in-flight capture).
        onMessage({
            command: 'resume',
            uiState: { dialogRequestedTimestamp: 4000, subtitle: { start: 3000, end: 5000, text: 'old' } },
            cardExported: true,
        });
        await new Promise((r) => setTimeout(r, 0));

        // Open card 2 before card 1's capture settles.
        await c.show(binding, {
            ...showMessage,
            subtitle: { start: 9000, end: 10000, text: 'new' },
            mediaTimestamp: 9500,
            image: { base64: 'card-2', extension: 'jpeg' },
        });
        onMessage({ command: 'card-displayed', displayId: mockClient.updateState.mock.calls[1][0].displayId });
        mockFrame.hide.mockClear();
        binding.keyBindings.bind.mockClear();
        binding.play.mockClear();
        binding.seek.mockClear();

        resolveCapture({ ok: false, reason: 'stale', message: 'ended' });
        await new Promise((r) => setTimeout(r, 0));

        expect(mockFrame.hide).not.toHaveBeenCalled();
        expect(mockFrame.hidden).toBe(false);
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
        expect(binding.play).not.toHaveBeenCalled();
        expect(binding.seek).not.toHaveBeenCalled();
        expect(binding.ankiUiSavedState).toBeUndefined();
    });

    it('does not restore shortcuts or apply stale close actions while a replacement card is still opening', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        let resolveCapture!: (value: any) => void;
        let finishCard2Open!: () => void;
        let openingSecondCard = false;
        const binding = fakeBinding({
            currentTimeMs: 6000,
            postMinePlayback: 1,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn(
                () =>
                    new Promise((resolve) => {
                        resolveCapture = resolve;
                    })
            ),
            settings: {
                getSingle: async () => 'en',
                profiles: () =>
                    openingSecondCard
                        ? new Promise((resolve) => {
                              finishCard2Open = () => resolve([]);
                          })
                        : Promise.resolve([]),
                activeProfile: async () => undefined,
            },
        });
        const c = controller();
        await c.show(binding, {
            ...showMessage,
            mediaTimestamp: 6000,
            image: { base64: 'card-1', extension: 'jpeg' },
        });

        const sessionId1 = mockClient.updateState.mock.calls[0][0].streamingImagePreview.sessionId;
        const onMessage = mockClient.onMessage.mock.calls[0][0];

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-1', sessionId: sessionId1, timestampMs: 5000 });
        await new Promise((r) => setTimeout(r, 0));

        onMessage({
            command: 'rewind',
            uiState: { dialogRequestedTimestamp: 4000, subtitle: { start: 3000, end: 5000, text: 'old' } },
        });
        await new Promise((r) => setTimeout(r, 0));

        openingSecondCard = true;
        const card2Promise = c.show(binding, {
            ...showMessage,
            subtitle: { start: 9000, end: 10000, text: 'new' },
            mediaTimestamp: 9500,
            image: { base64: 'card-2', extension: 'jpeg' },
        });
        await new Promise((r) => setTimeout(r, 0));

        binding.keyBindings.bind.mockClear();
        binding.seek.mockClear();

        resolveCapture({ ok: false, reason: 'stale', message: 'ended' });
        await new Promise((r) => setTimeout(r, 0));

        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
        expect(binding.seek).not.toHaveBeenCalled();
        expect(binding.ankiUiSavedState).toBeUndefined();

        finishCard2Open();
        await card2Promise;
        expect(mockFrame.hidden).toBe(false);
        expect(binding.keyBindings.bind).not.toHaveBeenCalled();
    });

    it('does not apply stale rewind, rerecord, or resume actions when media generation changes during a queued close', async () => {
        const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6000 };
        let resolveCapture!: (value: any) => void;
        const binding = fakeBinding({
            currentTimeMs: 6000,
            postMinePlayback: 1,
            mediaGeneration: 1,
            streamingImagePreviewBounds: jest.fn(() => bounds),
            captureStreamingPreviewFrame: jest.fn(
                () =>
                    new Promise((resolve) => {
                        resolveCapture = resolve;
                    })
            ),
        });
        const c = controller();
        await c.show(binding, {
            ...showMessage,
            mediaTimestamp: 6000,
            image: { base64: 'card-1', extension: 'jpeg' },
        });

        const sessionId = mockClient.updateState.mock.calls[0][0].streamingImagePreview.sessionId;
        const onMessage = mockClient.onMessage.mock.calls[0][0];

        onMessage({ command: 'capture-streaming-frame', messageId: 'm-1', sessionId, timestampMs: 5000 });
        await new Promise((r) => setTimeout(r, 0));

        onMessage({
            command: 'rerecord',
            recordStart: 1000,
            recordEnd: 2000,
            uiState: { dialogRequestedTimestamp: 6000, subtitle: { start: 1000, end: 2000, text: 'old' } },
        });
        await new Promise((r) => setTimeout(r, 0));

        // Underlying media changes with identical registeredVideoSrc.
        binding.mediaGeneration = 2;
        resolveCapture({ ok: false, reason: 'stale', message: 'media changed' });
        await new Promise((r) => setTimeout(r, 0));

        expect(mockFrame.hide).toHaveBeenCalledTimes(1);
        expect(binding.rerecord).not.toHaveBeenCalled();
        expect(binding.seek).not.toHaveBeenCalled();
        expect(binding.play).not.toHaveBeenCalled();
        expect(binding.ankiUiSavedState).toBeUndefined();
    });

    it.each([undefined, 8200])(
        'uses the saved frame timestamp %s when reopening after rerecord',
        async (timestampMs) => {
            const bounds = { minTimestampMs: 1000, maxTimestampMs: 11000, initialTimestampMs: 6500 };
            const binding = fakeBinding({
                currentTimeMs: 9000,
                streamingImagePreviewBounds: jest.fn(() => bounds),
            });

            await controller().showAfterRerecord(binding, {
                subtitle: { start: 5000, end: 8000, text: 'hi' },
                surroundingSubtitles: [],
                image: { base64: 'orig', extension: 'jpeg', timestampMs },
                dialogRequestedTimestamp: 9000,
            } as any);

            expect(binding.streamingImagePreviewBounds).toHaveBeenCalledWith(
                { start: 5000, end: 8000, text: 'hi' },
                timestampMs
            );
        }
    );
});
