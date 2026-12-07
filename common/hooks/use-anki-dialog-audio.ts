import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AudioModel, CardModel } from '@project/common';
import { AudioClip, decodeAudioBlob } from '@project/common/audio-clip';
import type { DecodedAudio } from '@project/common/audio-clip';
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

type DecodedRecording =
    | { readonly kind: 'ready'; readonly audio: AudioModel; readonly decoded: DecodedAudio }
    | { readonly kind: 'unavailable'; readonly audio: AudioModel };
export function useAnkiDialogAudio(
    card: CardModel,
    open: boolean,
    settings: AnkiSettings,
    mp3Encoder: (blob: Blob, extension: string) => Promise<Blob>,
    timestampInterval?: number[]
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
    const [trimSession, setTrimSession] = useState<DecodedRecording>();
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
                if (!cancelled) setTrimSession({ kind: 'ready', audio, decoded });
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
    }, [open, audio, canDecode]);

    const captureStart = audio ? initialClip?.start : undefined;
    const declaredEnd = audio ? (audio.end ?? card.subtitle.end) + audio.paddingEnd : undefined;
    const declaredCaptureRange = useMemo(
        () =>
            captureStart !== undefined && declaredEnd !== undefined && declaredEnd > captureStart
                ? { start: captureStart, end: declaredEnd }
                : undefined,
        [captureStart, declaredEnd]
    );
    const currentSession = open && trimSession?.audio === audio ? trimSession : undefined;
    const decoded = currentSession?.kind === 'ready' ? currentSession.decoded : undefined;
    const playbackRate = audio?.playbackRate ?? 1;
    const captureEnd =
        captureStart !== undefined && declaredEnd !== undefined && decoded
            ? Math.min(declaredEnd, captureStart + Math.floor(decoded.durationMs * playbackRate))
            : declaredEnd;
    const captureRange = useMemo(
        () =>
            captureStart !== undefined && captureEnd !== undefined && captureEnd > captureStart
                ? { start: captureStart, end: captureEnd }
                : undefined,
        [captureStart, captureEnd]
    );
    const requestedStart = timestampInterval?.[0] ?? captureRange?.start;
    const requestedEnd = timestampInterval?.[1] ?? captureRange?.end;
    const needsRerecord =
        captureRange !== undefined &&
        requestedStart !== undefined &&
        requestedEnd !== undefined &&
        (requestedStart < captureRange.start || requestedEnd > captureRange.end);
    const outsideCapture =
        captureRange !== undefined &&
        requestedStart !== undefined &&
        requestedEnd !== undefined &&
        (requestedStart >= captureRange.end || requestedEnd <= captureRange.start);
    const availableStart = captureRange && Math.max(captureRange.start, requestedStart ?? captureRange.start);
    const availableEnd = captureRange && Math.min(captureRange.end, requestedEnd ?? captureRange.end);
    const trimsCapture =
        captureRange &&
        availableStart !== undefined &&
        availableEnd !== undefined &&
        (availableStart > captureRange.start || availableEnd < captureRange.end);
    const restoringTrim = open && canDecode && trimsCapture && !outsideCapture && currentSession === undefined;
    const trimFailed = trimsCapture === true && !outsideCapture && currentSession?.kind === 'unavailable';

    const trimmedClip = useMemo(() => {
        if (
            !decoded ||
            !captureRange ||
            !trimsCapture ||
            availableStart === undefined ||
            availableEnd === undefined ||
            availableEnd <= availableStart
        ) {
            return undefined;
        }

        return AudioClip.fromTrimmedAudio(
            card.subtitleFileName,
            availableStart,
            decoded,
            (availableStart - captureRange.start) / playbackRate,
            availableEnd === captureRange.end ? decoded.durationMs : (availableEnd - captureRange.start) / playbackRate,
            preferMp3 ? mp3Encoder : undefined
        );
    }, [
        decoded,
        captureRange,
        trimsCapture,
        availableStart,
        availableEnd,
        card.subtitleFileName,
        playbackRate,
        preferMp3,
        mp3Encoder,
    ]);

    const audioClip = useMemo(
        () => trimmedClip ?? recordedClip ?? makeClip(interval),
        [trimmedClip, recordedClip, makeClip, interval]
    );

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
        captureRange,
        declaredCaptureRange,
        needsRerecord,
        outsideCapture,
        restoringTrim,
        trimFailed,
        audioInterval: interval,
        applyAudioInterval,
        rerecord,
        recording: !!pending,
        failed,
        clampTimestampInterval,
    };
}
