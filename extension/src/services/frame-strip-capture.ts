import type { FrameStripCaptureRequest, RecordedFrameStrip } from '@project/common';
import { resizeCanvas, trimBlackBarsFromCanvas } from '@project/common';
import { bufferToBase64 } from '@project/common/base64';
import { asbError } from '@project/common/util/log';
import AudioRecorder from '@/services/audio-recorder';
import type { ArmedAnimatedWebpCapture } from '@/services/animated-webp-capture';
import { cropDimensions } from '@/services/animated-webp-capture';

const maxFps = 10;
const maxFrameCount = 80;
const maxStripBytes = 24 * 1024 * 1024;
const maxCachedStrips = 2;
const unclaimedStripTtlMs = 15 * 60 * 1000;

interface CapturedFrame {
    timestampMs: number;
    blob: Blob;
}

const strips = new Map<
    string,
    { frames: readonly CapturedFrame[]; tabId: number; expiry?: ReturnType<typeof setTimeout> }
>();

export const releaseFrameStrip = (captureId: string, tabId: number | undefined) => {
    const strip = strips.get(captureId);
    if (!strip || strip.tabId !== tabId) return;
    clearTimeout(strip.expiry);
    strips.delete(captureId);
};

export function releaseTabFrameStrips(tabId: number) {
    for (const [captureId, strip] of strips) {
        if (strip.tabId === tabId) releaseFrameStrip(captureId, tabId);
    }
}

export function claimFrameStrip(captureId: string, tabId: number | undefined) {
    const strip = strips.get(captureId);
    if (!strip || strip.tabId !== tabId) return false;
    clearTimeout(strip.expiry);
    strip.expiry = undefined;
    return true;
}

export const getFrameStripFrame = async (captureId: string, index: number, tabId: number | undefined) => {
    const strip = strips.get(captureId);
    if (!strip || strip.tabId !== tabId || !Number.isInteger(index)) return undefined;
    const frame = strip.frames[index];
    if (!frame) return undefined;
    return { base64: bufferToBase64(await frame.blob.arrayBuffer()), timestampMs: frame.timestampMs };
};

function cacheFrames(
    captureId: string,
    tabId: number,
    frames: readonly CapturedFrame[]
): RecordedFrameStrip | undefined {
    if (frames.length < 2) return undefined;
    releaseFrameStrip(captureId, tabId);

    if (strips.size >= maxCachedStrips) return undefined;

    strips.set(captureId, {
        tabId,
        frames,
        expiry: setTimeout(() => releaseFrameStrip(captureId, tabId), unclaimedStripTtlMs),
    });
    return { captureId, timestampsMs: frames.map((frame) => frame.timestampMs) };
}

async function drawFrame(
    frame: VideoFrame,
    canvas: HTMLCanvasElement,
    context: CanvasRenderingContext2D,
    request: FrameStripCaptureRequest
) {
    const { viewport, rect, cropScreenshot, trimBlackBars, maxWidth, maxHeight } = request;

    try {
        if (cropScreenshot || trimBlackBars) {
            const { sx, sy, sw, sh, dw, dh } = cropDimensions(
                frame.displayWidth,
                frame.displayHeight,
                viewport,
                rect,
                trimBlackBars ? 0 : maxWidth,
                trimBlackBars ? 0 : maxHeight
            );
            if (canvas.width !== dw) canvas.width = dw;
            if (canvas.height !== dh) canvas.height = dh;
            context.drawImage(frame, sx, sy, sw, sh, 0, 0, dw, dh);
        } else {
            if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
            if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
            context.drawImage(frame, 0, 0);
        }
    } finally {
        frame.close();
    }

    if (trimBlackBars) {
        trimBlackBarsFromCanvas(canvas, context);
        await resizeCanvas(canvas, context, maxWidth, maxHeight);
    }

    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

function collectFrames(
    videoTrack: MediaStreamTrack,
    request: FrameStripCaptureRequest,
    durationMs: number,
    audioStartedAtMs: number,
    mediaAtAudioStartMs: number
): () => readonly CapturedFrame[] {
    const { MediaStreamTrackProcessor: Processor } = window as Window & {
        MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack; maxBufferSize: number }) => {
            readable: ReadableStream<VideoFrame>;
        };
    };
    if (!Processor) throw new Error('MediaStreamTrackProcessor is unavailable');

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: request.trimBlackBars });
    if (!context) throw new Error('Frame capture canvas is unavailable');

    const reader = new Processor({ track: videoTrack, maxBufferSize: 1 }).readable.getReader();
    const fps = Math.min(maxFps, Math.max(1, request.fps));
    let intervalMs = Math.max(1000 / fps, durationMs / maxFrameCount);
    let stopped = false;
    let frames: CapturedFrame[] = [];
    let frameBytes = 0;
    let origin: { timestampUs: number; elapsedMs: number } | undefined;
    let lastCapturedElapsedMs: number | undefined;
    let discardArmedFrame = true;

    const pump = async () => {
        while (!stopped && frames.length < maxFrameCount) {
            const { value: frame, done } = await reader.read();
            if (done || !frame) break;

            // The prearmed track can still hold the last frame painted before the mining seek.
            if (discardArmedFrame) {
                discardArmedFrame = false;
                frame.close();
                continue;
            }

            origin ??= { timestampUs: frame.timestamp, elapsedMs: Math.max(0, performance.now() - audioStartedAtMs) };
            const elapsedMs = origin.elapsedMs + (frame.timestamp - origin.timestampUs) / 1000;
            // Group by time slot so compositor jitter around 100 ms does not drop every other frame.
            const slot = Math.floor((elapsedMs - origin.elapsedMs + 8) / intervalMs);
            const lastSlot =
                lastCapturedElapsedMs === undefined
                    ? -1
                    : Math.floor((lastCapturedElapsedMs - origin.elapsedMs + 8) / intervalMs);
            const timestampMs = Math.round(mediaAtAudioStartMs + elapsedMs * request.playbackRate);
            if (stopped || elapsedMs >= durationMs || timestampMs >= request.captureEndMs || slot <= lastSlot) {
                frame.close();
                continue;
            }

            const blob = await drawFrame(frame, canvas, context, request);
            if (stopped || !blob || blob.size > maxStripBytes) continue;

            if (frameBytes + blob.size > maxStripBytes) {
                // Thin the whole strip so a long or high-resolution clip still covers later times.
                frames = frames.filter((_, index) => index % 2 === 0);
                frameBytes = frames.reduce((bytes, frame) => bytes + frame.blob.size, 0);
                intervalMs *= 2;
            }

            if (frameBytes + blob.size > maxStripBytes) continue;
            frames.push({ timestampMs, blob });
            frameBytes += blob.size;
            lastCapturedElapsedMs = elapsedMs;

            // Pace sampling across the full interval before large frames force the strip to be thinned.
            const averageFrameBytes = frameBytes / frames.length;
            const estimatedFrameCount = Math.max(2, Math.floor(maxStripBytes / averageFrameBytes));
            intervalMs = Math.max(intervalMs, durationMs / estimatedFrameCount);
        }
    };

    void pump().catch((error) => {
        if (!stopped) asbError('recording/frame-strip', error);
    });

    return () => {
        stopped = true;
        void reader.cancel().catch(() => undefined);
        return frames;
    };
}

export async function startFrameStripCapture(
    capture: ArmedAnimatedWebpCapture,
    request: FrameStripCaptureRequest,
    { durationMs, captureId, tabId }: { durationMs: number; captureId: string; tabId: number }
) {
    const { stream, videoTrack, audioTrack } = capture;
    const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
    const audioRecorder = new AudioRecorder();
    const audioStartedAtMs = performance.now();
    const { mediaTimestampMs, clockTimestampMs } = request.playbackClock;
    const mediaAtAudioStartMs =
        mediaTimestampMs + (performance.timeOrigin + audioStartedAtMs - clockTimestampMs) * request.playbackRate;

    try {
        if (!audioTrack) throw new Error('No audio track was available for recording');
        await audioRecorder.start(new MediaStream([audioTrack]));
    } catch (error) {
        stopTracks();
        throw error;
    }

    let stopCollecting: (() => readonly CapturedFrame[]) | undefined;
    try {
        stopCollecting = collectFrames(videoTrack, request, durationMs, audioStartedAtMs, mediaAtAudioStartMs);
    } catch (error) {
        asbError('recording/frame-strip', error);
    }

    const deadline = new AbortController();
    const stop = () => deadline.abort();
    const timer = setTimeout(stop, Math.max(0, durationMs - (performance.now() - audioStartedAtMs)));

    const result = new Promise<{ audioBase64: string; frameStrip?: RecordedFrameStrip }>((resolve) => {
        deadline.signal.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                // Stop both tracks before waiting for either encoding or message delivery.
                const audio = audioRecorder.stop();
                const frames = stopCollecting?.() ?? [];
                stopTracks();
                resolve(
                    audio.then((audioBase64) => ({ audioBase64, frameStrip: cacheFrames(captureId, tabId, frames) }))
                );
            },
            { once: true }
        );
    });

    return { stop, result };
}
