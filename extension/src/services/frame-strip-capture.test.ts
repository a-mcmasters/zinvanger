import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Blob } from 'node:buffer';
import type { FrameStripCaptureRequest } from '@project/common';
import { getFrameStripFrame, releaseFrameStrip, startFrameStripCapture } from '@/services/frame-strip-capture';

const stopAudio = jest.fn(async () => 'recorded-audio');
const stopVideoTrack = jest.fn();
const stopAudioTrack = jest.fn();
const cancelReader = jest.fn(async () => undefined);
const readFrame = jest.fn<() => Promise<unknown>>();

jest.mock('@/services/audio-recorder', () => ({
    __esModule: true,
    default: class {
        async start() {}
        stop() {
            return stopAudio();
        }
    },
}));

const request: FrameStripCaptureRequest = {
    kind: 'frames',
    fps: 10,
    captureStartMs: 2000,
    playbackRate: 1.5,
    maxWidth: 0,
    maxHeight: 0,
    trimBlackBars: false,
    cropScreenshot: false,
    viewport: { width: 320, height: 240, devicePixelRatio: 1 },
    rect: { left: 0, top: 0, width: 320, height: 240 },
};

function capture() {
    return startFrameStripCapture(
        {
            stream: new MediaStream(),
            audioTrack: new MediaStreamTrack(),
            videoTrack: new MediaStreamTrack(),
            fps: 10,
            quality: 0.9,
            frameStrip: true,
        },
        request,
        { durationMs: 500, captureId: 'strip', tabId: 7 }
    );
}

describe('timed frame strip', () => {
    const restore: (() => void)[] = [];

    function replace(target: object, key: PropertyKey, value: unknown) {
        const original = Object.getOwnPropertyDescriptor(target, key);
        Object.defineProperty(target, key, { configurable: true, value });
        restore.push(() => {
            if (original) Object.defineProperty(target, key, original);
            else Reflect.deleteProperty(target, key);
        });
    }

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        readFrame.mockReset();
        replace(window, 'MediaStreamTrack', class {});
        replace(
            window,
            'MediaStream',
            class {
                getTracks() {
                    return [{ stop: stopVideoTrack }, { stop: stopAudioTrack }];
                }
            }
        );
        replace(
            window,
            'MediaStreamTrackProcessor',
            class {
                readonly readable = { getReader: () => ({ read: readFrame, cancel: cancelReader }) };
            }
        );
        replace(HTMLCanvasElement.prototype, 'getContext', () => ({ drawImage: jest.fn() }));
        replace(HTMLCanvasElement.prototype, 'toBlob', (callback: (blob: Blob) => void) =>
            callback(new Blob(['frame']))
        );
    });

    afterEach(() => {
        releaseFrameStrip('strip', 7);
        for (const restoreProperty of restore.reverse()) restoreProperty();
        restore.length = 0;
        jest.useRealTimers();
    });

    it('stops audio on time even when the video reader is stalled', async () => {
        readFrame.mockImplementation(() => new Promise(() => {}));
        const active = await capture();

        await jest.advanceTimersByTimeAsync(499);
        expect(stopAudio).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        await expect(active.result).resolves.toEqual({ audioBase64: 'recorded-audio', frameStrip: undefined });
        expect(stopAudio).toHaveBeenCalledTimes(1);
        expect(stopVideoTrack).toHaveBeenCalledTimes(1);
        expect(stopAudioTrack).toHaveBeenCalledTimes(1);
        expect(cancelReader).toHaveBeenCalledTimes(1);
    });

    it('maps the captured frame times and restricts reads and release to the recording tab', async () => {
        const frame = (timestamp: number) => ({
            done: false,
            value: { timestamp, displayWidth: 320, displayHeight: 240, close: jest.fn() },
        });
        const bufferedBeforeSeek = frame(900_000);
        readFrame
            .mockResolvedValueOnce(bufferedBeforeSeek)
            .mockResolvedValueOnce(frame(1_000_000))
            .mockResolvedValueOnce(frame(1_100_000))
            .mockResolvedValue({ done: true });
        const active = await capture();

        await jest.advanceTimersByTimeAsync(500);
        await expect(active.result).resolves.toMatchObject({
            frameStrip: { captureId: 'strip', timestampsMs: [2000, 2150] },
        });
        expect(bufferedBeforeSeek.value.close).toHaveBeenCalledTimes(1);
        await expect(getFrameStripFrame('strip', 1, 8)).resolves.toBeUndefined();
        releaseFrameStrip('strip', 8);
        await expect(getFrameStripFrame('strip', 1, 7)).resolves.toEqual({ base64: 'ZnJhbWU=', timestampMs: 2150 });
        releaseFrameStrip('strip', 7);
        await expect(getFrameStripFrame('strip', 1, 7)).resolves.toBeUndefined();
    });
});
