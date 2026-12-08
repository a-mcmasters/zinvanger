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

interface PreviewTabCapture {
    verifyActiveOwnership(): Promise<boolean>;
    prepare?(): Promise<void>;
    restore?(): Promise<void>;
}

const captureRateMarginMs = 50;

export default class ImageCapturer {
    private readonly settings: SettingsProvider;
    private imageBase64Promise: Promise<string> | undefined;
    private imageBase64Resolve: ((value: string) => void) | undefined;
    private imageBase64Reject: ((error: any) => void) | undefined;
    private lastCaptureTimeoutId?: ReturnType<typeof setTimeout>;

    private _capturing = false;
    private _tabCapture?: Promise<void>;
    private _lastCaptureTimestampMs = 0;
    private _lastImageBase64?: string;
    private readonly _miningRetakes = new Map<string, { image?: Promise<string | undefined> }>();

    constructor(settings: SettingsProvider) {
        this.settings = settings;
    }

    trackMiningRetakes(tabId: number, src: string) {
        const key = JSON.stringify([tabId, src]);
        const mine: { image?: Promise<string | undefined> } = {};
        this._miningRetakes.set(key, mine);
        return {
            latest: () => mine.image,
            release: () => {
                if (this._miningRetakes.get(key) === mine) this._miningRetakes.delete(key);
            },
        };
    }

    rememberMiningRetake(tabId: number, src: string, image: Promise<string>) {
        const mine = this._miningRetakes.get(JSON.stringify([tabId, src]));
        if (mine) {
            const previous = mine.image;
            mine.image = image.catch(() => previous);
        }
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

    captureTab(tabId: number): Promise<string> {
        return this._captureTab(() =>
            captureVisibleTab(tabId, (windowId) => this._capturePixels(() => captureVisibleWindow(windowId)))
        );
    }

    async capturePreview(
        tabId: number,
        windowId: number,
        src: string,
        captureParams: ImageCaptureParams,
        preview?: PreviewTabCapture
    ): Promise<string> {
        if (this._capturing || this._tabCapture) {
            throw new CaptureBusyError();
        }

        const verifyActiveOwnership = async () => {
            if (preview && !(await preview.verifyActiveOwnership())) {
                throw new PreviewCaptureCancelledError();
            }
        };
        const dataUrl = await this._captureTab(async () => {
            if (preview) await verifyActiveOwnership();
            try {
                if (preview?.prepare) {
                    await preview.prepare();
                    await verifyActiveOwnership();
                }
                const dataUrl = await this._capturePixels(() => captureVisibleWindow(windowId));
                if (preview) await verifyActiveOwnership();
                return dataUrl;
            } finally {
                await preview?.restore?.();
            }
        });
        if (preview) await verifyActiveOwnership();
        const croppedDataUrl = await this._cropAndResize(dataUrl, tabId, src, captureParams);
        if (preview) await verifyActiveOwnership();
        return croppedDataUrl.substring(croppedDataUrl.indexOf(',') + 1);
    }

    private _captureTab<T>(capture: () => Promise<T>): Promise<T> {
        const previous = this._tabCapture;
        const run = async () => {
            if (previous) await previous;
            const waitMs = this._captureRateLimitWaitMs();
            if (waitMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
            return capture();
        };
        const result = run();
        const reservation = result.then(
            () => undefined,
            () => undefined
        );
        this._tabCapture = reservation;
        void reservation.then(() => {
            if (this._tabCapture === reservation) this._tabCapture = undefined;
        });
        return result;
    }

    private _capturePixels(capture: () => Promise<string>): Promise<string> {
        this._lastCaptureTimestampMs = Date.now();
        return capture();
    }

    private _captureRateLimitWaitMs(): number {
        if (this._lastCaptureTimestampMs === 0) {
            return 0;
        }

        const tabsApi = browser.tabs as { MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND?: number } | undefined;
        const maxCallsPerSecond = tabsApi?.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND ?? 2;
        if (!Number.isFinite(maxCallsPerSecond) || maxCallsPerSecond <= 0) {
            return 0;
        }

        const minIntervalMs = Math.ceil(1000 / maxCallsPerSecond) + captureRateMarginMs;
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
        const capture = async () => {
            this._capturing = true;
            try {
                const decodedFrame = await prepare?.();
                let base64 = decodedFrame;
                if (base64 === undefined) {
                    const dataUrl = await this.captureTab(tabId);
                    base64 = (await this._cropAndResize(dataUrl, tabId, src, captureParams)).split(',')[1];
                }
                this._lastImageBase64 = base64;
                resolve(base64);
            } catch (error) {
                reject(error);
            } finally {
                this._capturing = false;
                this.imageBase64Promise = undefined;
                this.imageBase64Resolve = undefined;
                this.imageBase64Reject = undefined;
                this.lastCaptureTimeoutId = undefined;
            }
        };
        clearTimeout(this.lastCaptureTimeoutId);
        this.lastCaptureTimeoutId = setTimeout(() => void capture(), delay);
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
