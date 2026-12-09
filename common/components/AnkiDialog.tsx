import { asbInfo } from '@project/common/util/log';
import { sentenceTranslationField } from '@project/common/components/settings-model';
import {
    humanReadableTime,
    surroundingSubtitlesAroundInterval,
    subtitleIntersectsTimeInterval,
    joinSubtitles,
    extractText,
} from '@project/common/util';
import type { RefObject } from 'react';
import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import makeStyles from '@mui/styles/makeStyles';
import type {
    AnkiExportMode,
    CaptureStreamingFrameResult,
    CardModel,
    MediaFragmentModel,
    StreamingImagePreviewCapability,
    SubtitleModel,
} from '@project/common';
import { useAnkiDialogAudio } from '@project/common/hooks/use-anki-dialog-audio';
import { MediaFragment } from '@project/common';
import { droppedImageBlob } from '@project/common/components/dropped-image';
import type { AnkiSettings, Profile } from '@project/common/settings';
import { sortedAnkiFieldModels } from '@project/common/settings';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import RestoreIcon from '@mui/icons-material/Restore';
import SettingsIcon from '@mui/icons-material/Settings';
import CloseIcon from '@mui/icons-material/Close';
import SearchIcon from '@mui/icons-material/Search';
import Slider from '@mui/material/Slider';
import Toolbar from '@mui/material/Toolbar';
import Tooltip from '@project/common/components/Tooltip';
import Typography from '@mui/material/Typography';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import ListField from '@project/common/components/ListField';
import type { Anki, ExportParams } from '@project/common/anki';
import { isFirefox } from '@project/common/browser-detection';
import SentenceField from '@project/common/components/SentenceField';
import DefinitionField from '@project/common/components/DefinitionField';
import WordField from '@project/common/components/WordField';
import CustomField from '@project/common/components/CustomField';
import AudioField from '@project/common/components/AudioField';
import ImageField from '@project/common/components/ImageField';
import TimestampSliderLabel from '@project/common/components/TimestampSliderLabel';
import ImageDialog from '@project/common/components/ImageDialog';
import type { StreamingImagePreviewCandidate } from '@project/common/components/ImageField';
import MiniProfileSelector from '@project/common/components/MiniProfileSelector';
import Alert from '@mui/material/Alert';
import { isMacOs } from '@project/common/device-detection/mac';
import AnkiDialogButton from '@project/common/components/AnkiDialogButton';
import type { Theme } from '@mui/material/styles';
import TutorialBubble from '@project/common/components/TutorialBubble';
import AnkiDialogTutorialBubble from '@project/common/components/AnkiDialogTutorialBubble';
import CardSelectView from '@project/common/components/CardSelectView';

const quickSelectShortcut = isMacOs ? '⌘+⇧+Enter' : 'Alt+Shift+Enter';

const useStyles = makeStyles<Theme>((theme) => ({
    root: {
        '& .MuiTextField-root': {
            marginBottom: theme.spacing(1),
        },
    },
    title: {
        flexGrow: 1,
    },
    mediaField: {
        cursor: 'pointer',
        '& input': {
            cursor: 'pointer',
        },
    },
    rangeSelectSlider: {
        '& .MuiSlider-markLabel': {
            transform: 'translateX(-3%)',
            background: theme.palette.mode === 'dark' ? '#222' : '#ddd',
            borderRadius: theme.spacing(1),
            paddingLeft: theme.spacing(1),
            paddingRight: theme.spacing(1),
            color: theme.palette.text.disabled,
        },
        '& .MuiSlider-markLabelActive': {
            opacity: 1,
            color: theme.palette.text.primary,
        },
    },
}));

const boundaryIntervalSubtitleCountRadius = 1;
const boundaryIntervalSubtitleTimeRadius = 5000;

const boundaryIntervalFromCard = (subtitle: SubtitleModel, theSurroundingSubtitles: SubtitleModel[]) => {
    const { surroundingSubtitles: subtitlesToDisplay } = surroundingSubtitlesAroundInterval(
        theSurroundingSubtitles,
        subtitle.start,
        subtitle.end,
        boundaryIntervalSubtitleCountRadius,
        boundaryIntervalSubtitleTimeRadius
    );

    let min: number | null = null;
    let max: number | null = null;

    for (const s of subtitlesToDisplay ?? []) {
        if (min === null || s.start < min) {
            min = s.start;
        }

        if (max === null || s.end > max) {
            max = s.end;
        }
    }

    return min !== null && max !== null && [min, max];
};

type Mark = {
    value: number;
    label: string;
};

const sliderMarksFromCard = (
    surroundingSubtitles: SubtitleModel[],
    boundary: number[] | undefined
): Mark[] | undefined => {
    if (boundary === undefined) {
        return undefined;
    }

    const seenTimestamps: any = {};

    return surroundingSubtitles
        .filter((s) => s.text.trim() !== '' || s.textImage !== undefined)
        .map((s) => {
            if (s.start in seenTimestamps) {
                return null;
            }

            seenTimestamps[s.start] = true;

            return {
                value: s.start,
                label: `${s.text.trim().substring(0, Math.min(s.text.length, 3))}...`,
            };
        })
        .filter((mark: Mark | null) => mark !== null)
        .filter((mark: Mark | null) => mark!.value >= boundary[0] && mark!.value <= boundary[1]);
};

const sliderValueLabelFormat = (ms: number) => {
    return humanReadableTime(ms, true);
};

enum TutorialStep {
    dialog = 1,
    wordField = 2,
    configure = 3,
    export = 4,
}

export interface AnkiDialogState {
    replacementImage?: MediaFragmentModel;
    text: string;
    sentenceEdited: boolean;
    subtitle: SubtitleModel;
    surroundingSubtitles: SubtitleModel[];
    definition: string;
    word: string;
    source: string;
    url: string;
    track1: string;
    track2: string;
    track3: string;
    customFieldValues: { [key: string]: string };
    lastAppliedTimestampIntervalToText?: number[];
    lastAppliedTimestampIntervalToAudio?: number[];
    initialTimestampInterval?: number[];
    timestampBoundaryInterval?: number[];
    timestampInterval?: number[];
}

interface AnkiDialogProps {
    open: boolean;
    disabled: boolean;
    card: CardModel;
    onProceed: (params: ExportParams) => Promise<void>;
    onRerecord?: () => void;
    onCancel: () => void;
    onOpenSettings?: () => void;
    onCopyToClipboard: (blob: Blob) => void;
    settings: AnkiSettings;
    anki: Anki;
    source?: string;
    initialTimestampInterval?: number[];
    timestampBoundaryInterval?: number[];
    timestampInterval?: number[];
    lastAppliedTimestampIntervalToText?: number[];
    lastAppliedTimestampIntervalToAudio?: number[];
    initialSentenceEdited?: boolean;
    stateRef?: RefObject<AnkiDialogState | undefined>;
    initialCardSelectDialogOpen?: boolean;
    openCardSelectDialogActionRef?: RefObject<(() => void) | undefined>;
    mp3Encoder: (blob: Blob, extension: string) => Promise<Blob>;
    profiles?: Profile[];
    activeProfile?: string;
    onSetActiveProfile?: (profile: string | undefined) => void;
    lastSelectedExportMode?: AnkiExportMode;
    showQuickSelectFtue?: boolean;
    onDismissShowQuickSelectFtue?: () => void;
    inTutorial?: boolean;
    /** Translates the opening sentence to pre-fill the Sentence Translation field. */
    onRequestTranslation?: (sentence: string) => Promise<string | undefined>;
    streamingImagePreview?: StreamingImagePreviewCapability;
    onCaptureStreamingFrame?: (
        sessionId: string,
        timestampMs: number,
        holdPosition?: boolean
    ) => Promise<CaptureStreamingFrameResult>;
}

const AnkiDialog = ({
    open,
    disabled,
    card,
    onProceed,
    onCancel,
    onOpenSettings,
    onRerecord,
    onCopyToClipboard,
    settings,
    anki,
    source: initialSource,
    timestampInterval: initialSelectedTimestampInterval,
    timestampBoundaryInterval: forceTimestampBoundaryInterval,
    initialTimestampInterval: forceInitialTimestampInterval,
    lastAppliedTimestampIntervalToText: initialLastAppliedTimestampIntervalToText,
    lastAppliedTimestampIntervalToAudio: initialLastAppliedTimestampIntervalToAudio,
    initialSentenceEdited,
    stateRef,
    initialCardSelectDialogOpen,
    openCardSelectDialogActionRef,
    mp3Encoder,
    profiles,
    activeProfile,
    onSetActiveProfile,
    lastSelectedExportMode,
    showQuickSelectFtue,
    onDismissShowQuickSelectFtue,
    inTutorial,
    onRequestTranslation,
    streamingImagePreview,
    onCaptureStreamingFrame,
}: AnkiDialogProps) => {
    const classes = useStyles();
    const [definition, setDefinition] = useState<string>('');
    const [text, setText] = useState<string>('');
    const editedSubtitleFields = useRef(new Set<'sentence' | 0 | 1 | 2>());
    const [word, setWord] = useState<string>('');
    const [source, setSource] = useState<string>('');
    const [tags, setTags] = useState<string[]>(settings.tags);
    const [url, setUrl] = useState<string>(card.url ?? '');
    const [track1, setTrack1] = useState<string>('');
    const [track2, setTrack2] = useState<string>('');
    const [track3, setTrack3] = useState<string>('');
    const [customFieldValues, setCustomFieldValues] = useState<{ [key: string]: string }>({});
    // Set once a translation is in the field (typed or looked up), so a reopen of the same draft doesn't replace it.
    const translationSettled = useRef(false);
    const [selectedInterval, setTimestampInterval] = useState<number[]>();
    const [selectedSubtitles, setSelectedSubtitles] = useState<SubtitleModel[]>([]);
    const [initialTimestampInterval, setInitialTimestampInterval] = useState<number[]>();
    const [initialTimestampBoundaryInterval, setInitialTimestampBoundaryInterval] = useState<number[]>();
    const [timestampBoundaryInterval, setTimestampBoundaryInterval] = useState<number[]>();
    const [timestampMarks, setTimestampMarks] = useState<Mark[]>();
    const [lastAppliedTimestampIntervalToText, setLastAppliedTimestampIntervalToText] = useState<number[]>();
    const [width, setWidth] = useState<number>(0);
    const [ankiIsAvailable, setAnkiIsAvailable] = useState<boolean>(true);
    const [imageDialogOpen, setImageDialogOpen] = useState<boolean>(false);
    const [cardSelectDialogOpen, setCardSelectDialogOpen] = useState<boolean>(initialCardSelectDialogOpen ?? false);
    const [selectedNoteIdsToUpdate, setSelectedNoteIdsToUpdate] = useState<number[]>();
    const [image, setImage] = useState<MediaFragment>();
    const [replacementImage, setReplacementImage] = useState<MediaFragmentModel>();
    const [streamingPreviewTimestamp, setStreamingPreviewTimestamp] = useState<number>();
    const [streamingPreviewBusy, setStreamingPreviewBusy] = useState(false);
    // An action clicked while a frame loads waits for it, so the card gets the frame the user picked.
    const [queuedProceed, setQueuedProceed] = useState<{ mode: AnkiExportMode; noteIds?: number[] }>();
    const imageDrop = useRef<AbortController>(undefined);
    const [imageDropStatus, setImageDropStatus] = useState<'loading' | 'failed'>();
    const [imageTimestampInterval, setImageTimestampInterval] = useState<number[]>();
    const dialogRef = useRef<HTMLDivElement>(undefined);
    const dialogRefCallback = useCallback((element: HTMLDivElement) => {
        dialogRef.current = element;
        setWidth(element?.getBoundingClientRect().width ?? 0);
    }, []);
    const { t } = useTranslation();
    const ankiFieldModels = sortedAnkiFieldModels(settings);
    const showsAudioField = ankiFieldModels.some(
        (model) => !model.custom && model.key === 'audio' && model.field.display
    );

    const {
        audioClip,
        captureRange: availableCaptureRange,
        declaredCaptureRange,
        needsRerecord,
        outsideCapture,
        restoringTrim,
        trimFailed,
        audioInterval: lastAppliedTimestampIntervalToAudio,
        applyAudioInterval,
        rerecord,
        recording,
        failed: recordingFailed,
        clampTimestampInterval,
    } = useAnkiDialogAudio(card, open, settings, mp3Encoder, showsAudioField ? selectedInterval : undefined);
    const captureRange = showsAudioField ? availableCaptureRange : undefined;
    const captureBoundary = showsAudioField ? declaredCaptureRange : undefined;
    const timestampInterval = useMemo(
        () => selectedInterval ?? (captureRange && [captureRange.start, captureRange.end]),
        [selectedInterval, captureRange]
    );
    const exportDisabled =
        disabled || recording || restoringTrim || outsideCapture || trimFailed || imageDropStatus === 'loading';

    if (stateRef) {
        stateRef.current = {
            replacementImage,
            text,
            sentenceEdited: editedSubtitleFields.current.has('sentence'),
            subtitle: card.subtitle,
            surroundingSubtitles: card.surroundingSubtitles,
            definition,
            word,
            source,
            url,
            track1,
            track2,
            track3,
            customFieldValues,
            initialTimestampInterval,
            timestampBoundaryInterval,
            lastAppliedTimestampIntervalToText,
            lastAppliedTimestampIntervalToAudio,
            timestampInterval,
        };
    }

    const subtitlesForTimestampInterval = useCallback(
        (interval: number[]) =>
            card.surroundingSubtitles.filter(
                (subtitle) =>
                    subtitleIntersectsTimeInterval(subtitle, interval) ||
                    (interval[0] < interval[1] && subtitle.start <= interval[0] && subtitle.end >= interval[1])
            ),
        [card.surroundingSubtitles]
    );
    const textForTimestampInterval = useCallback(
        (interval: number[], track?: number) =>
            joinSubtitles(
                subtitlesForTimestampInterval(interval).filter((s) => track === undefined || s.track === track)
            ),
        [subtitlesForTimestampInterval]
    );

    const {
        text: initialText,
        definition: initialDefinition,
        word: initialWord,
        customFieldValues: initialCustomFieldValues,
    } = card;

    useEffect(() => {
        setText(initialText ?? extractText(card.subtitle, card.surroundingSubtitles) ?? '');
        setDefinition(initialDefinition ?? '');
        setWord(initialWord ?? '');
        setSource(initialSource ?? `${card.subtitleFileName} (${humanReadableTime(card.subtitle.start)})`);
        setUrl(card.url ?? '');
        setTrack1(extractText(card.subtitle, card.surroundingSubtitles, 0));
        setTrack2(extractText(card.subtitle, card.surroundingSubtitles, 1));
        setTrack3(extractText(card.subtitle, card.surroundingSubtitles, 2));
        setCustomFieldValues(initialCustomFieldValues ?? {});
        translationSettled.current = false;
    }, [
        card.subtitle,
        card.surroundingSubtitles,
        card.url,
        card.subtitleFileName,
        initialText,
        initialSource,
        initialDefinition,
        initialWord,
        initialCustomFieldValues,
    ]);

    // A custom Anki field keeps the sentence translation separate from the word definition.
    const translationMapped = Boolean(settings.customAnkiFields[sentenceTranslationField]?.trim());
    const translation = customFieldValues[sentenceTranslationField] ?? '';
    const openingSentence =
        initialText ??
        textForTimestampInterval(initialSelectedTimestampInterval ?? [card.subtitle.start, card.subtitle.end]);
    const initialTranslation = initialCustomFieldValues?.[sentenceTranslationField];
    const translationOptions = useRef({ translationMapped, onRequestTranslation });
    translationOptions.current = { translationMapped, onRequestTranslation };
    // Look up only while the draft has no translation: a resumed draft (re-record, retake) keeps the one it has,
    // and retries one whose lookup never landed.
    useEffect(() => {
        const { translationMapped, onRequestTranslation } = translationOptions.current;
        if (
            !open ||
            !onRequestTranslation ||
            !translationMapped ||
            !openingSentence.trim() ||
            initialTranslation !== undefined
        ) {
            return;
        }
        let cancelled = false;
        // Defer until setup completes so cleanup can cancel a discarded render before it sends a lookup.
        void Promise.resolve()
            .then(() => {
                if (cancelled || translationSettled.current) return;
                return onRequestTranslation(openingSentence);
            })
            .then((result) => {
                if (!cancelled && !translationSettled.current && result) {
                    translationSettled.current = true;
                    setCustomFieldValues((current) => ({ ...current, [sentenceTranslationField]: result }));
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [open, card.subtitle, openingSentence, initialTranslation, translationMapped]);

    useEffect(() => {
        anki.version()
            .then(() => {
                setAnkiIsAvailable(true);
            })
            .catch(() => {
                setAnkiIsAvailable(false);
            });
    }, [anki]);

    useEffect(() => {
        setTags(settings.tags);
    }, [settings.tags]);

    useEffect(() => {
        const subtitleInterval = [card.subtitle.start, card.subtitle.end];
        const capturedInterval = captureBoundary && [captureBoundary.start, captureBoundary.end];
        const timestampInterval = initialSelectedTimestampInterval ?? capturedInterval ?? subtitleInterval;
        const subtitleBoundary = boundaryIntervalFromCard(card.subtitle, card.surroundingSubtitles) || undefined;
        const timestampBoundaryInterval = captureBoundary
            ? [
                  Math.min(
                      subtitleBoundary?.[0] ?? Infinity,
                      Math.max(0, captureBoundary.start - boundaryIntervalSubtitleTimeRadius)
                  ),
                  Math.max(subtitleBoundary?.[1] ?? 0, captureBoundary.end + boundaryIntervalSubtitleTimeRadius),
              ]
            : (subtitleBoundary ??
              (card.file && !card.audio
                  ? [
                        Math.max(0, card.subtitle.start - boundaryIntervalSubtitleTimeRadius),
                        card.subtitle.end + boundaryIntervalSubtitleTimeRadius,
                    ]
                  : undefined));
        const timestampMarks = sliderMarksFromCard(card.surroundingSubtitles, timestampBoundaryInterval);
        const appliedTextInterval =
            initialLastAppliedTimestampIntervalToText ?? (captureBoundary ? subtitleInterval : timestampInterval);
        const selectedSubtitles = subtitlesForTimestampInterval(appliedTextInterval);
        editedSubtitleFields.current.clear();
        if (initialSentenceEdited ?? openingSentence.trim() !== joinSubtitles(selectedSubtitles).trim()) {
            editedSubtitleFields.current.add('sentence');
        }
        setText(openingSentence);
        const trackText = (track: number) => joinSubtitles(selectedSubtitles.filter((s) => s.track === track));
        setTrack1(trackText(0));
        setTrack2(trackText(1));
        setTrack3(trackText(2));
        setTimestampInterval(captureBoundary ? initialSelectedTimestampInterval : timestampInterval);
        setSelectedSubtitles(selectedSubtitles);
        setInitialTimestampInterval(capturedInterval ?? forceInitialTimestampInterval ?? timestampInterval);
        setLastAppliedTimestampIntervalToText(appliedTextInterval);
        applyAudioInterval(initialLastAppliedTimestampIntervalToAudio || timestampInterval);
        const selectedBoundary = forceTimestampBoundaryInterval ?? timestampBoundaryInterval;
        setTimestampBoundaryInterval(
            selectedBoundary && [
                Math.min(selectedBoundary[0], timestampInterval[0]),
                Math.max(selectedBoundary[1], timestampInterval[1]),
            ]
        );
        setInitialTimestampBoundaryInterval(timestampBoundaryInterval);
        setTimestampMarks(timestampMarks);
    }, [
        card.subtitle,
        card.surroundingSubtitles,
        card.file,
        card.audio,
        captureBoundary,
        applyAudioInterval,
        openingSentence,
        forceInitialTimestampInterval,
        initialSelectedTimestampInterval,
        forceTimestampBoundaryInterval,
        initialLastAppliedTimestampIntervalToText,
        initialLastAppliedTimestampIntervalToAudio,
        initialSentenceEdited,
        subtitlesForTimestampInterval,
    ]);

    const boundedInterval = timestampBoundaryInterval && clampTimestampInterval(timestampBoundaryInterval);
    const sliderBoundaryInterval =
        boundedInterval && boundedInterval[0] < boundedInterval[1] ? boundedInterval : undefined;
    const sliderInterval = timestampInterval && clampTimestampInterval(timestampInterval);
    const appliedAudioInterval =
        lastAppliedTimestampIntervalToAudio && clampTimestampInterval(lastAppliedTimestampIntervalToAudio);

    const handleLocalRerecord = useCallback(() => {
        if (!disabled && !recording && timestampInterval) rerecord(timestampInterval);
    }, [disabled, recording, timestampInterval, rerecord]);

    const handleStreamRerecord = useCallback(() => {
        audioClip?.stop();
        onRerecord?.();
    }, [audioClip, onRerecord]);

    const buildExportParams = useCallback(
        (mode: AnkiExportMode, noteId?: number): ExportParams => ({
            text,
            track1,
            track2,
            track3,
            definition,
            audioClip,
            image,
            word,
            source,
            url,
            customFieldValues,
            tags,
            mode,
            noteId,
        }),
        [text, track1, track2, track3, definition, audioClip, image, word, source, url, customFieldValues, tags]
    );

    const handlePlayAudio = useCallback(
        async (e: React.MouseEvent<HTMLDivElement>) => {
            if (audioClip?.error !== undefined) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            audioClip!.play().catch((error) => asbInfo('anki/ui', error));
        },
        [audioClip]
    );

    const handleCustomFieldChange = useCallback(
        (customFieldName: string, value: string) => {
            const newCustomFieldValues: { [fieldName: string]: string } = {};
            Object.assign(newCustomFieldValues, customFieldValues);
            newCustomFieldValues[customFieldName] = value;
            setCustomFieldValues(newCustomFieldValues);
        },
        [customFieldValues]
    );

    useLayoutEffect(() => {
        if (!open) {
            return;
        }

        setImageDropStatus(undefined);
        setReplacementImage(undefined);
        setStreamingPreviewTimestamp(undefined);
        setImage((previousImage) => {
            previousImage?.dispose();
            const image = MediaFragment.fromCard(
                card,
                settings.maxImageWidth,
                settings.maxImageHeight,
                settings.mediaFragmentFormat,
                settings.mediaFragmentTrimStart,
                settings.mediaFragmentTrimEnd,
                settings.mediaFragmentMaxClipLength,
                settings.trimBlackBars
            );

            setImageTimestampInterval(
                image?.extension === 'webm' && image.endTimestamp !== undefined
                    ? [image.timestamp, image.endTimestamp]
                    : undefined
            );

            return image;
        });

        return () => {
            imageDrop.current?.abort();
            imageDrop.current = undefined;
        };
    }, [
        card,
        open,
        settings.maxImageWidth,
        settings.maxImageHeight,
        settings.mediaFragmentFormat,
        settings.mediaFragmentTrimStart,
        settings.mediaFragmentTrimEnd,
        settings.mediaFragmentMaxClipLength,
        settings.trimBlackBars,
    ]);

    useEffect(() => {
        if (!open && image) {
            image.dispose();
            setImage(undefined);
        }
    }, [open, image]);

    const handleViewImage = useCallback(
        async (e: React.MouseEvent<HTMLElement>) => {
            if (image?.error !== undefined) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            setImageDialogOpen(true);
        },
        [image]
    );

    useLayoutEffect(() => setImageDialogOpen(false), [card]);

    const handleCloseImageDialog = useCallback(() => setImageDialogOpen(false), []);

    const handleDropImage = useCallback(
        async (data: DataTransfer) => {
            imageDrop.current?.abort();
            const drop = new AbortController();
            imageDrop.current = drop;
            setImageDropStatus('loading');

            try {
                const blob = await droppedImageBlob(data, drop.signal);
                const replacement = await MediaFragment.pngImageFromBlob(blob);
                if (drop.signal.aborted) {
                    return;
                }

                setImage((original) => {
                    original?.dispose();
                    return MediaFragment.fromPngImage(replacement, card.mediaTimestamp ?? card.subtitle.start);
                });
                setReplacementImage(replacement);
                setStreamingPreviewTimestamp(undefined);
                setImageTimestampInterval(undefined);
                setImageDropStatus(undefined);
            } catch (error) {
                if (!drop.signal.aborted) {
                    asbInfo('anki/ui', error);
                    setImageDropStatus('failed');
                }
            }
        },
        [card.mediaTimestamp, card.subtitle.start]
    );

    const handleImageTimestampChange = useCallback((timestamp: number) => {
        setImage((image) => {
            if (!image) {
                return;
            }

            return image.atTimestamp(timestamp);
        });
    }, []);

    const handleApplyStreamingImage = useCallback(
        (candidate: StreamingImagePreviewCandidate) => {
            setImage((previousImage) => {
                previousImage?.dispose();
                return MediaFragment.fromBase64(
                    card.subtitleFileName,
                    candidate.timestampMs,
                    candidate.base64,
                    candidate.extension,
                    undefined,
                    false
                );
            });
            setReplacementImage({
                base64: candidate.base64,
                extension: candidate.extension,
                timestampMs: candidate.timestampMs,
            });
            setStreamingPreviewTimestamp(candidate.timestampMs);
            setImageTimestampInterval(undefined);
            setImageDropStatus(undefined);
        },
        [card.subtitleFileName]
    );

    const canScrubStreamingImage =
        streamingImagePreview !== undefined &&
        onCaptureStreamingFrame !== undefined &&
        !card.file &&
        image !== undefined &&
        image.error === undefined &&
        !image.animated &&
        image.extension !== 'webm';

    const streamingPreviewProps = useMemo(() => {
        if (!canScrubStreamingImage || !streamingImagePreview || !onCaptureStreamingFrame) {
            return undefined;
        }
        return {
            capability: {
                ...streamingImagePreview,
                initialTimestampMs: streamingPreviewTimestamp ?? streamingImagePreview.initialTimestampMs,
            },
            captureFrame: (timestampMs: number, holdPosition?: boolean) =>
                streamingImagePreview.docked
                    ? onCaptureStreamingFrame(streamingImagePreview.sessionId, timestampMs, holdPosition)
                    : onCaptureStreamingFrame(streamingImagePreview.sessionId, timestampMs),
            onPending: setStreamingPreviewBusy,
            onApply: handleApplyStreamingImage,
        };
    }, [
        canScrubStreamingImage,
        streamingImagePreview,
        onCaptureStreamingFrame,
        streamingPreviewTimestamp,
        handleApplyStreamingImage,
    ]);

    const handleImageTimestampIntervalChange = useCallback(
        (newTimestampInterval: number[]) => {
            const file = card.file;

            if (settings.mediaFragmentFormat !== 'webm' || !file) {
                return;
            }

            setImageTimestampInterval(newTimestampInterval);

            setImage((previousImage) => {
                previousImage?.dispose();
                return MediaFragment.fromWebmFile(
                    file,
                    newTimestampInterval[0],
                    newTimestampInterval[1],
                    settings.maxImageWidth,
                    settings.maxImageHeight
                );
            });
        },
        [card.file, settings.maxImageWidth, settings.maxImageHeight, settings.mediaFragmentFormat]
    );

    const applyTimestampIntervalToAllTracks = useCallback(
        (interval: number[]) => {
            const edited = editedSubtitleFields.current;
            if (!edited.has('sentence')) setText(textForTimestampInterval(interval));
            if (!edited.has(0)) setTrack1(textForTimestampInterval(interval, 0));
            if (!edited.has(1)) setTrack2(textForTimestampInterval(interval, 1));
            if (!edited.has(2)) setTrack3(textForTimestampInterval(interval, 2));
        },
        [textForTimestampInterval]
    );

    const handleTimestampIntervalChange = useCallback(
        (_: Event, newValue: number | number[], activeThumb: number) => {
            if (!Array.isArray(newValue)) return;
            let newTimestampInterval = clampTimestampInterval(newValue);
            if (captureRange && timestampInterval) {
                const [start, end] = timestampInterval;
                newTimestampInterval =
                    activeThumb === 0
                        ? [Math.min(newTimestampInterval[0], end - 1), end]
                        : [start, Math.max(newTimestampInterval[1], start + 1)];
            }
            setTimestampInterval(newTimestampInterval);
            setSelectedSubtitles(subtitlesForTimestampInterval(newTimestampInterval));
            applyTimestampIntervalToAllTracks(newTimestampInterval);
            setLastAppliedTimestampIntervalToText(newTimestampInterval);

            if (onRerecord === undefined && audioClip?.isSliceable() === true) {
                applyAudioInterval(newTimestampInterval);
            }
        },
        [
            subtitlesForTimestampInterval,
            audioClip,
            onRerecord,
            applyTimestampIntervalToAllTracks,
            applyAudioInterval,
            clampTimestampInterval,
            captureRange,
            timestampInterval,
        ]
    );

    const handleResetTimestampInterval = useCallback(() => {
        if (!initialTimestampBoundaryInterval) {
            return;
        }

        const resetInterval = captureRange
            ? [captureRange.start, captureRange.end]
            : initialTimestampInterval && clampTimestampInterval(initialTimestampInterval);
        setTimestampInterval(captureRange ? undefined : resetInterval);
        setTimestampBoundaryInterval(initialTimestampBoundaryInterval);
        setTimestampMarks(sliderMarksFromCard(card.surroundingSubtitles, initialTimestampBoundaryInterval));
        const subtitleInterval = captureRange ? [card.subtitle.start, card.subtitle.end] : resetInterval;
        setSelectedSubtitles(subtitleInterval ? subtitlesForTimestampInterval(subtitleInterval) : []);

        if (subtitleInterval) {
            applyTimestampIntervalToAllTracks(subtitleInterval);
            setLastAppliedTimestampIntervalToText(subtitleInterval);
        }
        if (resetInterval && onRerecord === undefined && audioClip?.isSliceable()) {
            applyAudioInterval(resetInterval);
        }
    }, [
        initialTimestampInterval,
        initialTimestampBoundaryInterval,
        card.surroundingSubtitles,
        card.subtitle,
        subtitlesForTimestampInterval,
        applyTimestampIntervalToAllTracks,
        clampTimestampInterval,
        onRerecord,
        audioClip,
        applyAudioInterval,
        captureRange,
    ]);

    const handleZoomInTimestampInterval = useCallback(() => {
        if (!timestampBoundaryInterval || !timestampInterval) {
            return;
        }

        const boundary = clampTimestampInterval(timestampBoundaryInterval);
        const interval = clampTimestampInterval(timestampInterval);
        const newMin = (boundary[0] + interval[0]) / 2;
        const newMax = (boundary[1] + interval[1]) / 2;
        const newTimestampBoundaryInterval = [newMin, newMax];
        setTimestampBoundaryInterval(newTimestampBoundaryInterval);
        setTimestampMarks(sliderMarksFromCard(card.surroundingSubtitles, newTimestampBoundaryInterval));
    }, [timestampBoundaryInterval, timestampInterval, card.surroundingSubtitles, clampTimestampInterval]);

    const handleZoomOutTimestampInterval = useCallback(() => {
        if (!timestampBoundaryInterval || !timestampInterval) {
            return;
        }

        const boundary = clampTimestampInterval(timestampBoundaryInterval);
        const interval = clampTimestampInterval(timestampInterval);
        const currentLength = boundary[1] - boundary[0];
        const minimumChange = currentLength / 4;
        const newMin = Math.max(0, Math.min(boundary[0] - minimumChange, 2 * boundary[0] - interval[0]));
        const newMax = Math.max(boundary[1] + minimumChange, 2 * boundary[1] - interval[1]);
        const newTimestampBoundaryInterval = clampTimestampInterval([newMin, newMax]);
        setTimestampBoundaryInterval(newTimestampBoundaryInterval);
        setTimestampMarks(sliderMarksFromCard(card.surroundingSubtitles, newTimestampBoundaryInterval));
    }, [timestampBoundaryInterval, timestampInterval, card.surroundingSubtitles, clampTimestampInterval]);

    const handleCopyImageToClipboard = useCallback(
        async (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
            e.stopPropagation();

            if (!image) {
                return;
            }

            if (image.animated) {
                return;
            }

            onCopyToClipboard(await image.pngBlob());
        },
        [image, onCopyToClipboard]
    );

    const showsAudio = audioClip !== undefined && showsAudioField;
    const subtitleTimeline = sliderInterval &&
        sliderBoundaryInterval &&
        timestampMarks && {
            value: sliderInterval,
            min: sliderBoundaryInterval[0],
            max: sliderBoundaryInterval[1],
            marks: timestampMarks.filter(
                (mark) => mark.value >= sliderBoundaryInterval[0] && mark.value <= sliderBoundaryInterval[1]
            ),
        };

    const updateSpecificButtonRef = useRef<HTMLButtonElement | null>(null);
    const updateLastButtonRef = useRef<HTMLButtonElement | null>(null);
    const openInAnkiButtonRef = useRef<HTMLButtonElement | null>(null);
    const exportButtonRef = useRef<HTMLButtonElement | null>(null);
    const lastSelectedExportModeRef = useRef<AnkiExportMode>(undefined);
    lastSelectedExportModeRef.current = lastSelectedExportMode;
    const [focusedAction, setFocusedAction] = useState<AnkiExportMode>();

    const focusedButton = () => {
        const activeElement = document.activeElement;

        if (!activeElement) {
            return undefined;
        }

        for (const buttonRef of [exportButtonRef, openInAnkiButtonRef, updateLastButtonRef]) {
            if (buttonRef.current === activeElement) {
                return buttonRef.current;
            }
        }

        return undefined;
    };

    const focusOnPreferredAction = useCallback(() => {
        const preferredExportMode = lastSelectedExportModeRef.current;

        if (preferredExportMode === undefined) {
            return;
        }

        setFocusedAction(preferredExportMode);
    }, []);

    const handleActionBlur = useCallback(() => setFocusedAction(undefined), []);

    useEffect(() => {
        if (open && !exportDisabled) {
            focusOnPreferredAction();
        }
    }, [open, exportDisabled, focusOnPreferredAction]);

    const handleProceed = useCallback(
        async (mode: AnkiExportMode, noteIds?: number[]) => {
            if (exportDisabled) {
                return;
            }
            if (streamingPreviewBusy) {
                setQueuedProceed({ mode, noteIds });
                return;
            }
            if (mode === 'updateSpecific') {
                for (const noteId of noteIds ?? []) {
                    await onProceed(buildExportParams(mode, noteId));
                }
            } else {
                void onProceed(buildExportParams(mode));
            }
        },
        [buildExportParams, onProceed, exportDisabled, streamingPreviewBusy]
    );

    useEffect(() => {
        if (!queuedProceed || streamingPreviewBusy) return;
        setQueuedProceed(undefined);
        void handleProceed(queuedProceed.mode, queuedProceed.noteIds);
    }, [queuedProceed, streamingPreviewBusy, handleProceed]);

    const handleOpenInAnki = useCallback(() => handleProceed('gui'), [handleProceed]);
    const handleUpdateLastCard = useCallback(() => handleProceed('updateLast'), [handleProceed]);
    const handleUpdateSelectedCards = useCallback(
        async (noteIds: number[]) => {
            await handleProceed('updateSpecific', noteIds);
            setCardSelectDialogOpen(false);
        },
        [handleProceed]
    );
    const handleExport = useCallback(() => handleProceed('default'), [handleProceed]);

    useEffect(() => {
        const listener = (e: KeyboardEvent) => {
            if ((e.metaKey || e.altKey) && e.shiftKey) {
                if (e.key === 'Enter') {
                    const focused = focusedButton();
                    if (focused === undefined) {
                        focusOnPreferredAction();
                    } else {
                        focused?.click();
                    }
                }
            }
        };
        document.addEventListener('keydown', listener);
        return () => document.removeEventListener('keydown', listener);
    }, [focusOnPreferredAction]);

    const openCardSelectDialog = useCallback(() => setCardSelectDialogOpen(true), []);

    if (openCardSelectDialogActionRef) {
        openCardSelectDialogActionRef.current = openCardSelectDialog;
    }

    const [tutorialStep, setTutorialStep] = useState<TutorialStep>(TutorialStep.dialog);
    const effectiveInTutorial = inTutorial && !cardSelectDialogOpen && !imageDialogOpen;

    const timeline = subtitleTimeline && (
        <div role="group" aria-label={t('ankiDialog.subtitleRange')}>
            <Grid container direction="row">
                <Grid item style={{ flexGrow: 1 }}>
                    <Slider
                        slots={{ valueLabel: TimestampSliderLabel }}
                        {...subtitleTimeline}
                        valueLabelFormat={sliderValueLabelFormat}
                        getAriaLabel={(index) =>
                            t(index === 0 ? 'ankiDialog.subtitleRangeStart' : 'ankiDialog.subtitleRangeEnd')
                        }
                        onChange={handleTimestampIntervalChange}
                        step={1}
                        shiftStep={100}
                        disableSwap={captureRange !== undefined}
                        valueLabelDisplay="auto"
                        className={classes.rangeSelectSlider}
                        color="primary"
                    />
                </Grid>
                <Grid item>
                    <Tooltip title={t('ankiDialog.resetSlider')}>
                        <span>
                            <IconButton
                                aria-label={t('ankiDialog.resetSlider')}
                                edge="end"
                                style={{ marginTop: -4 }}
                                onClick={handleResetTimestampInterval}
                            >
                                <RestoreIcon fontSize="small" />
                            </IconButton>
                        </span>
                    </Tooltip>
                </Grid>
                <Grid item>
                    <Tooltip title={t('ankiDialog.zoomIn')}>
                        <span>
                            <IconButton edge="end" style={{ marginTop: -4 }} onClick={handleZoomInTimestampInterval}>
                                <ZoomInIcon fontSize="small" />
                            </IconButton>
                        </span>
                    </Tooltip>
                </Grid>
                <Grid item>
                    <Tooltip title={t('ankiDialog.zoomOut')}>
                        <span>
                            <IconButton edge="end" style={{ marginTop: -4 }} onClick={handleZoomOutTimestampInterval}>
                                <ZoomOutIcon fontSize="small" />
                            </IconButton>
                        </span>
                    </Tooltip>
                </Grid>
            </Grid>
        </div>
    );

    return (
        <>
            <Dialog
                open={open}
                disableRestoreFocus
                disableEnforceFocus
                fullWidth
                fullScreen={streamingImagePreview?.docked}
                hideBackdrop={streamingImagePreview?.docked}
                maxWidth="sm"
                scroll="paper"
                onClose={onCancel}
                slotProps={
                    streamingImagePreview?.docked
                        ? undefined
                        : { paper: { sx: { maxHeight: 'calc(100dvh - 32px)', m: 2 } } }
                }
            >
                <Toolbar>
                    <AnkiDialogTutorialBubble
                        disabled={!effectiveInTutorial}
                        onConfirm={() => setTutorialStep(TutorialStep.wordField)}
                        show={tutorialStep === TutorialStep.dialog}
                    >
                        <Typography variant="h6" className={classes.title}>
                            {t('ankiDialog.title')}
                        </Typography>
                    </AnkiDialogTutorialBubble>
                    {profiles !== undefined && onSetActiveProfile && (
                        <MiniProfileSelector
                            profiles={profiles}
                            activeProfile={activeProfile}
                            onSetActiveProfile={onSetActiveProfile}
                        />
                    )}
                    {onOpenSettings && (
                        <TutorialBubble
                            placement="bottom"
                            disabled={!effectiveInTutorial}
                            show={tutorialStep === TutorialStep.configure}
                            text={t('ftue.configureAnki')}
                            onConfirm={() => setTutorialStep(TutorialStep.export)}
                        >
                            <IconButton
                                edge="end"
                                onClick={() => {
                                    if (tutorialStep === TutorialStep.configure) {
                                        setTutorialStep(TutorialStep.export);
                                    }

                                    onOpenSettings();
                                }}
                            >
                                <Badge invisible={ankiIsAvailable} badgeContent={'!'} color="error">
                                    <SettingsIcon />
                                </Badge>
                            </IconButton>
                        </TutorialBubble>
                    )}
                    {onCancel && (
                        <IconButton edge="end" onClick={onCancel}>
                            <CloseIcon />
                        </IconButton>
                    )}
                </Toolbar>
                <DialogContent
                    ref={dialogRefCallback}
                    sx={{
                        minHeight: 0,
                        overflowY: 'scroll',
                        overscrollBehaviorY: 'contain',
                        scrollbarGutter: 'stable',
                        '&::-webkit-scrollbar': { width: '10px' },
                        '&::-webkit-scrollbar-track': { backgroundColor: 'background.paper' },
                        '&::-webkit-scrollbar-thumb': {
                            backgroundColor: 'text.secondary',
                            border: (theme) => `2px solid ${theme.palette.background.paper}`,
                            borderRadius: '8px',
                        },
                        '@supports (-moz-appearance: none)': {
                            scrollbarWidth: 'thin',
                            scrollbarColor: (theme) =>
                                `${theme.palette.text.secondary} ${theme.palette.background.paper}`,
                        },
                    }}
                >
                    <form className={classes.root}>
                        {translationMapped &&
                            settings.customAnkiFieldSettings[sentenceTranslationField]?.display !== false && (
                                <TextField
                                    variant="filled"
                                    fullWidth
                                    multiline
                                    label={t('ankiDialog.sentenceTranslation')}
                                    value={translation}
                                    onChange={(e) => {
                                        const value = e.target.value;
                                        translationSettled.current = true;
                                        setCustomFieldValues((current) => ({
                                            ...current,
                                            [sentenceTranslationField]: value,
                                        }));
                                    }}
                                />
                            )}
                        {!translationMapped && translation && (
                            <Alert severity="warning">{t('ankiDialog.sentenceTranslationUnmapped')}</Alert>
                        )}
                        {image && image.error === undefined && !settings.imageField && (
                            <Alert severity="warning">{t('ankiDialog.imageUnmapped')}</Alert>
                        )}
                        {ankiFieldModels.map((model) => {
                            const key = model.custom ? `custom_${model.key}` : `standard_${model.key}`;

                            return (
                                <React.Fragment key={key}>
                                    {!model.custom && model.key === 'sentence' && model.field.display && (
                                        <SentenceField
                                            text={text}
                                            label={t('ankiDialog.sentence')}
                                            width={width}
                                            onChangeText={(text) => {
                                                editedSubtitleFields.current.add('sentence');
                                                setText(text);
                                            }}
                                            selectedSubtitles={selectedSubtitles}
                                        />
                                    )}
                                    {!model.custom && model.key === 'definition' && model.field.display && (
                                        <DefinitionField text={definition} onTextChange={setDefinition} />
                                    )}
                                    {!model.custom && model.key === 'word' && model.field.display && (
                                        <WordField
                                            anki={anki}
                                            disabled={disabled}
                                            text={word}
                                            onText={setWord}
                                            wordField={settings.wordField}
                                            disableTutorial={!effectiveInTutorial}
                                            showTutorial={tutorialStep === TutorialStep.wordField}
                                            onConfirmTutorial={() => setTutorialStep(TutorialStep.configure)}
                                        />
                                    )}
                                    {(image || settings.imageField) &&
                                        !model.custom &&
                                        model.key === 'image' &&
                                        model.field.display && (
                                            <ImageField
                                                onViewImage={handleViewImage}
                                                image={image}
                                                onCopyImageToClipboard={handleCopyImageToClipboard}
                                                onDropImage={handleDropImage}
                                                copyEnabled={!isFirefox}
                                                disabled={disabled}
                                                dropping={imageDropStatus === 'loading'}
                                                dropFailed={imageDropStatus === 'failed'}
                                                replacementImageDataUrl={
                                                    replacementImage &&
                                                    `data:image/${replacementImage.extension};base64,${replacementImage.base64}`
                                                }
                                                streamingPreview={open ? streamingPreviewProps : undefined}
                                            />
                                        )}
                                    {audioClip && !model.custom && model.key === 'audio' && model.field.display && (
                                        <>
                                            <AudioField
                                                audioClip={audioClip}
                                                timestampIntervalSelectionNotApplied={
                                                    captureRange
                                                        ? needsRerecord
                                                        : sliderInterval?.[0] !== appliedAudioInterval?.[0] ||
                                                          sliderInterval?.[1] !== appliedAudioInterval?.[1]
                                                }
                                                onRerecord={
                                                    onRerecord
                                                        ? handleStreamRerecord
                                                        : audioClip.isSliceable()
                                                          ? handleLocalRerecord
                                                          : undefined
                                                }
                                                recording={recording}
                                                recordingFailed={recordingFailed}
                                                disabled={disabled || restoringTrim}
                                                canTrim={captureRange !== undefined}
                                                playbackUnavailable={outsideCapture || trimFailed}
                                                trimFailed={trimFailed}
                                                onPlayAudio={handlePlayAudio}
                                            />
                                            {timeline}
                                        </>
                                    )}
                                    {!model.custom && model.key === 'source' && model.field.display && (
                                        <TextField
                                            variant="filled"
                                            color="primary"
                                            fullWidth
                                            label={t('ankiDialog.source')}
                                            value={source}
                                            onChange={(e) => setSource(e.target.value)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'url' && model.field.display && card.url && (
                                        <TextField
                                            variant="filled"
                                            color="primary"
                                            fullWidth
                                            label={t('ankiDialog.url')}
                                            value={url}
                                            onChange={(e) => setUrl(e.target.value)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track1' && model.field.display && (
                                        <SentenceField
                                            text={track1}
                                            label={t('ankiDialog.track1')}
                                            width={width}
                                            onChangeText={(text) => {
                                                editedSubtitleFields.current.add(0);
                                                setTrack1(text);
                                            }}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 0)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track2' && model.field.display && (
                                        <SentenceField
                                            text={track2}
                                            label={t('ankiDialog.track2')}
                                            width={width}
                                            onChangeText={(text) => {
                                                editedSubtitleFields.current.add(1);
                                                setTrack2(text);
                                            }}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 1)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track3' && model.field.display && (
                                        <SentenceField
                                            text={track3}
                                            label={t('ankiDialog.track3')}
                                            width={width}
                                            onChangeText={(text) => {
                                                editedSubtitleFields.current.add(2);
                                                setTrack3(text);
                                            }}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 2)}
                                        />
                                    )}
                                    {model.custom && model.field.display && model.key !== sentenceTranslationField && (
                                        <CustomField
                                            name={model.key}
                                            text={customFieldValues[model.key] || ''}
                                            onTextChange={handleCustomFieldChange}
                                        />
                                    )}
                                </React.Fragment>
                            );
                        })}
                        <ListField
                            variant="filled"
                            label="Tags"
                            helperText={t('ankiDialog.tagList')}
                            fullWidth
                            color="primary"
                            items={tags}
                            onItemsChange={setTags}
                        />
                        {!showsAudio && timeline}
                    </form>
                    {showQuickSelectFtue && lastSelectedExportMode !== undefined && (
                        <Alert
                            severity="info"
                            action={
                                <Button onClick={onDismissShowQuickSelectFtue} size="small">
                                    {t('action.ok')}
                                </Button>
                            }
                        >
                            {t('ankiDialog.quickSelectFtue', { shortcut: quickSelectShortcut })}
                        </Alert>
                    )}
                </DialogContent>
                <DialogActions>
                    <Tooltip title={t('cardSelectUi.title')}>
                        <AnkiDialogButton
                            ref={updateSpecificButtonRef}
                            disabled={exportDisabled}
                            focusVisible={focusedAction === 'updateSpecific'}
                            onBlurVisible={handleActionBlur}
                            onClick={() => setCardSelectDialogOpen(true)}
                            component={(props) => (
                                <IconButton color="primary" size="small" {...props}>
                                    <SearchIcon />
                                </IconButton>
                            )}
                        />
                    </Tooltip>
                    <AnkiDialogButton
                        ref={openInAnkiButtonRef}
                        disabled={exportDisabled}
                        focusVisible={focusedAction === 'gui'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleOpenInAnki}
                    >
                        {t('ankiDialog.openInAnki')}
                    </AnkiDialogButton>
                    <AnkiDialogButton
                        ref={updateLastButtonRef}
                        disabled={exportDisabled}
                        focusVisible={focusedAction === 'updateLast'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleUpdateLastCard}
                    >
                        {t('ankiDialog.updateLastCard')}
                    </AnkiDialogButton>
                    <AnkiDialogButton
                        ref={exportButtonRef}
                        disabled={exportDisabled}
                        focusVisible={focusedAction === 'default'}
                        onBlurVisible={handleActionBlur}
                        onClick={handleExport}
                    >
                        {t('ankiDialog.export')}
                    </AnkiDialogButton>
                </DialogActions>
            </Dialog>
            <ImageDialog
                open={open && imageDialogOpen}
                image={image}
                interval={timestampBoundaryInterval}
                timestampInterval={imageTimestampInterval}
                onClose={handleCloseImageDialog}
                onTimestampChange={handleImageTimestampChange}
                onTimestampIntervalChange={handleImageTimestampIntervalChange}
            />
            <CardSelectView
                open={cardSelectDialogOpen}
                anki={anki}
                ankiSettings={settings}
                disabled={disabled}
                selectedNoteIds={selectedNoteIdsToUpdate ?? []}
                onSelect={setSelectedNoteIdsToUpdate}
                onUpdate={handleUpdateSelectedCards}
                onClose={() => setCardSelectDialogOpen(false)}
            />
        </>
    );
};

export default AnkiDialog;
