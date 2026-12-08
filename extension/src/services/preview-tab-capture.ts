import type { StartPreviewTabCaptureMessage } from '@project/common';
import { bufferToBase64 } from '@project/common/base64';
import { resizeCanvas, trimBlackBarsFromCanvas } from '@project/common';
import { cropDimensions } from '@/services/animated-webp-capture';

export class PreviewTabCapture {
    private readonly _reader: ReadableStreamDefaultReader<VideoFrame>;
    private readonly _track: MediaStreamTrack;
    private readonly _pump: Promise<void>;
    private _latest?: VideoFrame;
    private _onFrame?: (frame?: VideoFrame) => void;

    static async start(request: StartPreviewTabCaptureMessage) {
        const { streamId, viewport } = request;
        if (!streamId) throw new Error('The preview needs a tab capture stream ID');
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                // @ts-expect-error Chrome's tab capture constraints are not in the DOM declarations.
                mandatory: {
                    chromeMediaSource: 'tab',
                    chromeMediaSourceId: streamId,
                    maxWidth: Math.round(viewport.width * viewport.devicePixelRatio),
                    maxHeight: Math.round(viewport.height * viewport.devicePixelRatio),
                },
            },
        });
        try {
            return new PreviewTabCapture(stream);
        } catch (error) {
            stream.getTracks().forEach((track) => track.stop());
            throw error;
        }
    }

    private constructor(stream: MediaStream) {
        const [track] = stream.getVideoTracks();
        if (!track) throw new Error('No video track was available for preview');
        const Processor = (
            window as Window & {
                MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack; maxBufferSize: number }) => {
                    readable: ReadableStream<VideoFrame>;
                };
            }
        ).MediaStreamTrackProcessor;
        if (!Processor) throw new Error('MediaStreamTrackProcessor is unavailable');
        this._track = track;
        this._reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader();
        this._pump = this._readFrames();
    }

    private async _readFrames() {
        try {
            while (this._track.readyState === 'live') {
                const { value, done } = await this._reader.read();
                if (done || !value) break;
                this._latest?.close();
                this._latest = value;
                this._onFrame?.(value);
            }
        } catch {
            // A stopped track can reject a pending read.
        } finally {
            this._latest?.close();
            this._latest = undefined;
            this._onFrame?.();
        }
    }

    private _frame(allowAlreadyCaptured: boolean) {
        if (allowAlreadyCaptured && this._latest) return Promise.resolve(this._latest.clone());

        return new Promise<VideoFrame | undefined>((resolve) => {
            const timeout = setTimeout(() => this._onFrame?.(), 220);
            this._onFrame = (frame) => {
                clearTimeout(timeout);
                this._onFrame = undefined;
                resolve(frame?.clone());
            };
        });
    }

    async capture(request: StartPreviewTabCaptureMessage) {
        const { rect, viewport, maxWidth, maxHeight, trimBlackBars } = request;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Frame preview canvas is unavailable');

        // A stream created after the seek paints can use its first frame. A warmed stream needs a frame
        // delivered after this request so an image queued during the seek cannot replace the selection.
        const frame = await this._frame(request.streamId !== undefined);
        if (!frame) return undefined;

        try {
            const { sx, sy, sw, sh, dw, dh } = cropDimensions(
                frame.displayWidth,
                frame.displayHeight,
                viewport,
                rect,
                trimBlackBars ? 0 : maxWidth,
                trimBlackBars ? 0 : maxHeight
            );
            canvas.width = dw;
            canvas.height = dh;
            context.drawImage(frame, sx, sy, sw, sh, 0, 0, dw, dh);
        } finally {
            frame.close();
        }

        if (trimBlackBars) {
            trimBlackBarsFromCanvas(canvas, context);
            await resizeCanvas(canvas, context, maxWidth, maxHeight);
        }

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        if (!blob) throw new Error('Failed to encode the preview frame');
        return bufferToBase64(await blob.arrayBuffer());
    }

    async stop() {
        this._track.stop();
        await this._reader.cancel().catch(() => undefined);
        await this._pump;
    }
}
