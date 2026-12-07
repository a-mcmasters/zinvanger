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
import React, { useCallback, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import makeStyles from '@mui/styles/makeStyles';
import type { SubtitleModel, CardModel, AnkiExportMode, PngMediaFragmentModel } from '@project/common';
import type { AudioTrimRange } from '@project/common/audio-clip';
import { useAnkiDialogAudio } from '@project/common/hooks/use-anki-dialog-audio';
import { MediaFragment } from '@project/common';
import { droppedImageBlob } from '@project/common/components/dropped-image';
import type { AnkiSettings, Profile } from '@project/common/settings';
import { sortedAnkiFieldModels } from '@project/common/settings';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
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
import DoneIcon from '@mui/icons-material/Done';
import ListField from '@project/common/components/ListField';
import type { Anki, ExportParams } from '@project/common/anki';
import { isFirefox } from '@project/common/browser-detection';
import SentenceField from '@project/common/components/SentenceField';
import DefinitionField from '@project/common/components/DefinitionField';
import WordField from '@project/common/components/WordField';
import CustomField from '@project/common/components/CustomField';
import AudioField from '@project/common/components/AudioField';
import ImageField from '@project/common/components/ImageField';
import ImageDialog from '@project/common/components/ImageDialog';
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
    timelineHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.spacing(1),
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

const formatTrimSeconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

interface ValueLabelComponentProps {
    children: React.ReactElement;
    open: boolean;
    value: number;
}

const ValueLabelComponent = ({ children, open, value }: ValueLabelComponentProps) => {
    return (
        <Tooltip open={open} enterTouchDelay={0} placement="top" title={value}>
            {children}
        </Tooltip>
    );
};

enum TutorialStep {
    dialog = 1,
    wordField = 2,
    configure = 3,
    export = 4,
}

export interface AnkiDialogState {
    replacementImage?: PngMediaFragmentModel;
    audioTrimRange?: AudioTrimRange;
    text: string;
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
    initialAudioTrimRange?: AudioTrimRange;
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
    initialAudioTrimRange,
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
}: AnkiDialogProps) => {
    const classes = useStyles();
    const [definition, setDefinition] = useState<string>('');
    const [text, setText] = useState<string>('');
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
    const [timestampInterval, setTimestampInterval] = useState<number[]>();
    const [selectedSubtitles, setSelectedSubtitles] = useState<SubtitleModel[]>([]);
    const [initialTimestampInterval, setInitialTimestampInterval] = useState<number[]>();
    const [initialTimestampBoundaryInterval, setInitialTimestampBoundaryInterval] = useState<number[]>();
    const [timestampBoundaryInterval, setTimestampBoundaryInterval] = useState<number[]>();
    const [timestampMarks, setTimestampMarks] = useState<Mark[]>();
    const [selectingSubtitles, setSelectingSubtitles] = useState(false);
    const [lastAppliedTimestampIntervalToText, setLastAppliedTimestampIntervalToText] = useState<number[]>();
    const [width, setWidth] = useState<number>(0);
    const [ankiIsAvailable, setAnkiIsAvailable] = useState<boolean>(true);
    const [imageDialogOpen, setImageDialogOpen] = useState<boolean>(false);
    const [cardSelectDialogOpen, setCardSelectDialogOpen] = useState<boolean>(initialCardSelectDialogOpen ?? false);
    const [selectedNoteIdsToUpdate, setSelectedNoteIdsToUpdate] = useState<number[]>();
    const [image, setImage] = useState<MediaFragment>();
    const [replacementImage, setReplacementImage] = useState<PngMediaFragmentModel>();
    const imageDrop = useRef<AbortController>(undefined);
    const [imageDropStatus, setImageDropStatus] = useState<'loading' | 'failed'>();
    const [imageTimestampInterval, setImageTimestampInterval] = useState<number[]>();
    const dialogRef = useRef<HTMLDivElement>(undefined);
    const dialogRefCallback = useCallback((element: HTMLDivElement) => {
        dialogRef.current = element;
        setWidth(element?.getBoundingClientRect().width ?? 0);
    }, []);
    const { t } = useTranslation();

    const {
        audioClip,
        audioTrim,
        audioTrimRange,
        restoringTrim,
        audioInterval: lastAppliedTimestampIntervalToAudio,
        applyAudioInterval,
        rerecord,
        recording,
        failed: recordingFailed,
        clampTimestampInterval,
    } = useAnkiDialogAudio(card, open, settings, mp3Encoder, initialAudioTrimRange);
    const exportDisabled = disabled || recording || restoringTrim || imageDropStatus === 'loading';

    useEffect(() => {
        if (!open) setSelectingSubtitles(false);
    }, [open]);

    if (stateRef) {
        stateRef.current = {
            replacementImage,
            audioTrimRange,
            text,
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

    const textForTimestampInterval = useCallback(
        (timestampInterval: number[], track?: number) => {
            return joinSubtitles(
                card.surroundingSubtitles
                    .filter((s) => subtitleIntersectsTimeInterval(s, timestampInterval))
                    .filter((s) => track === undefined || s.track === track)
            );
        },
        [card.surroundingSubtitles]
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
        const timestampInterval = initialSelectedTimestampInterval || [card.subtitle.start, card.subtitle.end];
        const timestampBoundaryInterval =
            boundaryIntervalFromCard(card.subtitle, card.surroundingSubtitles) ||
            (card.file && !card.audio
                ? [
                      Math.max(0, card.subtitle.start - boundaryIntervalSubtitleTimeRadius),
                      card.subtitle.end + boundaryIntervalSubtitleTimeRadius,
                  ]
                : undefined);
        const timestampMarks = sliderMarksFromCard(card.surroundingSubtitles, timestampBoundaryInterval);
        const selectedSubtitles =
            timestampInterval === undefined
                ? []
                : card.surroundingSubtitles.filter((s) => subtitleIntersectsTimeInterval(s, timestampInterval));
        setText(openingSentence);
        const trackText = (track: number) => joinSubtitles(selectedSubtitles.filter((s) => s.track === track));
        setTrack1(trackText(0));
        setTrack2(trackText(1));
        setTrack3(trackText(2));
        setTimestampInterval(timestampInterval);
        setSelectedSubtitles(selectedSubtitles);
        setInitialTimestampInterval(forceInitialTimestampInterval || timestampInterval);
        setLastAppliedTimestampIntervalToText(initialLastAppliedTimestampIntervalToText || timestampInterval);
        applyAudioInterval(initialLastAppliedTimestampIntervalToAudio || timestampInterval);
        setTimestampBoundaryInterval(forceTimestampBoundaryInterval || timestampBoundaryInterval);
        setInitialTimestampBoundaryInterval(timestampBoundaryInterval);
        setTimestampMarks(timestampMarks);
    }, [
        card.subtitle,
        card.surroundingSubtitles,
        card.file,
        card.audio,
        applyAudioInterval,
        openingSentence,
        forceInitialTimestampInterval,
        initialSelectedTimestampInterval,
        forceTimestampBoundaryInterval,
        initialLastAppliedTimestampIntervalToText,
        initialLastAppliedTimestampIntervalToAudio,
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

    useEffect(() => {
        if (!open) {
            return;
        }

        setImageDropStatus(undefined);
        setReplacementImage(undefined);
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
        async (e: React.MouseEvent<HTMLDivElement>) => {
            if (image?.error !== undefined) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            setImageDialogOpen(true);
        },
        [image]
    );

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

    const applyTimestampIntervalToTrack = useCallback(
        (
            newTimestampInterval: number[],
            currentText: string,
            changeText: (newText: string) => void,
            track?: number,
            force?: boolean
        ) => {
            const expectedUnchangedText =
                lastAppliedTimestampIntervalToText === undefined
                    ? undefined
                    : textForTimestampInterval(lastAppliedTimestampIntervalToText, track);

            if (force || expectedUnchangedText === undefined || currentText.trim() === expectedUnchangedText.trim()) {
                const newText = textForTimestampInterval(newTimestampInterval, track);
                changeText(newText);
            }
        },
        [textForTimestampInterval, lastAppliedTimestampIntervalToText]
    );

    const applyTimestampIntervalToAllTracks = useCallback(
        (newTimestampInterval: number[], force?: boolean) => {
            applyTimestampIntervalToTrack(newTimestampInterval, text, setText, undefined, force);
            applyTimestampIntervalToTrack(newTimestampInterval, track1, setTrack1, 0, force);
            applyTimestampIntervalToTrack(newTimestampInterval, track2, setTrack2, 1, force);
            applyTimestampIntervalToTrack(newTimestampInterval, track3, setTrack3, 2, force);
        },
        [applyTimestampIntervalToTrack, text, track1, track2, track3]
    );

    const handleApplyTimestampIntervalToText = useCallback(() => {
        if (timestampInterval === undefined) {
            return;
        }

        applyTimestampIntervalToAllTracks(timestampInterval, true);
        setLastAppliedTimestampIntervalToText(timestampInterval);
    }, [applyTimestampIntervalToAllTracks, timestampInterval]);

    const handleTimestampIntervalChange = useCallback(
        (newValue: number[]) => {
            const newTimestampInterval = clampTimestampInterval(newValue);
            setTimestampInterval(newTimestampInterval);
            const selectedSubtitles = card.surroundingSubtitles.filter((s) =>
                subtitleIntersectsTimeInterval(s, newTimestampInterval)
            );
            setSelectedSubtitles(selectedSubtitles);
            applyTimestampIntervalToAllTracks(newTimestampInterval);
            setLastAppliedTimestampIntervalToText(newTimestampInterval);

            if (onRerecord === undefined && audioClip?.isSliceable() === true) {
                applyAudioInterval(newTimestampInterval);
            }
        },
        [
            card.surroundingSubtitles,
            audioClip,
            onRerecord,
            applyTimestampIntervalToAllTracks,
            applyAudioInterval,
            clampTimestampInterval,
        ]
    );

    const handleResetTimestampInterval = useCallback(() => {
        if (!initialTimestampBoundaryInterval) {
            return;
        }

        const resetInterval = initialTimestampInterval && clampTimestampInterval(initialTimestampInterval);
        const selectedSubtitles =
            resetInterval === undefined
                ? []
                : card.surroundingSubtitles.filter((s) => subtitleIntersectsTimeInterval(s, resetInterval));
        setSelectedSubtitles(selectedSubtitles);
        setTimestampInterval(resetInterval);
        setTimestampBoundaryInterval(initialTimestampBoundaryInterval);
        setTimestampMarks(sliderMarksFromCard(card.surroundingSubtitles, initialTimestampBoundaryInterval));

        if (resetInterval !== undefined) {
            applyTimestampIntervalToAllTracks(resetInterval, true);
            setLastAppliedTimestampIntervalToText(resetInterval);
            if (onRerecord === undefined && audioClip?.isSliceable()) {
                applyAudioInterval(resetInterval);
            }
        }
    }, [
        initialTimestampInterval,
        initialTimestampBoundaryInterval,
        card.surroundingSubtitles,
        applyTimestampIntervalToAllTracks,
        clampTimestampInterval,
        onRerecord,
        audioClip,
        applyAudioInterval,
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

    const disableApplyTextSelection = card.surroundingSubtitles.filter((s) => s.text.trim() !== '').length === 0;
    const ankiFieldModels = sortedAnkiFieldModels(settings);
    const showsAudio =
        audioClip !== undefined &&
        ankiFieldModels.some((model) => !model.custom && model.key === 'audio' && model.field.display);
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
    const trimAvailable = showsAudio && audioTrim !== undefined;
    const timelineTrim = trimAvailable && (!selectingSubtitles || !subtitleTimeline) ? audioTrim : undefined;
    const timelineRange = timelineTrim
        ? { value: [timelineTrim.startMs, timelineTrim.endMs], min: 0, max: timelineTrim.durationMs, marks: [] }
        : subtitleTimeline;

    const keepSubtitleTimeline = () => {
        if (!timelineTrim) setSelectingSubtitles(true);
    };

    const handleTimelineChange = (_: Event, value: number | number[], thumb: number) => {
        if (!Array.isArray(value)) return;
        if (timelineTrim) {
            timelineTrim.onChange(thumb === 0 ? 'start' : 'end', value[thumb]);
        } else {
            keepSubtitleTimeline();
            handleTimestampIntervalChange(value);
        }
    };

    const handleSentenceTextChange = useCallback((text: string) => {
        setText(text);
        setLastAppliedTimestampIntervalToText(undefined);
    }, []);

    const handleTrack1TextChange = useCallback((text: string) => {
        setTrack1(text);
        setLastAppliedTimestampIntervalToText(undefined);
    }, []);

    const handleTrack2TextChange = useCallback((text: string) => {
        setTrack2(text);
        setLastAppliedTimestampIntervalToText(undefined);
    }, []);

    const handleTrack3TextChange = useCallback((text: string) => {
        setTrack3(text);
        setLastAppliedTimestampIntervalToText(undefined);
    }, []);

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
            if (mode === 'updateSpecific') {
                for (const noteId of noteIds ?? []) {
                    await onProceed(buildExportParams(mode, noteId));
                }
            } else {
                void onProceed(buildExportParams(mode));
            }
        },
        [buildExportParams, onProceed, exportDisabled]
    );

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

    const resetTimelineLabel = t(timelineTrim ? 'ankiDialog.resetAudioTrim' : 'ankiDialog.resetSlider');
    const timeline = timelineRange && (
        <div role="group" aria-label={t('ankiDialog.timeline')}>
            {trimAvailable && (
                <div className={classes.timelineHeader}>
                    {subtitleTimeline ? (
                        <ToggleButtonGroup
                            size="small"
                            exclusive
                            value={timelineTrim ? 'audio' : 'subtitles'}
                            onChange={(_, mode: 'audio' | 'subtitles' | null) => {
                                if (mode !== null) setSelectingSubtitles(mode === 'subtitles');
                            }}
                        >
                            <ToggleButton value="audio">{t('ankiDialog.trimAudio')}</ToggleButton>
                            <ToggleButton value="subtitles">{t('ankiDialog.subtitleRange')}</ToggleButton>
                        </ToggleButtonGroup>
                    ) : (
                        <Typography variant="caption">{t('ankiDialog.trimAudio')}</Typography>
                    )}
                    {timelineTrim && (
                        <Typography variant="caption" color="textSecondary">
                            {`${formatTrimSeconds(timelineTrim.startMs)} – ${formatTrimSeconds(timelineTrim.endMs)} (${formatTrimSeconds(timelineTrim.endMs - timelineTrim.startMs)})`}
                        </Typography>
                    )}
                </div>
            )}
            <Grid container direction="row">
                <Grid item style={{ flexGrow: 1 }}>
                    <Slider
                        slots={{ valueLabel: ValueLabelComponent }}
                        {...timelineRange}
                        valueLabelFormat={timelineTrim ? formatTrimSeconds : sliderValueLabelFormat}
                        getAriaLabel={
                            timelineTrim
                                ? (index) => t(index === 0 ? 'ankiDialog.trimAudioStart' : 'ankiDialog.trimAudioEnd')
                                : undefined
                        }
                        getAriaValueText={timelineTrim ? formatTrimSeconds : undefined}
                        onPointerDownCapture={keepSubtitleTimeline}
                        onFocus={keepSubtitleTimeline}
                        onChange={handleTimelineChange}
                        step={1}
                        shiftStep={timelineTrim ? 100 : undefined}
                        disableSwap={timelineTrim !== undefined}
                        disabled={timelineTrim !== undefined && (disabled || recording)}
                        valueLabelDisplay="auto"
                        className={classes.rangeSelectSlider}
                        color="primary"
                    />
                </Grid>
                <Grid item>
                    <Tooltip title={resetTimelineLabel}>
                        <span>
                            <IconButton
                                aria-label={resetTimelineLabel}
                                edge="end"
                                style={{ marginTop: -4 }}
                                disabled={
                                    timelineTrim !== undefined && (disabled || recording || !timelineTrim.isTrimmed)
                                }
                                onClick={timelineTrim ? timelineTrim.onReset : handleResetTimestampInterval}
                            >
                                <RestoreIcon fontSize="small" />
                            </IconButton>
                        </span>
                    </Tooltip>
                </Grid>
                {!timelineTrim && (
                    <>
                        <Grid item>
                            <Tooltip title={t('ankiDialog.zoomIn')}>
                                <span>
                                    <IconButton
                                        edge="end"
                                        style={{ marginTop: -4 }}
                                        onClick={handleZoomInTimestampInterval}
                                    >
                                        <ZoomInIcon fontSize="small" />
                                    </IconButton>
                                </span>
                            </Tooltip>
                        </Grid>
                        <Grid item>
                            <Tooltip title={t('ankiDialog.zoomOut')}>
                                <span>
                                    <IconButton
                                        edge="end"
                                        style={{ marginTop: -4 }}
                                        onClick={handleZoomOutTimestampInterval}
                                    >
                                        <ZoomOutIcon fontSize="small" />
                                    </IconButton>
                                </span>
                            </Tooltip>
                        </Grid>
                        <Grid item>
                            <Tooltip title={t('ankiDialog.applySelection')}>
                                <span>
                                    <IconButton
                                        edge="end"
                                        style={{ marginTop: -4 }}
                                        disabled={
                                            !timestampInterval ||
                                            (lastAppliedTimestampIntervalToText !== undefined &&
                                                timestampInterval[0] === lastAppliedTimestampIntervalToText[0] &&
                                                timestampInterval[1] === lastAppliedTimestampIntervalToText[1]) ||
                                            disableApplyTextSelection
                                        }
                                        onClick={handleApplyTimestampIntervalToText}
                                    >
                                        <DoneIcon fontSize="small" />
                                    </IconButton>
                                </span>
                            </Tooltip>
                        </Grid>
                    </>
                )}
            </Grid>
        </div>
    );

    return (
        <>
            <Dialog open={open} disableRestoreFocus disableEnforceFocus fullWidth maxWidth="sm" onClose={onCancel}>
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
                <DialogContent ref={dialogRefCallback}>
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
                                            onChangeText={handleSentenceTextChange}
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
                                            />
                                        )}
                                    {audioClip && !model.custom && model.key === 'audio' && model.field.display && (
                                        <>
                                            <AudioField
                                                audioClip={audioClip}
                                                timestampIntervalSelectionNotApplied={
                                                    sliderInterval?.[0] !== appliedAudioInterval?.[0] ||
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
                                                canTrim={trimAvailable}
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
                                            onChangeText={handleTrack1TextChange}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 0)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track2' && model.field.display && (
                                        <SentenceField
                                            text={track2}
                                            label={t('ankiDialog.track2')}
                                            width={width}
                                            onChangeText={handleTrack2TextChange}
                                            selectedSubtitles={selectedSubtitles.filter((s) => s.track === 1)}
                                        />
                                    )}
                                    {!model.custom && model.key === 'track3' && model.field.display && (
                                        <SentenceField
                                            text={track3}
                                            label={t('ankiDialog.track3')}
                                            width={width}
                                            onChangeText={handleTrack3TextChange}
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
