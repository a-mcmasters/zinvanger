import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
    AudioClip,
    MIN_AUDIO_TRIM_DURATION_MS,
    clampAudioTrimRange,
    encodeTrimmedWav,
} from '@project/common/audio-clip';
import type { DecodedAudio } from '@project/common/audio-clip';

const makeDecodedAudio = (sampleRate: number, durationMs: number, channelValues: number[][]): DecodedAudio => ({
    sampleRate,
    numberOfChannels: channelValues.length,
    length: channelValues[0].length,
    durationMs,
    channels: channelValues.map((values) => new Float32Array(values)),
});

const readAscii = (view: DataView, offset: number, length: number) => {
    let text = '';
    for (let i = 0; i < length; ++i) {
        text += String.fromCharCode(view.getUint8(offset + i));
    }
    return text;
};

const blobToArrayBuffer = async (blob: Blob): Promise<ArrayBuffer> => {
    if (typeof blob.arrayBuffer === 'function') {
        return blob.arrayBuffer();
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(blob);
    });
};

describe('clampAudioTrimRange', () => {
    it('keeps end fixed when clamping start', () => {
        expect(
            clampAudioTrimRange({
                startMs: 1950,
                endMs: 2000,
                durationMs: 3000,
                activeThumb: 'start',
            })
        ).toEqual({ startMs: 1900, endMs: 2000 });
    });

    it('keeps start fixed when clamping end', () => {
        expect(
            clampAudioTrimRange({
                startMs: 1000,
                endMs: 1050,
                durationMs: 3000,
                activeThumb: 'end',
            })
        ).toEqual({ startMs: 1000, endMs: 1100 });
    });

    it('clamps values to [0, durationMs] and enforces minimum duration', () => {
        expect(
            clampAudioTrimRange({
                startMs: -50,
                endMs: 5000,
                durationMs: 2500,
            })
        ).toEqual({ startMs: 0, endMs: 2500 });
        expect(
            clampAudioTrimRange({
                startMs: 2450,
                endMs: 2500,
                durationMs: 2500,
            })
        ).toEqual({ startMs: 2500 - MIN_AUDIO_TRIM_DURATION_MS, endMs: 2500 });
    });
});

describe('encodeTrimmedWav', () => {
    it('encodes only the requested [startMs, endMs] PCM slice into a valid WAV blob', async () => {
        // 10 Hz sample rate => 1 sample per 100 ms; 10 samples => 1000 ms
        const left = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
        const right = [0, -0.1, -0.2, -0.3, -0.4, -0.5, -0.6, -0.7, -0.8, -0.9];
        const decoded = makeDecodedAudio(10, 1000, [left, right]);

        // Slice [200ms, 600ms] => frames 2, 3, 4, 5 (4 frames * 2 channels * 2 bytes = 16 bytes)
        const wavBlob = encodeTrimmedWav(decoded, 200, 600);
        expect(wavBlob.type).toBe('audio/wav');
        const buffer = await blobToArrayBuffer(wavBlob);
        expect(buffer.byteLength).toBe(44 + 16);

        const view = new DataView(buffer);
        expect(readAscii(view, 0, 4)).toBe('RIFF');
        expect(view.getUint32(4, true)).toBe(36 + 16);
        expect(readAscii(view, 8, 4)).toBe('WAVE');
        expect(readAscii(view, 12, 4)).toBe('fmt ');
        expect(view.getUint16(20, true)).toBe(1);
        expect(view.getUint16(22, true)).toBe(2);
        expect(view.getUint32(24, true)).toBe(10);
        expect(readAscii(view, 36, 4)).toBe('data');
        expect(view.getUint32(40, true)).toBe(16);

        // First trimmed frame is frame 2: left=0.2, right=-0.2
        expect(view.getInt16(44, true)).toBe(Math.round(0.2 * 0x7fff));
        expect(view.getInt16(46, true)).toBe(Math.round(-0.2 * 0x8000));
        // Last trimmed frame is frame 5: left=0.5, right=-0.5
        expect(view.getInt16(56, true)).toBe(Math.round(0.5 * 0x7fff));
        expect(view.getInt16(58, true)).toBe(Math.round(-0.5 * 0x8000));
    });

    it('throws when the trimmed range has no frames', () => {
        const decoded = makeDecodedAudio(10, 1000, [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]]);
        expect(() => encodeTrimmedWav(decoded, 500, 500)).toThrow();
    });
});

describe('AudioClip.fromTrimmedAudio', () => {
    const originalAudio = globalThis.Audio;
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    afterEach(() => {
        globalThis.Audio = originalAudio;
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
        jest.restoreAllMocks();
    });

    it('plays and exports the same trimmed WAV blob and cleans up on stop', async () => {
        const decoded = makeDecodedAudio(100, 1000, [Array.from({ length: 100 }, (_, i) => i / 100)]);
        const clip = AudioClip.fromTrimmedAudio('episode.srt', 1000, decoded, 200, 700);
        expect(clip.name).toBe('episode_1200.wav');
        expect(clip.extension).toBe('wav');

        const createdBlobs: Blob[] = [];
        const revokedUrls: string[] = [];
        URL.createObjectURL = jest.fn((blob: Blob) => {
            createdBlobs.push(blob);
            return 'blob:trimmed-preview';
        });
        URL.revokeObjectURL = jest.fn((url: string) => {
            revokedUrls.push(url);
        });

        const pauseMock = jest.fn();
        const loadMock = jest.fn();
        const playMock = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
        const removeAttributeMock = jest.fn();

        class FakeAudio {
            src = '';
            preload = '';
            onended: (() => void) | null = null;
            onerror: (() => void) | null = null;
            play = playMock;
            pause = pauseMock;
            load = loadMock;
            removeAttribute = removeAttributeMock;
        }
        globalThis.Audio = FakeAudio as unknown as typeof Audio;

        const onPlay = jest.fn();
        const onPause = jest.fn();
        clip.onEvent('play', onPlay);
        clip.onEvent('pause', onPause);

        await clip.play();
        expect(clip.playing).toBe(true);
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(createdBlobs).toHaveLength(1);

        const exportedBlob = await clip.blob();
        expect(exportedBlob).toBe(createdBlobs[0]);

        clip.stop();
        expect(clip.playing).toBe(false);
        expect(onPause).toHaveBeenCalledTimes(1);
        expect(pauseMock).toHaveBeenCalledTimes(1);
        expect(revokedUrls).toEqual(['blob:trimmed-preview']);
    });
});
