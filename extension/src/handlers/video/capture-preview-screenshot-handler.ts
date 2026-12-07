import { asbError } from '@project/common/util/log';
import {
    capturePreviewTabFrame,
    stopPreviewTabCapture,
    warmPreviewTabCapture,
} from '@/services/preview-tab-capture-service';
import type ImageCapturer from '@project/extension/src/services/image-capturer';
import { CaptureBusyError, PreviewCaptureCancelledError } from '@project/extension/src/services/image-capturer';
import type {
    CapturePreviewScreenshotMessage,
    CapturePreviewScreenshotResponse,
    Command,
    ExtensionToVideoCommand,
    Message,
    PreviewScreenshotOverlayMessage,
    StopPreviewTabCaptureMessage,
    VideoToExtensionCommand,
} from '@project/common';

const inactiveTabResponse: CapturePreviewScreenshotResponse = {
    ok: false,
    reason: 'inactive-tab',
    message: 'Switch back to the video tab to preview another frame.',
};

export class StopPreviewTabCaptureHandler {
    readonly sender = 'asbplayer-video';
    readonly command = 'stop-preview-tab-capture';

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender, reply: () => void) {
        const tabId = sender.tab?.id;
        if (tabId === undefined) return;
        const { sessionId } = command.message as StopPreviewTabCaptureMessage;
        void stopPreviewTabCapture(tabId, sessionId).finally(reply);
        return true;
    }
}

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
        sendResponse: (response?: CapturePreviewScreenshotResponse) => void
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
        const { maxWidth, maxHeight, rect, frameId, trimBlackBars, decodedVideoFrame, requestId, dockedSessionId } =
            captureCommand.message;

        if (captureCommand.message.warmup && dockedSessionId) {
            void browser.tabs
                .get(tabId)
                .then(async (tab) => {
                    if (!tab.active || tab.windowId === undefined) return;
                    await warmPreviewTabCapture(
                        tabId,
                        tab.windowId,
                        captureCommand.src,
                        dockedSessionId,
                        captureCommand.message
                    );
                })
                .then(
                    () => sendResponse(),
                    () => sendResponse()
                );
            return true;
        }

        void this._capture(
            tabId,
            captureCommand.src,
            { maxWidth, maxHeight, rect, frameId, trimBlackBars },
            requestId,
            decodedVideoFrame,
            captureCommand.message.preferScreenshot ? undefined : dockedSessionId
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
        requestId: string,
        decodedVideoFrame?: string,
        dockedSessionId?: string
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
                    if (dockedSessionId) void stopPreviewTabCapture(tabId, dockedSessionId);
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

            const sendOverlayCommand = (command: PreviewScreenshotOverlayMessage['command']) => {
                const message: ExtensionToVideoCommand<PreviewScreenshotOverlayMessage> = {
                    sender: 'asbplayer-extension-to-video',
                    message: { command, requestId },
                    src,
                };
                return browser.tabs.sendMessage(tabId, message);
            };
            if (dockedSessionId) {
                try {
                    if (!(await verifyActiveOwnership())) return inactiveTabResponse;
                    if ((await sendOverlayCommand('prepare-preview-screenshot')) !== true) {
                        throw new Error('The preview frame is no longer ready for capture.');
                    }
                    if (!(await verifyActiveOwnership())) return inactiveTabResponse;
                    const result = await capturePreviewTabFrame(
                        tabId,
                        sourceWindowId,
                        src,
                        dockedSessionId,
                        captureParams
                    );
                    if (!(await verifyActiveOwnership())) return inactiveTabResponse;
                    if (result) return { ok: true, base64: result, extension: 'jpeg' };
                } finally {
                    await sendOverlayCommand('restore-preview-screenshot').catch(() => undefined);
                }
            }

            const base64 = await this._imageCapturer.capturePreview(tabId, sourceWindowId, src, captureParams, {
                verifyActiveOwnership,
                prepare: async () => {
                    if ((await sendOverlayCommand('prepare-preview-screenshot')) !== true) {
                        throw new Error('The preview frame is no longer ready for capture.');
                    }
                },
                restore: async () => {
                    await sendOverlayCommand('restore-preview-screenshot').catch(() => undefined);
                },
            });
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
