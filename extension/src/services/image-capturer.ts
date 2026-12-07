import type { CropAndResizeMessage, ExtensionToVideoCommand, ImageCaptureParams, RectModel } from '@project/common';
import type { SettingsProvider } from '@project/common/settings';
import { captureVisibleTab, captureVisibleWindow } from '@project/extension/src/services/capture-visible-tab';

export interface CaptureOptions {
    maxWidth: number;
    maxHeight: number;
    rect: RectModel;
    frameId?: string;
}

export class CaptureBusyError extends Error {
    constructor(message = 'Already capturing visible tab') {
        super(message);
        this.name = 'CaptureBusyError';
    }
}

export class PreviewCaptureCancelledError extends Error {
    constructor(message = 'Preview capture cancelled because tab ownership changed') {
        super(message);
        this.name = 'PreviewCaptureCancelledError';
    }
}

const previewCaptureRateMarginMs = 50;

export default class ImageCapturer {
    private readonly settings: SettingsProvider;
    private imageBase64Promise: Promise<string> | undefined;
    private imageBase64Resolve: ((value: string) => void) | undefined;
    private imageBase64Reject: ((error: any) => void) | undefined;
    private lastCaptureTimeoutId?: ReturnType<typeof setTimeout>;

    private _capturing = false;
    private _capturingPreview = false;
    private _lastCaptureTimestampMs = 0;
    private _lastImageBase64?: string;

    constructor(settings: SettingsProvider) {
        this.settings = settings;
    }

    get lastImageBase64() {
        return this._lastImageBase64;
    }

    capture(
        tabId: number,
        src: string,
        delay: number,
        captureParams: ImageCaptureParams,
        prepare?: () => Promise<string | undefined>
    ): Promise<string> {
        if (this._capturing) {
            return Promise.reject(new CaptureBusyError());
        }

        this._lastImageBase64 = undefined;

        if (
            this.imageBase64Resolve !== undefined &&
            this.imageBase64Reject !== undefined &&
            this.imageBase64Promise !== undefined
        ) {
            this._captureWithDelay(
                tabId,
                src,
                delay,
                captureParams,
                this.imageBase64Resolve,
                this.imageBase64Reject,
                prepare
            );
            return this.imageBase64Promise;
        }

        this.imageBase64Promise = new Promise((resolve, reject) => {
            this.imageBase64Resolve = resolve;
            this.imageBase64Reject = reject;
            this._captureWithDelay(tabId, src, delay, captureParams, resolve, reject, prepare);
        });

        return this.imageBase64Promise;
    }

    async capturePreview(
        tabId: number,
        windowId: number,
        src: string,
        captureParams: ImageCaptureParams,
        verifyActiveOwnership?: () => Promise<boolean>
    ): Promise<string> {
        if (this._capturing || this._capturingPreview) {
            throw new CaptureBusyError();
        }

        this._capturingPreview = true;
        try {
            const waitMs = this._previewRateLimitWaitMs();
            if (waitMs > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
            }

            if (this._capturing) {
                throw new CaptureBusyError();
            }

            if (verifyActiveOwnership !== undefined && !(await verifyActiveOwnership())) {
                throw new PreviewCaptureCancelledError();
            }

            this._lastCaptureTimestampMs = Date.now();
            const dataUrl = await captureVisibleWindow(windowId);

            if (verifyActiveOwnership !== undefined && !(await verifyActiveOwnership())) {
                throw new PreviewCaptureCancelledError();
            }

            const croppedDataUrl = await this._cropAndResize(dataUrl, tabId, src, captureParams);

            if (verifyActiveOwnership !== undefined && !(await verifyActiveOwnership())) {
                throw new PreviewCaptureCancelledError();
            }

            return croppedDataUrl.substring(croppedDataUrl.indexOf(',') + 1);
        } finally {
            this._capturingPreview = false;
        }
    }

    private _previewRateLimitWaitMs(): number {
        if (this._lastCaptureTimestampMs === 0) {
            return 0;
        }

        const tabsApi = browser.tabs as { MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND?: number } | undefined;
        const maxCallsPerSecond = tabsApi?.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND ?? 2;
        if (!Number.isFinite(maxCallsPerSecond) || maxCallsPerSecond <= 0) {
            return 0;
        }

        const minIntervalMs = Math.ceil(1000 / maxCallsPerSecond) + previewCaptureRateMarginMs;
        return Math.max(0, this._lastCaptureTimestampMs + minIntervalMs - Date.now());
    }

    private _captureWithDelay(
        tabId: number,
        src: string,
        delay: number,
        captureParams: ImageCaptureParams,
        resolve: (value: string) => void,
        reject: (error: any) => void,
        prepare?: () => Promise<string | undefined>
    ) {
        const timeoutId = setTimeout(() => {
            this._capturing = true;
            const capture = async () => {
                const base64 = await prepare?.();
                if (base64 !== undefined) return { kind: 'decoded-frame', base64 } as const;

                this._lastCaptureTimestampMs = Date.now();
                return { kind: 'tab', dataUrl: await captureVisibleTab(tabId) } as const;
            };
            capture()
                .then(async (image) => {
                    try {
                        this._capturing = false;

                        if (timeoutId !== this.lastCaptureTimeoutId) {
                            // The promise was already resolved by another call to capture with a shorter delay
                            return;
                        }

                        const base64 =
                            image.kind === 'decoded-frame'
                                ? image.base64
                                : (await this._cropAndResize(image.dataUrl, tabId, src, captureParams)).split(',')[1];

                        if (timeoutId !== this.lastCaptureTimeoutId) {
                            // The promise was already resolved by another call to capture with a shorter delay
                            return;
                        }

                        this._lastImageBase64 = base64;
                        resolve(this._lastImageBase64);
                    } catch (e) {
                        reject(e);
                    }
                })
                .catch(reject)
                .finally(() => {
                    this._capturing = false;
                    this.imageBase64Promise = undefined;
                    this.imageBase64Resolve = undefined;
                    this.imageBase64Reject = undefined;
                    this.lastCaptureTimeoutId = undefined;
                });
        }, delay);
        this.lastCaptureTimeoutId = timeoutId;
    }

    private async _cropAndResize(
        dataUrl: string,
        tabId: number,
        src: string,
        imageCaptureParams: ImageCaptureParams
    ): Promise<string> {
        const cropScreenshot = await this.settings.getSingle('streamingCropScreenshot');

        // Trimming black bars only makes sense on the video area, so it implies cropping to the video
        if (!cropScreenshot && !imageCaptureParams.trimBlackBars) {
            return dataUrl;
        }

        const cropAndResizeCommand: ExtensionToVideoCommand<CropAndResizeMessage> = {
            sender: 'asbplayer-extension-to-video',
            message: { command: 'crop-and-resize', dataUrl, ...imageCaptureParams },
            src: src,
        };

        const response = await browser.tabs.sendMessage(tabId, cropAndResizeCommand);
        return response.dataUrl;
    }
}
