import { asbError } from '@project/common/util/log';
import type ImageCapturer from '@project/extension/src/services/image-capturer';
import type {
    CapturePreviewScreenshotMessage,
    CapturePreviewScreenshotResponse,
    Command,
    Message,
    VideoToExtensionCommand,
} from '@project/common';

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
        const { maxWidth, maxHeight, rect, frameId, trimBlackBars } = captureCommand.message;

        void this._capture(tabId, captureCommand.src, { maxWidth, maxHeight, rect, frameId, trimBlackBars }).then(
            sendResponse
        );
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
        }
    ): Promise<CapturePreviewScreenshotResponse> {
        try {
            const tab = await browser.tabs.get(tabId);
            if (!tab.active) {
                return {
                    ok: false,
                    reason: 'inactive-tab',
                    message: 'Switch back to the video tab to preview another frame.',
                };
            }

            const base64 = await this._imageCapturer.capture(tabId, src, 0, captureParams);
            return {
                ok: true,
                base64,
                extension: 'jpeg',
            };
        } catch (error) {
            asbError('recording/preview-screenshot', error);
            const message = error instanceof Error ? error.message : String(error);
            if (message.includes('Already capturing visible tab')) {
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
        }
    }
}
