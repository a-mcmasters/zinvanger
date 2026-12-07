export { default as AudioClip } from './audio-clip';
export { default as Mp3Encoder } from './mp3-encoder';
export {
    MIN_AUDIO_TRIM_DURATION_MS,
    clampAudioTrimRange,
    decodeAudioBlob,
    encodeTrimmedWav,
    type AudioTrimRange,
    type DecodedAudio,
} from './trim-audio';
