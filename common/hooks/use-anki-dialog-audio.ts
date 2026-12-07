import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AudioModel, CardModel } from '@project/common';
import {
    AudioClip,
    MIN_AUDIO_TRIM_DURATION_MS,
    clampAudioTrimRange,
    decodeAudioBlob,
} from '@project/common/audio-clip';
import type { AudioTrimRange, DecodedAudio } from '@project/common/audio-clip';
import { base64ToBlob } from '@project/common/base64';
import type { AnkiSettings } from '@project/common/settings';
import { asbInfo } from '@project/common/util/log';
import { useClampTimestampInterval } from '@project/common/hooks/use-clamp-timestamp-interval';

interface Recording {
    clip: AudioClip;
    interval: number[];
}

interface AudioSelection {
    interval?: number[];
    recordedClip?: AudioClip;
    pending?: Recording;
    failed?: boolean;
}

interface ReadyTrimSession extends AudioTrimRange {
    readonly kind: 'ready';
    readonly audio: AudioModel;
    readonly decoded: DecodedAudio;
}

type StreamTrimSession = ReadyTrimSession | { readonly kind: 'unavailable'; readonly audio: AudioModel };

export interface AudioTrimState {
    readonly durationMs: number;
    readonly startMs: number;
    readonly endMs: number;
    readonly isTrimmed: boolean;
    readonly onChange: (edge: 'start' | 'end', positionMs: number) => void;
    readonly onReset: () => void;
}

export function useAnkiDialogAudio(
    card: CardModel,
    open: boolean,
    settings: AnkiSettings,
    mp3Encoder: (blob: Blob, extension: string) => Promise<Blob>,
    initialTrimRange?: AudioTrimRange
) {
    const { audioPaddingStart, audioPaddingEnd, preferMp3, recordWithAudioPlayback } = settings;
    const initialClip = useMemo(
        () => AudioClip.fromCard(card, audioPaddingStart, audioPaddingEnd, recordWithAudioPlayback),
        [card, audioPaddingStart, audioPaddingEnd, recordWithAudioPlayback]
    );
    const clampTimestampInterval = useClampTimestampInterval({
        open,
        audioClip: initialClip,
        source: card.audio ? undefined : card.file,
    });
    const makeClip = useCallback(
        (interval?: number[]) => {
            let clip = initialClip;
            if (clip && interval) {
                clip = clip.slice(
                    Math.max(0, Math.round(interval[0]) - audioPaddingStart),
                    Math.round(interval[1]) + audioPaddingEnd
                );
            }
            return preferMp3 ? clip?.toEncoded(mp3Encoder, 'mp3') : clip;
        },
        [initialClip, mp3Encoder, preferMp3, audioPaddingStart, audioPaddingEnd]
    );

    const [selection, setSelection] = useState<AudioSelection>({});
    const [trimSession, setTrimSession] = useState<StreamTrimSession>();
    const { interval, recordedClip, failed } = selection;

    const audio = card.audio;
    const canDecode = !!audio?.base64 && audio.error === undefined;

    useEffect(() => {
        if (!open || !audio || !canDecode) {
            setTrimSession(undefined);
            return;
        }

        let cancelled = false;
        const decode = async () => {
            try {
                const decoded = await decodeAudioBlob(base64ToBlob(audio.base64, `audio/${audio.extension}`));
                if (!cancelled) {
                    if (decoded.durationMs <= MIN_AUDIO_TRIM_DURATION_MS) {
                        setTrimSession({ kind: 'unavailable', audio });
                    } else {
                        const range = clampAudioTrimRange({
                            startMs: initialTrimRange?.startMs ?? 0,
                            endMs: initialTrimRange?.endMs ?? decoded.durationMs,
                            durationMs: decoded.durationMs,
                        });
                        setTrimSession({ kind: 'ready', audio, decoded, ...range });
                    }
                }
            } catch (error) {
                if (!cancelled) {
                    asbInfo('anki/ui', error);
                    setTrimSession({ kind: 'unavailable', audio });
                }
            }
        };
        void decode();

        return () => {
            cancelled = true;
        };
    }, [open, audio, canDecode, initialTrimRange]);

    const currentSession = open && trimSession?.audio === audio ? trimSession : undefined;
    const activeTrim = currentSession?.kind === 'ready' ? currentSession : undefined;
    const restoringTrim = open && initialTrimRange !== undefined && canDecode && currentSession === undefined;
    const isTrimmed =
        activeTrim !== undefined && (activeTrim.startMs > 0 || activeTrim.endMs < activeTrim.decoded.durationMs);

    const handleTrimChange = useCallback((edge: 'start' | 'end', positionMs: number) => {
        setTrimSession((previous) => {
            if (previous?.kind !== 'ready') return previous;
            const clamped = clampAudioTrimRange({
                startMs: edge === 'start' ? positionMs : previous.startMs,
                endMs: edge === 'end' ? positionMs : previous.endMs,
                durationMs: previous.decoded.durationMs,
                activeThumb: edge,
            });
            if (clamped.startMs === previous.startMs && clamped.endMs === previous.endMs) {
                return previous;
            }
            return { ...previous, startMs: clamped.startMs, endMs: clamped.endMs };
        });
    }, []);

    const handleTrimReset = useCallback(() => {
        setTrimSession((previous) => {
            if (previous?.kind !== 'ready') return previous;
            if (previous.startMs === 0 && previous.endMs === previous.decoded.durationMs) {
                return previous;
            }
            return { ...previous, startMs: 0, endMs: previous.decoded.durationMs };
        });
    }, []);

    const trimmedClip = useMemo(() => {
        if (!activeTrim || !isTrimmed || !card.audio) {
            return undefined;
        }
        const baseStart = Math.max(0, (card.audio.start ?? card.subtitle.start) - (card.audio.paddingStart ?? 0));
        return AudioClip.fromTrimmedAudio(
            card.subtitleFileName,
            baseStart,
            activeTrim.decoded,
            activeTrim.startMs,
            activeTrim.endMs,
            preferMp3 ? mp3Encoder : undefined
        );
    }, [activeTrim, isTrimmed, card.audio, card.subtitle.start, card.subtitleFileName, preferMp3, mp3Encoder]);

    const audioClip = useMemo(
        () => trimmedClip ?? recordedClip ?? makeClip(interval),
        [trimmedClip, recordedClip, makeClip, interval]
    );

    const audioTrim: AudioTrimState | undefined = useMemo(() => {
        if (!activeTrim) return undefined;
        return {
            durationMs: activeTrim.decoded.durationMs,
            startMs: activeTrim.startMs,
            endMs: activeTrim.endMs,
            isTrimmed,
            onChange: handleTrimChange,
            onReset: handleTrimReset,
        };
    }, [activeTrim, isTrimmed, handleTrimChange, handleTrimReset]);

    const pending = open ? selection.pending : undefined;
    const applyAudioInterval = useCallback((interval: number[]) => {
        setSelection((previous) =>
            previous.interval?.[0] === interval[0] && previous.interval?.[1] === interval[1] ? previous : { interval }
        );
    }, []);

    useEffect(() => {
        setSelection((previous) =>
            previous.pending || previous.recordedClip || previous.failed ? { interval: previous.interval } : previous
        );
    }, [open, makeClip]);

    useEffect(() => {
        // A download or export holds its own reference to the previous clip.
        return () => audioClip?.stop({ preserveCapture: true });
    }, [open, audioClip]);

    useEffect(() => {
        if (!pending) return;
        let cancelled = false;
        void pending.clip.blob().then(
            () => {
                if (cancelled) return;
                setSelection((previous) =>
                    previous.pending === pending ? { interval: pending.interval, recordedClip: pending.clip } : previous
                );
            },
            (error) => {
                if (cancelled) return;
                asbInfo('anki/ui', error);
                setSelection((previous) =>
                    previous.pending === pending ? { ...previous, pending: undefined, failed: true } : previous
                );
            }
        );
        return () => {
            cancelled = true;
            pending.clip.stop();
        };
    }, [pending]);

    const rerecord = useCallback(
        (range: number[]) => {
            const interval = clampTimestampInterval(range);
            if (interval[0] >= interval[1]) return;
            const clip = makeClip(interval);
            if (!clip) return;

            audioClip?.stop({ preserveCapture: true });
            setSelection((previous) => ({ ...previous, pending: { clip, interval }, failed: false }));
        },
        [clampTimestampInterval, makeClip, audioClip]
    );

    return {
        audioClip,
        audioTrim,
        audioTrimRange: isTrimmed
            ? { startMs: activeTrim.startMs, endMs: activeTrim.endMs }
            : restoringTrim
              ? initialTrimRange
              : undefined,
        restoringTrim,
        audioInterval: interval,
        applyAudioInterval,
        rerecord,
        recording: !!pending,
        failed,
        clampTimestampInterval,
    };
}
