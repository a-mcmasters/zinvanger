import CapturePreviewScreenshotHandler from '@project/extension/src/handlers/video/capture-preview-screenshot-handler';
import ImageCapturer, { CaptureBusyError } from '@project/extension/src/services/image-capturer';

type ActivatedListener = (activeInfo: { tabId: number; windowId: number }) => void;

const activatedListeners = new Set<ActivatedListener>();
const browserMock = {
    tabs: {
        MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2,
        get: jest.fn(),
        captureVisibleTab: jest.fn(),
        sendMessage: jest.fn(),
        onActivated: {
            addListener: jest.fn((listener: ActivatedListener) => activatedListeners.add(listener)),
            removeListener: jest.fn((listener: ActivatedListener) => activatedListeners.delete(listener)),
        },
    },
};

(globalThis as { browser?: unknown }).browser = browserMock;

const makeCommand = (decodedVideoFrame?: string) => ({
    sender: 'asbplayer-video',
    src: 'https://example.com/video.mp4',
    message: {
        command: 'capture-preview-screenshot',
        requestId: 'preview-1',
        maxWidth: 640,
        maxHeight: 360,
        rect: { left: 0, top: 0, width: 640, height: 360 },
        trimBlackBars: false,
        decodedVideoFrame,
    },
});

const makeRealCapturer = () =>
    new ImageCapturer({
        getSingle: jest.fn().mockResolvedValue(true),
    } as any);

const runHandler = (handler: CapturePreviewScreenshotHandler, tabId = 7, decodedVideoFrame?: string) =>
    new Promise<any>((resolve) => {
        const asyncReply = handler.handle(makeCommand(decodedVideoFrame), { tab: { id: tabId } } as any, resolve);
        expect(asyncReply).toBe(true);
    });

describe('CapturePreviewScreenshotHandler', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        activatedListeners.clear();
        browserMock.tabs.sendMessage.mockImplementation(async (_tabId, request) =>
            request.message.command === 'crop-and-resize' ? { dataUrl: 'data:image/jpeg;base64,preview-base64' } : true
        );
    });

    it('accepts a decoded video frame from the active tab without capturing the browser surface', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: true });
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        await expect(runHandler(handler, 7, 'decoded-frame')).resolves.toEqual({
            ok: true,
            base64: 'decoded-frame',
            extension: 'jpeg',
        });
        expect(browserMock.tabs.captureVisibleTab).not.toHaveBeenCalled();

        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: false });
        await expect(runHandler(handler, 7, 'decoded-frame')).resolves.toEqual(
            expect.objectContaining({ ok: false, reason: 'inactive-tab' })
        );
    });

    it('captures and returns the cropped image when the source tab stays active and cleans up the listener', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: true });
        browserMock.tabs.captureVisibleTab.mockResolvedValue('data:image/jpeg;base64,raw-frame');
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        const response = await runHandler(handler);

        expect(browserMock.tabs.captureVisibleTab).toHaveBeenCalledWith(11, { format: 'jpeg', quality: 100 });
        expect(browserMock.tabs.sendMessage.mock.calls.map(([, request]) => request.message.command)).toEqual([
            'prepare-preview-screenshot',
            'restore-preview-screenshot',
            'crop-and-resize',
        ]);
        const [prepared, restored] = browserMock.tabs.sendMessage.mock.invocationCallOrder;
        const [captured] = browserMock.tabs.captureVisibleTab.mock.invocationCallOrder;
        expect(prepared).toBeLessThan(captured);
        expect(captured).toBeLessThan(restored);
        expect(response).toEqual({
            ok: true,
            base64: 'preview-base64',
            extension: 'jpeg',
        });
        expect(browserMock.tabs.onActivated.addListener).toHaveBeenCalledTimes(1);
        expect(browserMock.tabs.onActivated.removeListener).toHaveBeenCalledTimes(1);
        expect(activatedListeners.size).toBe(0);
    });

    it('rejects with inactive-tab without capturing when the source tab is not active', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: false });
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        const response = await runHandler(handler);

        expect(browserMock.tabs.captureVisibleTab).not.toHaveBeenCalled();
        expect(browserMock.tabs.sendMessage).not.toHaveBeenCalled();
        expect(activatedListeners.size).toBe(0);
        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'inactive-tab',
            })
        );
        expect(response.base64).toBeUndefined();
    });

    it('discards captured pixels before cropping when the user switches to another tab during capture', async () => {
        let active = true;
        browserMock.tabs.get.mockImplementation(async () => ({ id: 7, windowId: 11, active }));
        browserMock.tabs.captureVisibleTab.mockImplementation(async () => {
            active = false;
            for (const listener of activatedListeners) {
                listener({ tabId: 99, windowId: 11 });
            }
            return 'data:image/jpeg;base64,other-tab-pixels';
        });
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        const response = await runHandler(handler);

        expect(browserMock.tabs.sendMessage.mock.calls.map(([, request]) => request.message.command)).not.toContain(
            'crop-and-resize'
        );
        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'inactive-tab',
            })
        );
        expect(response.base64).toBeUndefined();
        expect(activatedListeners.size).toBe(0);
    });

    it('discards captured pixels before cropping when the tab switches away and back during capture', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: true });
        browserMock.tabs.captureVisibleTab.mockImplementation(async () => {
            for (const listener of activatedListeners) {
                listener({ tabId: 99, windowId: 11 });
                listener({ tabId: 7, windowId: 11 });
            }
            return 'data:image/jpeg;base64,away-and-back-pixels';
        });
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        const response = await runHandler(handler);

        expect(browserMock.tabs.sendMessage.mock.calls.map(([, request]) => request.message.command)).not.toContain(
            'crop-and-resize'
        );
        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'inactive-tab',
            })
        );
        expect(response.base64).toBeUndefined();
        expect(activatedListeners.size).toBe(0);
    });

    it('discards captured pixels before cropping when post-capture tab ownership fails without an activation event', async () => {
        browserMock.tabs.get
            .mockResolvedValueOnce({ id: 7, windowId: 11, active: true })
            .mockResolvedValueOnce({ id: 7, windowId: 11, active: true })
            .mockResolvedValueOnce({ id: 7, windowId: 11, active: true })
            .mockResolvedValueOnce({ id: 7, windowId: 22, active: true });
        browserMock.tabs.captureVisibleTab.mockResolvedValue('data:image/jpeg;base64,moved-window-pixels');
        const handler = new CapturePreviewScreenshotHandler(makeRealCapturer());

        const response = await runHandler(handler);

        expect(browserMock.tabs.sendMessage.mock.calls.map(([, request]) => request.message.command)).not.toContain(
            'crop-and-resize'
        );
        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'inactive-tab',
            })
        );
        expect(response.base64).toBeUndefined();
        expect(activatedListeners.size).toBe(0);
    });

    it('maps concurrent capture errors to busy and removes the activation listener', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, windowId: 11, active: true });
        const imageCapturer = {
            capturePreview: jest.fn().mockRejectedValue(new CaptureBusyError()),
        } as any;
        const handler = new CapturePreviewScreenshotHandler(imageCapturer);

        const response = await runHandler(handler);

        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'busy',
            })
        );
        expect(activatedListeners.size).toBe(0);
    });
});
