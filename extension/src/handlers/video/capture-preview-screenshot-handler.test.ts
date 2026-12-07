import CapturePreviewScreenshotHandler from '@project/extension/src/handlers/video/capture-preview-screenshot-handler';

const browserMock = {
    tabs: {
        get: jest.fn(),
    },
};

(globalThis as { browser?: unknown }).browser = browserMock;

const makeCommand = () => ({
    sender: 'asbplayer-video',
    src: 'https://example.com/video.mp4',
    message: {
        command: 'capture-preview-screenshot',
        maxWidth: 640,
        maxHeight: 360,
        rect: { left: 0, top: 0, width: 640, height: 360 },
        trimBlackBars: false,
    },
});

describe('CapturePreviewScreenshotHandler', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('captures and returns the cropped image when the source tab is active', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, active: true });
        const imageCapturer = { capture: jest.fn().mockResolvedValue('preview-base64') } as any;
        const handler = new CapturePreviewScreenshotHandler(imageCapturer);

        const response = await new Promise((resolve) => {
            const asyncReply = handler.handle(makeCommand(), { tab: { id: 7 } } as any, resolve);
            expect(asyncReply).toBe(true);
        });

        expect(imageCapturer.capture).toHaveBeenCalledWith(7, 'https://example.com/video.mp4', 0, {
            maxWidth: 640,
            maxHeight: 360,
            rect: { left: 0, top: 0, width: 640, height: 360 },
            frameId: undefined,
            trimBlackBars: false,
        });
        expect(response).toEqual({
            ok: true,
            base64: 'preview-base64',
            extension: 'jpeg',
        });
    });

    it('rejects with inactive-tab without capturing when the source tab is not active', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, active: false });
        const imageCapturer = { capture: jest.fn() } as any;
        const handler = new CapturePreviewScreenshotHandler(imageCapturer);

        const response = await new Promise((resolve) => {
            handler.handle(makeCommand(), { tab: { id: 7 } } as any, resolve);
        });

        expect(imageCapturer.capture).not.toHaveBeenCalled();
        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'inactive-tab',
            })
        );
    });

    it('maps concurrent capture errors to busy', async () => {
        browserMock.tabs.get.mockResolvedValue({ id: 7, active: true });
        const imageCapturer = {
            capture: jest.fn().mockRejectedValue(new Error('Already capturing visible tab')),
        } as any;
        const handler = new CapturePreviewScreenshotHandler(imageCapturer);

        const response = await new Promise((resolve) => {
            handler.handle(makeCommand(), { tab: { id: 7 } } as any, resolve);
        });

        expect(response).toEqual(
            expect.objectContaining({
                ok: false,
                reason: 'busy',
            })
        );
    });
});
