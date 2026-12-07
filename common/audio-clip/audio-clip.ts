import { asbError } from '@project/common/util/log';
import { download } from '@project/common/util';
import Mp3Encoder from '@project/common/audio-clip/mp3-encoder';

import type { CardModel, FileModel, TranscodedAudioModel, TranscodedAudioState } from '@project/common';
import { AudioErrorCode } from '@project/common';
import { snapshotMiningAudio } from '@project/common/audio-transcode/mining-audio';
import { createBlobUrl, isActiveBlobUrl } from '@project/common/blob-url';
import { base64ToBlob, blobToBase64 } from '@project/common/base64';
import FileAudioClipper, {
    AudioUnavailableError,
    ClippingCancelledError,
    fileAudioDurationMs,
} from '@project/common/audio-clip/file-audio-clipper';
import { encodeTrimmedWav } from '@project/common/audio-clip/trim-audio';
import type { DecodedAudio } from '@project/common/audio-clip/trim-audio';

const maxPrefixLength = 24;

/** Recording input after format-specific source and track selection have been resolved. */
interface AudioSource {
    readonly name: string;
    readonly audio: string | Blob;
    readonly trackId?: string;
}

const makeFileName = (prefix: string, start: number) => {
    return `${prefix.replaceAll(' ', '_').substring(0, Math.min(prefix.length, maxPrefixLength))}_${Math.floor(start)}`;
};

export type AudioClipEvent = 'play' | 'pause' | 'error';
type AudioClipEventCallbacks = { [name in AudioClipEvent]: (() => void)[] };
interface StopOptions {
    preserveCapture?: boolean;
}

interface AudioData {
    name: string;
    extension: string;
    start: number;
    play: () => Promise<void>;
    stop: (options?: StopOptions) => void;
    blob: () => Promise<Blob>;
    base64: () => Promise<string>;
    slice: (start: number, end: number) => AudioData;
    isSliceable: () => boolean;
    sourceDurationMs?: (signal?: AbortSignal) => Promise<number | undefined>;
    error?: AudioErrorCode;
    playing: boolean;
    onEvent: (name: AudioClipEvent, callback: () => void) => () => void;
}

const removeCallback = (callbacks: (() => void)[], callback: () => void) => {
    for (let i = callbacks.length - 1; i >= 0; --i) {
        if (callback === callbacks[i]) {
            callbacks.splice(i, 1);
            break;
        }
    }
};

const invokeCallbacks = (eventName: AudioClipEvent, callbacks: AudioClipEventCallbacks) => {
    for (const callback of callbacks[eventName]) {
        callback();
    }
};

function recorderConfiguration() {
    const AUDIO_TYPES: { [key: string]: string } = {
        'audio/ogg;codecs=opus': 'ogg',
        'audio/webm;codecs=opus': 'webm',
    };
    const mimeType = Object.keys(AUDIO_TYPES).find((type) => MediaRecorder.isTypeSupported(type));
    if (mimeType === undefined) throw new Error('No supported audio recording format');
    return { mimeType, extension: AUDIO_TYPES[mimeType] };
}

class RecordedAudioData implements AudioData {
    private readonly _name: string;
    private readonly _start: number;
    private readonly _end: number;
    private readonly playbackRate: number;
    private readonly source: string | (() => Promise<Blob>);
    private readonly _extension: string;
    private readonly _error?: AudioErrorCode;
    private readonly _callbacks: AudioClipEventCallbacks = { play: [], pause: [], error: [] };
    private playingAudio?: HTMLAudioElement;
    private stopAudioTimeout?: ReturnType<typeof setTimeout>;
    private cachedBlob?: Promise<Blob>;
    private playRequest = 0;
    private starting = false;

    constructor(
        baseName: string,
        start: number,
        end: number,
        playbackRate: number,
        source: string | (() => Promise<Blob>),
        extension: string,
        error: AudioErrorCode | undefined
    ) {
        this._name = makeFileName(baseName, start);
        this._start = start;
        this._end = end;
        this.playbackRate = playbackRate;
        this.source = source;
        this._extension = extension;
        this._error = error;
    }

    get name(): string {
        return this._name;
    }

    get extension(): string {
        return this._extension;
    }

    get start(): number {
        return this._start;
    }

    async base64() {
        return typeof this.source === 'string' ? this.source : audioDataToBase64(this);
    }

    async blob() {
        if (this.cachedBlob === undefined) {
            const source = this.source;
            this.cachedBlob = Promise.resolve()
                .then(() => (typeof source === 'string' ? base64ToBlob(source, `audio/${this.extension}`) : source()))
                .catch((error) => {
                    this.cachedBlob = undefined;
                    throw error;
                });
        }
        return this.cachedBlob;
    }

    get playing() {
        return this.playingAudio !== undefined;
    }

    onEvent(event: AudioClipEvent, callback: () => void) {
        this._callbacks[event].push(callback);
        return () => {
            removeCallback(this._callbacks[event], callback);
        };
    }

    async play(): Promise<void> {
        if (this.starting || this.playingAudio) {
            this.stop();
            return;
        }

        const request = ++this.playRequest;
        this.starting = true;
        try {
            const blob = await this.blob();
            if (request !== this.playRequest) return;

            const audio = new Audio();
            audio.src = URL.createObjectURL(blob);
            audio.preload = 'metadata';
            audio.onended = () => this.stop();
            this.playingAudio = audio;
            await audio.play();
            if (request !== this.playRequest) return;

            this.stopAudioTimeout = setTimeout(() => this.stop(), (this._end - this._start) / this.playbackRate + 100);
            invokeCallbacks('play', this._callbacks);
        } catch (error) {
            if (request !== this.playRequest) return;
            this.stop();
            throw error;
        } finally {
            if (request === this.playRequest) this.starting = false;
        }
    }

    stop() {
        this.playRequest += 1;
        this.starting = false;
        if (!this.playingAudio) {
            return;
        }

        this.stopAudio(this.playingAudio);
        clearTimeout(this.stopAudioTimeout);
        this.playingAudio = undefined;
        this.stopAudioTimeout = undefined;
        invokeCallbacks('pause', this._callbacks);
    }

    private stopAudio(audio: HTMLAudioElement) {
        audio.onended = null;
        audio.pause();
        const src = audio.src;
        audio.removeAttribute('src');
        audio.load();
        URL.revokeObjectURL(src);
    }

    slice(): AudioData {
        // Not supported
        return this;
    }

    isSliceable() {
        return false;
    }

    get error() {
        return this._error;
    }
}

/** Empty audio is omitted by exporters; other media failures still reject. */
const audioDataToBase64 = async (data: AudioData) => {
    try {
        return await blobToBase64(await data.blob());
    } catch (error) {
        if (error instanceof AudioUnavailableError) return '';
        throw error;
    }
};

class FileAudioData implements AudioData {
    private readonly _source: AudioSource;
    private readonly _name: string;
    private readonly _start: number;
    private readonly _end: number;
    private readonly _playbackRate: number;
    private readonly _recordAudibly: boolean;
    private readonly _extension: string;
    private _callbacks: AudioClipEventCallbacks;

    private readonly _clipper: FileAudioClipper;
    private _captureConsumers = 0;

    constructor(
        source: AudioSource,
        start: number,
        end: number,
        playbackRate: number,
        recordAudibly: boolean,
        callbacks?: AudioClipEventCallbacks
    ) {
        start = Math.max(0, start);
        end = Math.max(start, end);
        const { mimeType: recorderMimeType, extension: recorderExtension } = recorderConfiguration();
        this._source = source;
        this._name = makeFileName(source.name, start);
        this._start = start;
        this._end = end;
        this._playbackRate = playbackRate;
        this._recordAudibly = recordAudibly;
        this._callbacks = callbacks ?? { play: [], pause: [], error: [] };
        this._extension = recorderExtension;
        this._clipper = new FileAudioClipper(
            source.audio,
            start,
            end,
            playbackRate,
            recorderMimeType,
            () => invokeCallbacks(this.playing ? 'play' : 'pause', this._callbacks),
            source.trackId
        );
    }

    get name(): string {
        return this._name;
    }

    get extension(): string {
        return this._extension;
    }

    get start() {
        return this._start;
    }

    async base64() {
        return audioDataToBase64(this);
    }

    get playing() {
        return this._clipper.previewing || this._clipper.recordingAudibly;
    }

    onEvent(event: AudioClipEvent, callback: () => void) {
        this._callbacks[event].push(callback);
        return () => {
            removeCallback(this._callbacks[event], callback);
        };
    }

    async play() {
        if (this._end <= this._start) throw new AudioUnavailableError('Requested audio is outside the file');
        if (this._clipper.previewing || this._clipper.recordingAudibly) {
            this.stop({ preserveCapture: true });
            return;
        }

        // A silent capture can continue while the user listens through a separate element.
        const playback =
            this._clipper.recording || this._clipper.recorded ? this._clipper.preview() : this._clipper.record(true);
        void playback.catch((error) => {
            if (!(error instanceof ClippingCancelledError)) asbError('audio-clip', error);
        });
    }

    stop({ preserveCapture }: StopOptions = {}) {
        this._clipper.stopPreview();
        if (preserveCapture && this._captureConsumers > 0) this._clipper.silenceRecording();
        else this._clipper.stopRecording();
        if (!this.playing) invokeCallbacks('pause', this._callbacks);
    }

    async blob() {
        if (this._end <= this._start) throw new AudioUnavailableError('Requested audio is outside the file');
        ++this._captureConsumers;
        try {
            return await this._clipper.record(this._recordAudibly);
        } finally {
            --this._captureConsumers;
        }
    }

    async sourceDurationMs(signal?: AbortSignal) {
        if (this.error === undefined) return fileAudioDurationMs(this._source.audio, signal);
        return undefined;
    }

    slice(start: number, end: number) {
        return new FileAudioData(this._source, start, end, this._playbackRate, this._recordAudibly);
    }

    isSliceable() {
        return true;
    }

    get error() {
        const audio = this._source.audio;
        if (typeof audio === 'string' && audio) {
            return isActiveBlobUrl(audio) ? undefined : AudioErrorCode.fileLinkLost;
        }

        return undefined;
    }
}

class TranscodedAudioData implements AudioData {
    private readonly _callbacks: AudioClipEventCallbacks = { play: [], pause: [], error: [] };
    private readonly _snapshot: () => ReturnType<typeof snapshotMiningAudio>;
    private _dataPromise?: Promise<FileAudioData>;
    private _data?: FileAudioData;
    private _playRequest = 0;
    private _captureGeneration = 0;
    private _preparationError?: AudioErrorCode;

    constructor(
        private readonly _name: string,
        private readonly _source: TranscodedAudioModel,
        readonly start: number,
        private readonly _end: number,
        private readonly _playbackRate: number,
        private readonly _recordAudibly: boolean,
        snapshot?: () => ReturnType<typeof snapshotMiningAudio>
    ) {
        let promise: ReturnType<typeof snapshotMiningAudio> | undefined;
        this._snapshot = snapshot ?? (() => (promise ??= this._readSnapshot()));
    }

    get name() {
        return makeFileName(this._name, this.start);
    }

    get extension() {
        return recorderConfiguration().extension;
    }

    get playing() {
        return this._data?.playing ?? false;
    }

    get error() {
        const source = this._source.blobUrl;
        if (this._preparationError !== undefined) return this._preparationError;
        if (source === undefined) return AudioErrorCode.captureFailed;
        return isActiveBlobUrl(source) ? undefined : AudioErrorCode.fileLinkLost;
    }

    onEvent(event: AudioClipEvent, callback: () => void) {
        this._callbacks[event].push(callback);
        return () => removeCallback(this._callbacks[event], callback);
    }

    async play() {
        const request = ++this._playRequest;
        const data = await this._audioData();
        if (request === this._playRequest) await data.play();
    }

    stop(options?: StopOptions) {
        ++this._playRequest;
        if (!options?.preserveCapture) ++this._captureGeneration;
        this._data?.stop(options);
    }

    async blob() {
        const generation = this._captureGeneration;
        const data = await this._audioData();
        if (generation !== this._captureGeneration) throw new ClippingCancelledError();
        return data.blob();
    }

    async base64() {
        return audioDataToBase64(this);
    }

    slice(start: number, end: number) {
        return new TranscodedAudioData(
            this._name,
            this._source,
            Math.max(0, start),
            end,
            this._playbackRate,
            this._recordAudibly,
            this._snapshot
        );
    }

    isSliceable() {
        return true;
    }

    async sourceDurationMs() {
        return (await this._snapshot()).durationMs;
    }

    private async _readSnapshot() {
        const source = this._source;
        if (source.blobUrl === undefined) return { durationMs: 0 };
        const audio = await (await fetch(source.blobUrl)).blob();
        return snapshotMiningAudio({ audio, required: true, complete: source.complete });
    }

    private _audioData() {
        return (this._dataPromise ??= this._snapshot()
            .then(({ audio, durationMs }) => {
                const start = Math.min(durationMs, Math.max(0, this.start));
                const end = Math.max(start, Math.min(durationMs, this._end));
                if (audio === undefined || end <= start) {
                    throw new AudioUnavailableError('Requested audio is outside the converted portion');
                }
                return (this._data = new FileAudioData(
                    { name: this._name, audio },
                    start,
                    end,
                    this._playbackRate,
                    this._recordAudibly,
                    this._callbacks
                ));
            })
            .catch((error) => {
                this._preparationError = this.error ?? AudioErrorCode.captureFailed;
                invokeCallbacks('error', this._callbacks);
                throw error;
            }));
    }
}

class Mp3AudioData implements AudioData {
    private readonly data: AudioData;
    private readonly workerFactory: () => Worker;
    private _blob?: Blob;

    constructor(data: AudioData, workerFactory: () => Worker) {
        this.data = data;
        this.workerFactory = workerFactory;
    }

    get name() {
        return this.data.name;
    }

    get extension() {
        return 'mp3';
    }

    get start() {
        return this.data.start;
    }

    async base64() {
        return audioDataToBase64(this);
    }

    async play() {
        await this.data.play();
    }

    get playing() {
        return this.data.playing;
    }

    onEvent(name: AudioClipEvent, callback: () => void): () => void {
        return this.data.onEvent(name, callback);
    }

    stop(options?: StopOptions) {
        this.data.stop(options);
    }

    async blob() {
        if (!this._blob) {
            this._blob = await Mp3Encoder.encode(await this.data.blob(), this.workerFactory);
        }

        return this._blob;
    }

    slice(start: number, end: number) {
        return new Mp3AudioData(this.data.slice(start, end), this.workerFactory);
    }

    isSliceable() {
        return this.data.isSliceable();
    }

    async sourceDurationMs(signal?: AbortSignal) {
        return this.data.sourceDurationMs?.(signal);
    }

    get error() {
        return this.data.error;
    }
}

class EncodedAudioData implements AudioData {
    private readonly _data: AudioData;
    private readonly _encoder: (blob: Blob, extension: string) => Promise<Blob>;
    private readonly _extension: string;
    private _blob?: Blob;

    constructor(data: AudioData, encoder: (blob: Blob, extension: string) => Promise<Blob>, extension: string) {
        this._data = data;
        this._encoder = encoder;
        this._extension = extension;
    }

    get name() {
        return this._data.name;
    }

    get extension() {
        return 'mp3';
    }

    get start() {
        return this._data.start;
    }

    async base64() {
        return audioDataToBase64(this);
    }

    async play() {
        await this._data.play();
    }

    get playing() {
        return this._data.playing;
    }

    onEvent(name: AudioClipEvent, callback: () => void): () => void {
        return this._data.onEvent(name, callback);
    }

    stop(options?: StopOptions) {
        this._data.stop(options);
    }

    async blob() {
        if (this._blob === undefined) {
            this._blob = await this._encoder(await this._data.blob(), this._data.extension);
        }

        return this._blob;
    }

    slice(start: number, end: number) {
        return new EncodedAudioData(this._data.slice(start, end), this._encoder, this._extension);
    }

    isSliceable() {
        return this._data.isSliceable();
    }

    async sourceDurationMs(signal?: AbortSignal) {
        return this._data.sourceDurationMs?.(signal);
    }

    get error() {
        return this._data.error;
    }
}

export default class AudioClip {
    private readonly data: AudioData;

    constructor(data: AudioData) {
        this.data = data;
    }

    /** Capture the immutable prefix now; parse and seal it only when an audio clip is used. */
    static createTranscodedAudioSource({
        audio,
        required,
        complete,
    }: TranscodedAudioState): FileModel['transcodedAudio'] {
        if (!required) return undefined;
        return { blobUrl: audio === undefined ? undefined : createBlobUrl(audio), complete };
    }

    static fromCard(card: CardModel, paddingStart: number, paddingEnd: number, recordAudibly: boolean) {
        if (card.audio) {
            const start = card.audio.start ?? card.subtitle.start;
            const end = card.audio.end ?? card.subtitle.end;

            return AudioClip.fromBase64(
                card.subtitleFileName,
                Math.max(0, start - (card.audio.paddingStart ?? 0)),
                end + (card.audio.paddingEnd ?? 0),
                card.audio.playbackRate ?? 1,
                card.audio.base64,
                card.audio.extension,
                card.audio.error
            );
        }

        if (card.file) {
            if (card.file.transcodedAudio !== undefined && card.file.transcodedAudio.blobUrl === undefined) return;
            return AudioClip.fromFile(
                card.file,
                Math.max(0, card.subtitle.start - paddingStart),
                card.subtitle.end + paddingEnd,
                card.file?.playbackRate ?? 1,
                recordAudibly,
                card.file?.audioTrack
            );
        }

        return undefined;
    }

    static fromBase64(
        subtitleFileName: string,
        start: number,
        end: number,
        playbackRate: number,
        base64: string,
        extension: string,
        error: AudioErrorCode | undefined
    ) {
        return new AudioClip(
            new RecordedAudioData(
                subtitleFileName.substring(0, subtitleFileName.lastIndexOf('.')),
                start,
                end,
                playbackRate,
                base64,
                extension,
                error
            )
        );
    }

    static fromTrimmedAudio(
        subtitleFileName: string,
        start: number,
        decoded: DecodedAudio,
        trimStartMs: number,
        trimEndMs: number,
        encodeMp3?: (blob: Blob, extension: string) => Promise<Blob>
    ) {
        const dotIndex = subtitleFileName.lastIndexOf('.');
        const baseName = dotIndex === -1 ? subtitleFileName : subtitleFileName.substring(0, dotIndex);
        return new AudioClip(
            new RecordedAudioData(
                baseName,
                start,
                start + trimEndMs - trimStartMs,
                1,
                async () => {
                    const wav = encodeTrimmedWav(decoded, trimStartMs, trimEndMs);
                    return encodeMp3 ? encodeMp3(wav, 'wav') : wav;
                },
                encodeMp3 ? 'mp3' : 'wav',
                undefined
            )
        );
    }

    static fromFile(
        file: FileModel,
        start: number,
        end: number,
        playbackRate: number,
        recordAudibly: boolean,
        trackId?: string
    ) {
        return new AudioClip(
            file.transcodedAudio === undefined
                ? new FileAudioData(
                      { name: file.name, audio: file.blobUrl, trackId },
                      start,
                      end,
                      playbackRate,
                      recordAudibly
                  )
                : new TranscodedAudioData(
                      file.name,
                      file.transcodedAudio,
                      Math.max(0, start),
                      end,
                      playbackRate,
                      recordAudibly
                  )
        );
    }

    get start() {
        return this.data.start;
    }

    get name() {
        return this.data.name + '.' + this.data.extension;
    }

    get extension() {
        return this.data.extension;
    }

    async play() {
        await this.data.play();
    }

    get playing() {
        return this.data.playing;
    }

    onEvent(name: AudioClipEvent, callback: () => void) {
        return this.data.onEvent(name, callback);
    }

    stop(options?: StopOptions) {
        this.data.stop(options);
    }

    async base64() {
        return this.data.base64();
    }

    async blob() {
        return this.data.blob();
    }

    async download() {
        const blob = await this.data.blob();
        download(blob, this.name);
    }

    toMp3(mp3WorkerFactory: () => Worker) {
        if (this.data instanceof Mp3AudioData) {
            return this;
        }

        if (this.data.extension === 'mp3') {
            return this;
        }

        return new AudioClip(new Mp3AudioData(this.data, mp3WorkerFactory));
    }

    toEncoded(encoder: (blob: Blob, extension: string) => Promise<Blob>, extension: string) {
        return new AudioClip(new EncodedAudioData(this.data, encoder, extension));
    }

    slice(start: number, end: number) {
        return new AudioClip(this.data.slice(start, end));
    }

    isSliceable() {
        return this.data.isSliceable();
    }

    async sourceDurationMs(signal?: AbortSignal) {
        return this.data.sourceDurationMs?.(signal);
    }

    get error() {
        return this.data.error;
    }

    get errorLocKey() {
        if (this.data.error === undefined) {
            return undefined;
        }

        switch (this.data.error) {
            case AudioErrorCode.drmProtected:
                return 'audioCaptureFailed.message';
            case AudioErrorCode.fileLinkLost:
                return 'ankiDialog.audioFileLinkLost';
            case AudioErrorCode.captureFailed:
                return 'ankiDialog.audioCaptureFailed';
        }
    }
}
