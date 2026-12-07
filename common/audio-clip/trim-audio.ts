export const MIN_AUDIO_TRIM_DURATION_MS = 100;

export interface DecodedAudio {
    readonly sampleRate: number;
    readonly numberOfChannels: number;
    readonly length: number;
    readonly durationMs: number;
    readonly channels: readonly Float32Array[];
}

export interface AudioTrimRange {
    readonly startMs: number;
    readonly endMs: number;
}

interface ClampAudioTrimRangeParams {
    readonly startMs: number;
    readonly endMs: number;
    readonly durationMs: number;
    readonly minDurationMs?: number;
    readonly activeThumb?: 'start' | 'end';
}

const getAudioContextConstructor = (): typeof AudioContext | undefined => {
    const audioGlobal = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext };
    return audioGlobal.AudioContext ?? audioGlobal.webkitAudioContext;
};

const writeAscii = (view: DataView, offset: number, text: string) => {
    for (let i = 0; i < text.length; ++i) {
        view.setUint8(offset + i, text.charCodeAt(i));
    }
};

export function clampAudioTrimRange({
    startMs,
    endMs,
    durationMs,
    minDurationMs = MIN_AUDIO_TRIM_DURATION_MS,
    activeThumb,
}: ClampAudioTrimRangeParams): AudioTrimRange {
    const safeDuration = Math.max(0, Math.round(durationMs));
    const effectiveMin = Math.min(Math.max(1, Math.round(minDurationMs)), safeDuration);

    if (safeDuration === 0) {
        return { startMs: 0, endMs: 0 };
    }

    if (activeThumb === 'start') {
        const clampedEnd = Math.max(effectiveMin, Math.min(safeDuration, Math.round(endMs)));
        const clampedStart = Math.max(0, Math.min(clampedEnd - effectiveMin, Math.round(startMs)));
        return { startMs: clampedStart, endMs: clampedEnd };
    }

    if (activeThumb === 'end') {
        const clampedStart = Math.max(0, Math.min(safeDuration - effectiveMin, Math.round(startMs)));
        const clampedEnd = Math.max(clampedStart + effectiveMin, Math.min(safeDuration, Math.round(endMs)));
        return { startMs: clampedStart, endMs: clampedEnd };
    }

    let clampedStart = Math.max(0, Math.min(safeDuration - effectiveMin, Math.round(startMs)));
    let clampedEnd = Math.max(effectiveMin, Math.min(safeDuration, Math.round(endMs)));

    if (clampedEnd - clampedStart < effectiveMin) {
        if (clampedStart + effectiveMin <= safeDuration) {
            clampedEnd = clampedStart + effectiveMin;
        } else {
            clampedStart = Math.max(0, clampedEnd - effectiveMin);
        }
    }

    return { startMs: clampedStart, endMs: clampedEnd };
}

const readBlobArrayBuffer = async (blob: Blob): Promise<ArrayBuffer> => {
    if (typeof blob.arrayBuffer === 'function') {
        return blob.arrayBuffer();
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            if (reader.result instanceof ArrayBuffer) {
                resolve(reader.result);
            } else {
                reject(new Error('Could not read audio blob'));
            }
        };
        reader.onerror = () => reject(reader.error ?? new Error('Could not read audio blob'));
        reader.readAsArrayBuffer(blob);
    });
};

export async function decodeAudioBlob(blob: Blob): Promise<DecodedAudio> {
    const AudioContextCtor = getAudioContextConstructor();
    if (!AudioContextCtor) {
        throw new Error('AudioContext is not available');
    }

    const arrayBuffer = await readBlobArrayBuffer(blob);
    if (arrayBuffer.byteLength === 0) {
        throw new Error('Audio clip is empty');
    }

    const audioContext = new AudioContextCtor();
    try {
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
        const durationMs = Math.round(audioBuffer.duration * 1000);
        if (audioBuffer.length <= 0 || audioBuffer.numberOfChannels <= 0 || durationMs <= 0) {
            throw new Error('Decoded audio has no samples');
        }

        const channels: Float32Array[] = [];
        for (let i = 0; i < audioBuffer.numberOfChannels; ++i) {
            channels.push(audioBuffer.getChannelData(i));
        }

        return {
            sampleRate: audioBuffer.sampleRate,
            numberOfChannels: audioBuffer.numberOfChannels,
            length: audioBuffer.length,
            durationMs,
            channels,
        };
    } finally {
        void audioContext.close?.().catch(() => {});
    }
}

export function encodeTrimmedWav(decoded: DecodedAudio, startMs: number, endMs: number): Blob {
    const startFrame = Math.max(0, Math.min(decoded.length, Math.round((startMs / 1000) * decoded.sampleRate)));
    const endFrame = Math.max(startFrame, Math.min(decoded.length, Math.round((endMs / 1000) * decoded.sampleRate)));
    const frameCount = endFrame - startFrame;

    if (frameCount <= 0) {
        throw new Error('Trimmed audio range is empty');
    }

    const numChannels = decoded.numberOfChannels;
    const sampleRate = decoded.sampleRate;
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const byteRate = sampleRate * blockAlign;
    const dataSize = frameCount * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    writeAscii(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(view, 8, 'WAVE');
    writeAscii(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let frame = startFrame; frame < endFrame; ++frame) {
        for (let channel = 0; channel < numChannels; ++channel) {
            const sample = Math.max(-1, Math.min(1, decoded.channels[channel][frame]));
            // Signed PCM has one more negative value than positive.
            const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
            view.setInt16(offset, int16, true);
            offset += 2;
        }
    }

    return new Blob([buffer], { type: 'audio/wav' });
}
