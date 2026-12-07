import { asbError } from '@project/common/util/log';
import type ImageCapturer from '@project/extension/src/services/image-capturer';
import { CaptureBusyError, PreviewCaptureCancelledError } from '@project/extension/src/services/image-capturer';
import type {
    CapturePreviewScreenshotMessage,
    CapturePreviewScreenshotResponse,
    Command,
    Message,
    VideoToExtensionCommand,
} from '@project/common';

const inactiveTabResponse: CapturePreviewScreenshotResponse = {
    ok: false,
    reason: 'inactive-tab',
    message: 'Switch back to the video tab to preview another frame.',
};

export default class CapturePreviewScreenshotHandler {
    private readonly _imageCapturer: ImageCapturer;

    constructor(imageCapturer: ImageCapturer) {
        this._imageCapturer = imageCapturer;
    }

    get sender() {
        return 'asbplayer-video';
    }

    get command() {
        return 'capture-preview-screenshot';
    }

    handle(
        command: Command<Message>,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response: CapturePreviewScreenshotResponse) => void
    ) {
        const tabId = sender.tab?.id;
        if (tabId === undefined) {
            sendResponse({
                ok: false,
                reason: 'capture-failed',
                message: 'Cannot capture preview screenshot without a valid tab ID.',
            });
            return;
        }

        const captureCommand = command as VideoToExtensionCommand<CapturePreviewScreenshotMessage>;
        const { maxWidth, maxHeight, rect, frameId, trimBlackBars, decodedVideoFrame } = captureCommand.message;

        void this._capture(
            tabId,
            captureCommand.src,
            { maxWidth, maxHeight, rect, frameId, trimBlackBars },
            decodedVideoFrame
        ).then(sendResponse);
        return true;
    }

    private async _capture(
        tabId: number,
        src: string,
        captureParams: {
            maxWidth: number;
            maxHeight: number;
            rect: CapturePreviewScreenshotMessage['rect'];
            frameId?: string;
            trimBlackBars: boolean;
        },
        decodedVideoFrame?: string
    ): Promise<CapturePreviewScreenshotResponse> {
        let onActivated: ((activeInfo: { tabId: number; windowId: number }) => void) | undefined;
        try {
            const initialTab = await browser.tabs.get(tabId);
            if (!initialTab.active || initialTab.windowId === undefined) {
                return inactiveTabResponse;
            }
            if (decodedVideoFrame !== undefined) {
                return { ok: true, base64: decodedVideoFrame, extension: 'jpeg' };
            }

            const sourceWindowId = initialTab.windowId;
            let ownershipChanged = false;
            onActivated = (activeInfo) => {
                if (activeInfo.windowId === sourceWindowId) {
                    ownershipChanged = true;
                }
            };
            browser.tabs.onActivated.addListener(onActivated);

            const verifyActiveOwnership = async () => {
                if (ownershipChanged) {
                    return false;
                }
                const currentTab = await browser.tabs.get(tabId);
                return !ownershipChanged && Boolean(currentTab.active) && currentTab.windowId === sourceWindowId;
            };

            const base64 = await this._imageCapturer.capturePreview(
                tabId,
                sourceWindowId,
                src,
                captureParams,
                verifyActiveOwnership
            );
            if (ownershipChanged) {
                return inactiveTabResponse;
            }

            return {
                ok: true,
                base64,
                extension: 'jpeg',
            };
        } catch (error) {
            if (error instanceof PreviewCaptureCancelledError) {
                return inactiveTabResponse;
            }

            asbError('recording/preview-screenshot', error);
            const message = error instanceof Error ? error.message : String(error);
            if (error instanceof CaptureBusyError || message.includes('Already capturing visible tab')) {
                return {
                    ok: false,
                    reason: 'busy',
                    message: 'Another screenshot capture is already in progress.',
                };
            }

            return {
                ok: false,
                reason: 'capture-failed',
                message: 'Failed to capture preview frame.',
            };
        } finally {
            if (onActivated !== undefined) {
                browser.tabs.onActivated.removeListener(onActivated);
            }
        }
    }
}
