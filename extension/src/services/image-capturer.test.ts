import ImageCapturer, {
    CaptureBusyError,
    PreviewCaptureCancelledError,
} from '@project/extension/src/services/image-capturer';

const captureParams = {
    maxWidth: 640,
    maxHeight: 360,
    rect: { left: 0, top: 0, width: 640, height: 360 },
    trimBlackBars: false,
};

describe('ImageCapturer', () => {
    const browserMock = {
        tabs: {
            MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2,
            get: jest.fn(),
            captureVisibleTab: jest.fn(),
            sendMessage: jest.fn(),
            onActivated: { addListener: jest.fn(), removeListener: jest.fn() },
        },
    };
    const settingsMock = {
        getSingle: jest.fn(),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        (globalThis as { browser?: unknown }).browser = browserMock;
        settingsMock.getSingle.mockResolvedValue(true);
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: true });
        browserMock.tabs.sendMessage.mockImplementation(async (_tabId: number, command: any) => ({
            dataUrl: `data:image/jpeg;base64,cropped:${command.message.dataUrl.split(',')[1]}`,
        }));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('keeps only successful manual retakes for the active tab and video', async () => {
        const capturer = new ImageCapturer(settingsMock as any);
        const first = capturer.trackMiningRetakes(7, 'one');
        const other = capturer.trackMiningRetakes(7, 'two');
        capturer.rememberMiningRetake(8, 'one', Promise.resolve('different-tab'));
        capturer.rememberMiningRetake(7, 'two', Promise.resolve('different-video'));
        expect(first.latest()).toBeUndefined();
        capturer.rememberMiningRetake(7, 'one', Promise.resolve('replacement'));
        capturer.rememberMiningRetake(7, 'one', Promise.reject(new Error('capture failed')));
        await expect(first.latest()).resolves.toBe('replacement');
        await expect(other.latest()).resolves.toBe('different-video');
        first.release();
        capturer.rememberMiningRetake(7, 'one', Promise.resolve('after-release'));
        await expect(first.latest()).resolves.toBe('replacement');
        other.release();
    });

    it('captures preview results independently without touching lastImageBase64 or pending mining captures', async () => {
        jest.useFakeTimers();
        const capturer = new ImageCapturer(settingsMock as any);

        // First ordinary mining capture seeds lastImageBase64.
        browserMock.tabs.captureVisibleTab.mockResolvedValueOnce('data:image/jpeg;base64,mine-initial');
        const initialMinePromise = capturer.capture(7, 'https://example.com/v1', 0, captureParams);
        await jest.advanceTimersByTimeAsync(0);
        await expect(initialMinePromise).resolves.toBe('cropped:mine-initial');
        expect(capturer.lastImageBase64).toBe('cropped:mine-initial');

        // Start a delayed ordinary mining capture, then run a preview capture before the delay fires.
        await jest.advanceTimersByTimeAsync(1000);
        browserMock.tabs.captureVisibleTab
            .mockResolvedValueOnce('data:image/jpeg;base64,preview-frame')
            .mockResolvedValueOnce('data:image/jpeg;base64,mine-delayed');

        const delayedMinePromise = capturer.capture(7, 'https://example.com/v1', 2000, captureParams);
        expect(capturer.lastImageBase64).toBeUndefined();

        const previewBase64 = await capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams);
        expect(previewBase64).toBe('cropped:preview-frame');
        expect(capturer.lastImageBase64).toBeUndefined();

        // Delayed mining timer must still resolve with its own frame and update lastImageBase64.
        await jest.advanceTimersByTimeAsync(2000);
        await expect(delayedMinePromise).resolves.toBe('cropped:mine-delayed');
        expect(capturer.lastImageBase64).toBe('cropped:mine-delayed');

        // Subsequent preview must leave lastImageBase64 intact.
        await jest.advanceTimersByTimeAsync(1000);
        browserMock.tabs.captureVisibleTab.mockResolvedValueOnce('data:image/jpeg;base64,preview-frame-2');
        await expect(capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams)).resolves.toBe(
            'cropped:preview-frame-2'
        );
        expect(capturer.lastImageBase64).toBe('cropped:mine-delayed');
    });

    it('rejects reentrant preview captures and previews during active mining capture as busy', async () => {
        jest.useFakeTimers();
        const capturer = new ImageCapturer(settingsMock as any);

        let resolvePreviewTab!: (value: string) => void;
        browserMock.tabs.captureVisibleTab.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    resolvePreviewTab = resolve;
                })
        );

        const firstPreview = capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams);
        await expect(capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams)).rejects.toBeInstanceOf(
            CaptureBusyError
        );
        resolvePreviewTab('data:image/jpeg;base64,preview-1');
        await expect(firstPreview).resolves.toBe('cropped:preview-1');

        // Active ordinary capture also blocks preview as busy without mixing state.
        let resolveMineTab!: (value: string) => void;
        browserMock.tabs.captureVisibleTab.mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    resolveMineTab = resolve;
                })
        );
        const activeMine = capturer.capture(7, 'https://example.com/v1', 0, captureParams);
        await jest.advanceTimersByTimeAsync(550);

        await expect(capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams)).rejects.toBeInstanceOf(
            CaptureBusyError
        );
        resolveMineTab('data:image/jpeg;base64,mine-active');
        await expect(activeMine).resolves.toBe('cropped:mine-active');
        expect(capturer.lastImageBase64).toBe('cropped:mine-active');
    });

    it('waits for the preview pixels and cooldown before taking a pending mining screenshot', async () => {
        jest.useFakeTimers();
        const capturer = new ImageCapturer(settingsMock as any);
        let release!: (dataUrl: string) => void;
        browserMock.tabs.captureVisibleTab
            .mockImplementationOnce(() => new Promise<string>((resolve) => (release = resolve)))
            .mockResolvedValueOnce('data:image/jpeg;base64,mined');
        const preview = capturer.capturePreview(7, 11, 'video', captureParams);
        const mine = capturer.capture(7, 'video', 0, captureParams);
        await jest.advanceTimersByTimeAsync(200);
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);

        release('data:image/jpeg;base64,preview');
        await expect(preview).resolves.toBe('cropped:preview');
        await jest.advanceTimersByTimeAsync(349);
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        await expect(mine).resolves.toBe('cropped:mined');
        expect(capturer.lastImageBase64).toBe('cropped:mined');
    });

    it('does not mine a different tab when the source becomes inactive during the screenshot cooldown', async () => {
        jest.useFakeTimers();
        const capturer = new ImageCapturer(settingsMock as any);
        browserMock.tabs.captureVisibleTab.mockResolvedValueOnce('data:image/jpeg;base64,preview');
        await capturer.capturePreview(7, 11, 'video', captureParams);

        const mine = capturer.capture(7, 'video', 0, captureParams);
        const rejected = expect(mine).rejects.toThrow('The screenshot tab is no longer active');
        await jest.advanceTimersByTimeAsync(100);
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: false });
        await jest.advanceTimersByTimeAsync(450);

        await rejected;
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);
        expect(capturer.lastImageBase64).toBeUndefined();
    });

    it('paces rapid sequential preview captures to respect captureVisibleTab rate limits', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        const capturer = new ImageCapturer(settingsMock as any);

        browserMock.tabs.captureVisibleTab
            .mockResolvedValueOnce('data:image/jpeg;base64,frame-1')
            .mockResolvedValueOnce('data:image/jpeg;base64,frame-2');

        await expect(capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams)).resolves.toBe(
            'cropped:frame-1'
        );
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);

        let secondResolved = false;
        const secondPreview = capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams).then((value) => {
            secondResolved = true;
            return value;
        });

        await jest.advanceTimersByTimeAsync(400);
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(1);
        expect(secondResolved).toBe(false);

        await jest.advanceTimersByTimeAsync(200);
        await expect(secondPreview).resolves.toBe('cropped:frame-2');
        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledTimes(2);
    });

    it('discards captured pixels before sending crop-and-resize when ownership validation fails after capture', async () => {
        const capturer = new ImageCapturer(settingsMock as any);
        browserMock.tabs.captureVisibleTab.mockResolvedValueOnce('data:image/jpeg;base64,other-tab-secret');

        const verifyActiveOwnership = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        await expect(
            capturer.capturePreview(7, 11, 'https://example.com/v1', captureParams, { verifyActiveOwnership })
        ).rejects.toBeInstanceOf(PreviewCaptureCancelledError);

        expect(browserMock.tabs.sendMessage).not.toHaveBeenCalled();
        expect(capturer.lastImageBase64).toBeUndefined();
    });
});
