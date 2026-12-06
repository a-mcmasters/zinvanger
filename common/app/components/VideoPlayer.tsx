import { displaySubtitleSnapshot, SubtitleStream, subtitleKey } from '@project/common/subtitle-reader/subtitle-stream';
import { mainSubtitleOffsetIdentity, subtitleOffsetKey } from '@project/common/playback/subtitle-offset-storage';
import { AudioClip } from '@project/common/audio-clip';
import { canMineWithAudio } from '@project/common/audio-transcode/mining-audio';
import { usesConvertedAudio } from '@project/common/audio-transcode';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';

import { isMobile } from 'react-device-detect';
import { makeStyles } from '@mui/styles';
import { useWindowSize } from '@project/common/app/hooks/use-window-size';
import { PostMineAction, PlayMode, PostMinePlayback } from '@project/common';
import type {
    FileModel,
    SubtitleModel,
    AudioTrackModel,
    OffscreenDomCache,
    CardTextFieldValues,
    ControlType,
    IndexedSubtitleModel,
    PlaybackState,
} from '@project/common';

import {
    effectiveSettings,
    changeForTextSubtitleSetting,
    subtitlesWidthCssValue,
    textSubtitleSettingsForTrack,
    PauseOnHoverMode,
    allTextSubtitleSettings,
    TokenState,
    ApplyStrategy,
    SubtitleVisibility,
} from '@project/common/settings';
import type {
    MiscSettings,
    SubtitleSettings,
    AnkiSettings,
    AsbplayerSettings,
    SubtitleAlignment,
    DictionaryTrack,
    SettingsProvider,
} from '@project/common/settings';

import {
    adjacentSubtitle,
    arrayEquals,
    compareSubtitlesForDisplay,
    seekWithNudge,
    surroundingSubtitles,
    mockSurroundingSubtitles,
    surroundingSubtitlesAroundInterval,
    ensureStoragePersisted,
    subtitleTimestampWithDelay,
    errorMessageFromVideo,
    formatAsSignedMs,
    mapSubtitlesForDisplay,
    timeDurationDisplay,
} from '@project/common/util';
import {
    formatPlaybackModeNotifications,
    playbackModeNotificationJoin,
} from '@project/common/playback/controllers/playback-mode-controller';
import PlaybackEngine, {
    formatRecipeNotification,
    formatRecipeSettingLockedNotification,
} from '@project/common/playback/playback-engine';
import type {
    PlaybackModeNotificationFormatOptions,
    PlayModeTransition,
} from '@project/common/playback/controllers/playback-mode-controller';

import { asbTrace } from '@project/common/util/log';
import {
    HoveredToken,
    mergeSubtitleAnnotations,
    renderRichTextOntoSubtitles,
    getAnnotationsHtml,
    ASB_SUBTITLE_INDEX_ATTRIBUTE,
    ASB_PLAYBACK_PAUSED_CLASS,
    ASB_TOKEN_CONTAINER_CLASS,
} from '@project/common/annotations';
import type { TokenJumpMatch } from '@project/common/annotations/token-navigation';
import Clock from '@project/common/playback/media/clock';

import VideoFrameTimingDriver from '@project/common/playback/media/video-frame-timing-driver';
import Controls from '@project/common/app/components/Controls';
import type { Point } from '@project/common/app/components/Controls';

import PlayerChannel from '@project/common/app/services/player-channel';
import type ChromeExtension from '@project/common/app/services/chrome-extension';
import Alert, { AlertStack } from '@project/common/app/components/Alert';
import MuiAlert from '@mui/material/Alert';
import type { AlertNotification } from '@project/common/app/components/Alert';
import { useStreamingAudio } from '@project/common/app/hooks/use-streaming-audio';
import { useVideoLoadNotifications } from '@project/common/app/hooks/use-video-load-notifications';
import type { AudioSeekableRange } from '@project/common/audio-transcode/streaming-audio';
import type { TranscodedAudioPayload } from '@project/common/src/message';
import Button from '@mui/material/Button';
import { useSubtitleDomCache } from '@project/common/app/hooks/use-subtitle-dom-cache';
import { useAppKeyBinder } from '@project/common/app/hooks/use-app-key-binder';
import { useRecipeKeyBindings } from '@project/common/hooks/use-recipe-key-bindings';
import { useSwipe } from '@project/common/app/hooks/use-swipe';
import type { Direction } from '@project/common/app/hooks/use-swipe';

import '@project/common/app/components/subtitles.css';
import i18n from 'i18next';
import type { TFunction } from 'i18next';

import { useTranslation } from 'react-i18next';
import { usePlaybackPreferences } from '@project/common/app/hooks/use-playback-preferences';
import type { MiningContext } from '@project/common/app/services/mining-context';
import { useResumePlaybackSnackbar } from '@project/common/app/hooks/use-resume-playback-snackbar';
import { useStableDictionaryTracks, useSubtitleStyles } from '@project/common/app/hooks/use-subtitle-styles';
import { useTokenSelection } from '@project/common/app/hooks/use-token-selection';
import { useFullscreen } from '@project/common/app/hooks/use-fullscreen';
import MobileVideoOverlay from '@project/common/components/MobileVideoOverlay';
import BlurOverlay from '@project/common/app/components/BlurOverlay';
import { CachedLocalStorage } from '@project/common/app/services/cached-local-storage';
import useLastScrollableControlType from '@project/common/hooks/use-last-scrollable-control-type';
import LivingSubtitleController, {
    lookUpWithYomitan,
    wordCardFieldValues,
    wordLookupSourceOf,
    livingSubtitleActionable,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type {
    LivingSubtitleState,
    WordLookupRequest,
} from '@project/common/living-subtitle/living-subtitle-controller';
import { saveKnownWord } from '@project/common/living-subtitle/known-word';
import type { DictionaryProvider } from '@project/common/dictionary-db/dictionary-provider';
import { subtitleWordAt, subtitleWordRanges } from '@project/common/living-subtitle/dom-words';
import LivingSubtitleCard from '@project/common/components/LivingSubtitleCard';
import type { LivingSubtitleAction } from '@project/common/components/LivingSubtitleCard';
import { Yomitan } from '@project/common/yomitan';
import type { Theme } from '@mui/material/styles';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';

const overlayContainerHeight = 48;
interface ExperimentalHTMLVideoElement extends HTMLVideoElement {
    readonly audioTracks: any;
}

const useStyles = makeStyles<Theme>((theme) => ({
    root: {
        position: 'relative',
        backgroundColor: 'black',
        height: '100dvh',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
    },
    video: {
        margin: 'auto',
    },
    cursorHidden: {
        cursor: 'none',
    },
    mobileOverlay: {
        position: 'absolute',
        zIndex: 10,
        bottom: theme.spacing(1.5),
    },
}));

function notifyReady(
    element: ExperimentalHTMLVideoElement,
    playerChannel: PlayerChannel,
    setAudioTracks: React.Dispatch<React.SetStateAction<AudioTrackModel[] | undefined>>,
    setSelectedAudioTrack: React.Dispatch<React.SetStateAction<string | undefined>>
) {
    if (window.outerWidth && element.videoWidth > 0 && element.videoHeight > 0) {
        const availWidth = window.screen.availWidth - (window.outerWidth - window.innerWidth);
        const availHeight = window.screen.availHeight - (window.outerHeight - window.innerHeight);
        const resizeRatio = Math.min(1, Math.min(availWidth / element.videoWidth, availHeight / element.videoHeight));

        window.resizeTo(
            resizeRatio * element.videoWidth + (window.outerWidth - window.innerWidth),
            resizeRatio * element.videoHeight + (window.outerHeight - window.innerHeight)
        );
    }

    let tracks: AudioTrackModel[] | undefined;
    let selectedTrack: string | undefined;

    if (element.audioTracks) {
        tracks = [];

        for (const t of element.audioTracks) {
            tracks.push({
                id: t.id,
                label: t.label,
                language: t.language,
            });

            if (t.enabled) {
                selectedTrack = t.id;
            }
        }
    } else {
        tracks = undefined;
        selectedTrack = undefined;
    }

    setAudioTracks(tracks);
    setSelectedAudioTrack(selectedTrack);
    asbTrace('playback/video-player', 'Video media is ready', {
        durationMs: element.duration * 1000,
        currentTimeMs: element.currentTime * 1000,
        paused: element.paused,
        playbackRate: element.playbackRate,
        readyState: element.readyState,
        videoWidth: element.videoWidth,
        videoHeight: element.videoHeight,
        audioTrackCount: tracks?.length ?? 0,
        hasSelectedAudioTrack: selectedTrack !== undefined,
    });
    playerChannel.ready(element.duration, element.paused, element.playbackRate, tracks, selectedTrack);
}

const showingSubtitleHtml = (
    subtitle: IndexedSubtitleModel,
    videoRef: MutableRefObject<ExperimentalHTMLVideoElement | undefined>,
    subtitleStyles: string,
    subtitleClasses: string,
    imageBasedSubtitleScaleFactor: number,
    dictionaryTracks: DictionaryTrack[],
    ankiConnectUrl: string,
    adaptiveWordVisibilityEnabled: boolean
) => {
    if (subtitle.textImage) {
        const imageScale =
            (imageBasedSubtitleScaleFactor * (videoRef.current?.width ?? window.screen.availWidth)) /
            subtitle.textImage.screen.width;
        const width = imageScale * subtitle.textImage.image.width;
        return `
<div style="max-width:${width}px;margin:auto;">
<img
    style="width:100%;"
    alt="subtitle"
    src="${subtitle.textImage.dataUrl}"
    class="${subtitleClasses}"
/>
</div>
`;
    }
    const allSubtitleClasses = subtitleClasses ? `${subtitleClasses} asbplayer-subtitles` : 'asbplayer-subtitles';
    const rendered = renderRichTextOntoSubtitles([subtitle], 'video', dictionaryTracks, {
        adaptiveWordVisibilityEnabled,
        ankiConnectUrl,
    })?.get(subtitle.index);
    return `<span class="${allSubtitleClasses}" style="${subtitleStyles}" data-track="${subtitle.track}" ${ASB_SUBTITLE_INDEX_ATTRIBUTE}="${subtitle.index}">${getAnnotationsHtml(
        subtitle.text,
        rendered?.richText,
        rendered?.richTextOnHover
    )}</span>`;
};

interface CachedShowingSubtitleProps {
    subtitle: IndexedSubtitleModel;
    visible: boolean;
    domCache: OffscreenDomCache;
    renderHtml: (subtitle: IndexedSubtitleModel) => string;
    className?: string;
    onMouseOver: React.MouseEventHandler<HTMLDivElement>;
    onMouseOut: React.MouseEventHandler<HTMLDivElement>;
    onClick: React.MouseEventHandler<HTMLDivElement>;
}

const CachedShowingSubtitle = React.memo(function CachedShowingSubtitle({
    subtitle,
    visible,
    domCache,
    renderHtml,
    className,
    onMouseOver,
    onMouseOut,
    onClick,
}: CachedShowingSubtitleProps) {
    const currentSubtitle = useRef(subtitle);
    currentSubtitle.current = subtitle;
    const key = subtitleKey(subtitle);
    const attach = useCallback(
        (element: HTMLDivElement | null) => {
            if (!element) return;
            while (element.firstChild) domCache.return(element.lastChild! as HTMLElement);
            element.appendChild(domCache.get(key, () => renderHtml(currentSubtitle.current)));
        },
        [domCache, key, renderHtml]
    );
    return (
        <div
            className={className ? className : ''}
            aria-hidden={!visible}
            style={visible ? { pointerEvents: 'auto' } : { visibility: 'hidden', pointerEvents: 'none' }}
            onMouseOver={onMouseOver}
            onMouseOut={onMouseOut}
            onClick={onClick}
            ref={attach}
        />
    );
});

const useSubtitleContainerStyles = makeStyles(() => ({
    subtitleContainer: {
        position: 'absolute',
        zIndex: 6,
        maxWidth: '100%',
        paddingLeft: 20,
        paddingRight: 20,
        textAlign: 'center',
        whiteSpace: 'normal',
        lineHeight: 'inherit',
    },
}));

interface SubtitleContainerProps {
    subtitleSettings: SubtitleSettings;
    alignment: SubtitleAlignment;
    subtitleZIndex: boolean;
    baseOffset: number;
    children: React.ReactNode;
}

const SubtitleContainer = React.forwardRef<HTMLDivElement, SubtitleContainerProps>(function SubtitleContainer(
    { subtitleSettings, alignment, baseOffset, children, subtitleZIndex }: SubtitleContainerProps,
    ref
) {
    const classes = useSubtitleContainerStyles();
    const width = subtitlesWidthCssValue(subtitleSettings);
    return (
        <div
            ref={ref}
            className={classes.subtitleContainer}
            style={{
                ...(alignment === 'bottom'
                    ? { bottom: subtitleSettings.subtitlePositionOffset + baseOffset }
                    : { top: subtitleSettings.topSubtitlePositionOffset + baseOffset }),
                ...(width === undefined ? {} : { width }),
                zIndex: subtitleZIndex ? 12 : 0,
                pointerEvents: 'none',
            }}
        >
            {children}
        </div>
    );
});

export interface SeekRequest {
    timestamp: number;
}

interface Props {
    settings: AsbplayerSettings;
    settingsProvider: SettingsProvider;
    dictionaryProvider: DictionaryProvider;
    termDictionaries?: TermDictionaryClient;
    extension: ChromeExtension;
    supportsDictionaryPlayback: boolean;
    videoFile: string;
    channel: string;
    popOut: boolean;
    miningContext: MiningContext;
    ankiDialogOpen: boolean;
    seekRequest?: SeekRequest;
    onAnkiDialogRequest: (
        videoFileUrl: string,
        videoFileName: string,
        transcodedAudio: FileModel['transcodedAudio'],
        selectedAudioTrack: string | undefined,
        playbackRate: number,
        subtitle: SubtitleModel,
        surroundingSubtitles: SubtitleModel[],
        cardTextFieldValues: CardTextFieldValues,
        timestamp: number
    ) => void;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    profile?: string;
    onAnkiDialogRewind: () => void;
    onError: (error: string) => void;
}

interface MinedRecord {
    videoFileUrl: string;
    videoFileName: string;
    selectedAudioTrack: string | undefined;
    playbackRate: number;
    subtitle: SubtitleModel;
    surroundingSubtitles: SubtitleModel[];
    timestamp: number;
    /** The converted audio this card was mined with, kept when re-mining it after a track switch. */
    convertedAudio: TranscodedAudioPayload;
}

const allSubtitleAlignments = (subtitleSettings: SubtitleSettings) => {
    return allTextSubtitleSettings(subtitleSettings).map((s) => s.subtitleAlignment);
};

const hasCardTextFieldValues = (values?: CardTextFieldValues) =>
    values !== undefined &&
    (values.word !== undefined ||
        values.definition !== undefined ||
        values.text !== undefined ||
        (values.customFieldValues !== undefined && Object.keys(values.customFieldValues).length > 0));

const lastControlTypeKey = 'lastScrollableControlType';
const storage = new CachedLocalStorage();

const fetchLastControlType = async (): Promise<ControlType | undefined> => {
    const val = storage.get(lastControlTypeKey);

    if (val == null) {
        return undefined;
    }

    return parseInt(val);
};

const saveLastControlType = async (controlType: ControlType): Promise<void> => {
    storage.set(lastControlTypeKey, String(controlType));
};

export default function VideoPlayer({
    settings,
    settingsProvider,
    dictionaryProvider,
    termDictionaries,
    extension,
    supportsDictionaryPlayback,
    videoFile,
    channel,
    popOut,
    miningContext,
    ankiDialogOpen,
    seekRequest,
    onAnkiDialogRequest,
    onError,
    onAnkiDialogRewind,
    onSettingsChanged,
    profile,
}: Props) {
    const classes = useStyles();
    const { t } = useTranslation();
    const poppingInRef = useRef<boolean>(undefined);
    const onSettingsChangedRef = useRef(onSettingsChanged);
    onSettingsChangedRef.current = onSettingsChanged;
    const videoRef = useRef<ExperimentalHTMLVideoElement>(undefined);
    const [video, setVideo] = useState<ExperimentalHTMLVideoElement>();
    const playbackEngineRef = useRef<PlaybackEngine<IndexedSubtitleModel>>(undefined);
    const profileRef = useRef(profile);
    const hiddenVideoRef = useRef<HTMLVideoElement | null>(null); // seek preview thumbnail
    const [hiddenVideoReady, setHiddenVideoReady] = useState(false);
    const [convertedAudio, setConvertedAudio] = useState<TranscodedAudioPayload>({
        required: false,
        state: 'idle',
    });
    const convertedAudioInUse = usesConvertedAudio(convertedAudio.state);
    const convertedAudioRef = useRef(convertedAudio);
    // A converted track this video player asked for that the owner hasn't switched to yet.
    const requestedConvertedTrackRef = useRef<string>(undefined);
    convertedAudioRef.current = convertedAudio;
    const videoLoadNotifications = useVideoLoadNotifications({
        video,
        source: videoFile,
        conversionState: convertedAudio.state,
    });
    const [audioSeekableRange, setAudioSeekableRange] = useState<AudioSeekableRange>();
    const [externalAudio, setExternalAudio] = useState<HTMLAudioElement | null>(null);
    const externalAudioRefCallback = useCallback((element: HTMLAudioElement | null) => {
        setExternalAudio(element);
    }, []);
    const [windowWidth, windowHeight] = useWindowSize(true);
    if (videoRef.current) {
        videoRef.current.width = windowWidth;
        videoRef.current.height = windowHeight;
    }
    const playerChannel = useMemo(() => {
        asbTrace('playback/video-player', 'Creating player channel');
        return new PlayerChannel(channel);
    }, [channel]);
    const { url: audioFile, attempt: audioFileAttempt } = useStreamingAudio({
        conversion: convertedAudio,
        video,
        onBuffered: (range) => {
            setAudioSeekableRange(range);
            playerChannel.audioBuffered(range);
        },
        onError: (_, attempt) => playerChannel.audioConversionFailed(attempt),
    });
    const externalAudioStateRef = useRef({
        element: externalAudio,
        source: audioFile,
        active: convertedAudioInUse,
        // Playing the native track instead would be a different language than the one selected.
        muteOriginal: convertedAudio.required && convertedAudio.state === 'failed',
        streaming: convertedAudio.state === 'transcoding',
        onError: () => playerChannel.audioConversionFailed(audioFileAttempt),
    });
    externalAudioStateRef.current = {
        element: externalAudio,
        source: audioFile,
        active: convertedAudioInUse,
        // Playing the native track instead would be a different language than the one selected.
        muteOriginal: convertedAudio.required && convertedAudio.state === 'failed',
        streaming: convertedAudio.state === 'transcoding',
        // Attributed to the conversion that produced the source being played, not the latest one.
        onError: () => playerChannel.audioConversionFailed(audioFileAttempt),
    };
    useEffect(() => {
        if (!video) return;
        asbTrace('playback/video-player', 'Playback environment', {
            userAgent: navigator.userAgent,
            standalone: (navigator as Navigator & { standalone?: boolean }).standalone,
            inFrame: window !== window.top,
        });
    }, [video]);
    const [playerChannelSubscribed, setPlayerChannelSubscribed] = useState<boolean>(false);
    const { fullscreen, requestFullscreen } = useFullscreen();
    const playing = () => !videoRef.current?.paused || false;
    const [lengthMs, setLengthMs] = useState<number>(0);
    const lengthMsRef = useRef(lengthMs);
    lengthMsRef.current = lengthMs;
    const [videoFileName, setVideoFileName] = useState<string>();
    const videoFileNameRef = useRef(videoFileName);
    const videoOffsetIdentityRef = useRef<string>(undefined);
    videoFileNameRef.current = videoFileName;
    const [videoWidth, setVideoWidth] = useState<number>(); // width and height are original width and height from metadata
    const [videoHeight, setVideoHeight] = useState<number>();
    const [offset, setOffset] = useState<number>(0);
    const offsetRef = useRef(offset);
    offsetRef.current = offset;
    const [audioTracks, setAudioTracks] = useState<AudioTrackModel[]>();
    const [selectedAudioTrack, setSelectedAudioTrack] = useState<string>();
    const [wasPlayingOnAnkiDialogRequest, setWasPlayingOnAnkiDialogRequest] = useState<boolean>(false);
    const [subtitles, setSubtitles] = useState<IndexedSubtitleModel[]>([]);
    const subtitleStream = useRef(new SubtitleStream());
    const subtitlesRef = useRef(subtitles);
    const annotationSubtitlesRef = useRef<IndexedSubtitleModel[] | undefined>(undefined);
    subtitlesRef.current = subtitles;
    const [showSubtitles, setShowSubtitles] = useState<IndexedSubtitleModel[]>([]);
    const [invisibleSubtitles, setInvisibleSubtitles] = useState<IndexedSubtitleModel[]>([]);
    const [miscSettings, setMiscSettings] = useState<MiscSettings>(settings);
    const playbackSettings = useMemo(
        () => effectiveSettings({ ...settings, ...miscSettings }),
        [settings, miscSettings]
    );
    const miscSettingsRef = useRef(miscSettings);
    miscSettingsRef.current = miscSettings;
    const [subtitleSettings, setSubtitleSettings] = useState<SubtitleSettings>(settings);
    const [ankiSettings, setAnkiSettings] = useState<AnkiSettings>(settings);
    const playbackPreferences = usePlaybackPreferences();
    const [displaySubtitles, setDisplaySubtitles] = useState(playbackPreferences.displaySubtitles);
    const [disabledSubtitleTracks, setDisabledSubtitleTracks] = useState<{ [index: number]: boolean }>({});
    const disabledSubtitleTracksRef = useRef(disabledSubtitleTracks);
    disabledSubtitleTracksRef.current = disabledSubtitleTracks;
    useEffect(() => {
        asbTrace('playback/video-player', 'Subtitle display state', { displaySubtitles, disabledSubtitleTracks });
    }, [displaySubtitles, disabledSubtitleTracks]);
    const [playModes, setPlayModes] = useState<Set<PlayMode>>(() => new Set([PlayMode.normal]));
    const synchronizePlaybackModes = useCallback(
        (modes: ReadonlySet<PlayMode>) => {
            const synchronizedModes = new Set(modes);
            setPlayModes(synchronizedModes);
            playerChannel.playModes(synchronizedModes);
        },
        [playerChannel]
    );
    const [subtitlePlayerHidden, setSubtitlePlayerHidden] = useState<boolean>(false);
    const [appBarHidden, setAppBarHidden] = useState<boolean>(playbackPreferences.theaterMode);
    const [subtitleAlignments, setSubtitleAlignments] = useState<SubtitleAlignment[]>(
        allSubtitleAlignments(subtitleSettings)
    );
    const [, setBottomSubtitlePositionOffset] = useState<number>(subtitleSettings.subtitlePositionOffset);
    const [, setTopSubtitlePositionOffset] = useState<number>(subtitleSettings.topSubtitlePositionOffset);
    const showSubtitlesRef = useRef<IndexedSubtitleModel[]>([]);
    showSubtitlesRef.current = showSubtitles;
    const invisibleSubtitlesRef = useRef<IndexedSubtitleModel[]>([]);
    invisibleSubtitlesRef.current = invisibleSubtitles;
    const showingSubtitleIndexesRef = useRef<readonly number[]>([]);
    const invisibleSubtitleIndexesRef = useRef<readonly number[]>([]);
    const playbackStateChangedRef = useRef<(state: PlaybackState) => void>(() => {});
    const clock = useMemo<Clock>(() => new Clock(() => performance.now()), []);
    const mousePositionRef = useRef<Point | undefined>(undefined);
    const [showCursor, setShowCursor] = useState<boolean>(isMobile);
    const lastMouseMovementTimestamp = useRef<number>(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const tokenSelectionRef = useRef<ReturnType<typeof useTokenSelection>>(null);
    const [alert, setAlert] = useState<{ open: boolean; notifications: AlertNotification[] }>({
        open: false,
        notifications: [],
    });
    const [alertDisableAutoHide, setAlertDisableAutoHide] = useState<boolean>(false);
    const [pendingPlaybackPosition, setPendingPlaybackPosition] = useState<number>();
    const [resumeSubtitlesReady, setResumeSubtitlesReady] = useState(true);
    const resumePlaybackSnackbar = useResumePlaybackSnackbar({
        position: pendingPlaybackPosition,
        source: videoFile,
        conversion: convertedAudio,
        subtitlesReady: resumeSubtitlesReady,
        onDismiss: () => playbackEngineRef.current?.dismissPlaybackPosition(),
    });
    const [lastMinedRecord, setLastMinedRecord] = useState<MinedRecord>();
    const [trackCount, setTrackCount] = useState<number>(0);
    const [, forceRender] = useState<any>();
    const [mineIntervalStartTimestamp, setMineIntervalStartTimestamp] = useState<number>();
    const [blurOverlayVisible, setBlurOverlayVisible] = useState<boolean>(false);
    const handleBlurOverlayToggle = useCallback(() => setBlurOverlayVisible((v) => !v), []);
    const mobileOverlayRef = useRef<HTMLDivElement>(null);
    const bottomSubtitleContainerRef = useRef<HTMLDivElement>(null);
    const thumbnailsRef = useRef<Map<number, string>>(new Map()); // cache thumbnails, in intervals of 5s
    const isGeneratingRef = useRef(false); // avoid subsequent calls to generate thumbnail while generating one

    useEffect(() => {
        setMiscSettings(settings);
        setSubtitleSettings(settings);
        setAnkiSettings(settings);
    }, [settings]);

    useEffect(() => {
        setSubtitleAlignments(allSubtitleAlignments(subtitleSettings));
        setBottomSubtitlePositionOffset(subtitleSettings.subtitlePositionOffset);
        setTopSubtitlePositionOffset(subtitleSettings.topSubtitlePositionOffset);
    }, [subtitleSettings]);

    const keyBinder = useAppKeyBinder(miscSettings.keyBindSet, extension);
    useRecipeKeyBindings(keyBinder, miscSettings, onSettingsChanged, false, subtitles);

    useEffect(() => {
        if (i18n.language !== miscSettings.language) {
            void i18n.changeLanguage(miscSettings.language);
        }
    }, [miscSettings]);

    const updatePlayerState = useCallback(() => {
        const video = videoRef.current;

        if (!video) {
            return;
        }

        if (video.paused) {
            playerChannel.pause(false);
        } else {
            playerChannel.play(false);
        }

        playerChannel.playbackRate(video.playbackRate, false);
        playerChannel.currentTime(video.currentTime, false);
        forceRender({});

        if (!video.paused) {
            isPausedDueToHoverRef.current = false;
        }
    }, [playerChannel]);

    const onErrorRef = useRef(onError);
    onErrorRef.current = onError;

    const notifyPlaybackRate = useCallback(
        (options: ReturnType<PlaybackEngine<IndexedSubtitleModel>['playbackRateChanged']>) => {
            if (!options?.notify) return;
            setAlert({
                open: true,
                notifications: [
                    {
                        key: options.notification.key,
                        message: {
                            locKey: options.notification.locKey,
                            replacements: options.notification.replacements,
                        },
                        severity: 'info',
                    },
                ],
            });
        },
        []
    );

    const updatePlaybackRate = useCallback(
        (playbackRate: number, notifyBlocked: boolean) => {
            const playbackEngine = playbackEngineRef.current;
            if (!playbackEngine) return;

            const result = playbackEngine.playbackRateChanged(playbackRate, { notifyBlocked });
            if (result === undefined) return;
            clock.rate = result.playbackRate;
            playerChannel.playbackRate(result.playbackRate, false);
            notifyPlaybackRate(result);
        },
        [clock, notifyPlaybackRate, playerChannel]
    );
    const synchronizePlaybackModesRef = useRef(synchronizePlaybackModes);
    synchronizePlaybackModesRef.current = synchronizePlaybackModes;

    const handlePlaybackModesChanged = useCallback(
        (transition: PlayModeTransition, options: PlaybackModeNotificationFormatOptions = {}): AlertNotification[] => {
            synchronizePlaybackModesRef.current(transition.modes);
            if (!transition.added.size && !transition.removed.size) return [];
            return formatPlaybackModeNotifications(transition, options).map(({ key, text }) => ({
                key,
                message: text,
                severity: 'info',
            }));
        },
        []
    );

    const handlePlaybackRateChanged = useCallback(
        (playbackRate: number) => updatePlaybackRate(playbackRate, false),
        [updatePlaybackRate]
    );
    const handleDurationChanged = useCallback(
        (durationMs: number) => {
            setLengthMs(durationMs);
            playerChannel.duration(durationMs / 1000);
            playbackEngineRef.current?.durationChanged(durationMs);
        },
        [playerChannel]
    );

    const videoRefCallback = useCallback(
        (element: HTMLVideoElement | null) => {
            if (!element) {
                asbTrace('playback/video-player', 'Detached video element');
                videoRef.current = undefined;
                setVideo(undefined);
                return;
            }
            if (element === videoRef.current) return;

            const videoElement = element as ExperimentalHTMLVideoElement;
            asbTrace('playback/video-player', 'Attached video element', {
                readyState: videoElement.readyState,
                currentTimeMs: videoElement.currentTime * 1000,
                paused: videoElement.paused,
                videoWidth: videoElement.videoWidth,
                videoHeight: videoElement.videoHeight,
            });
            videoRef.current = videoElement;
            setVideo(videoElement);
            clock.setTime(videoElement.currentTime * 1000, { paused: videoElement.paused });

            if (videoElement.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA) {
                notifyReady(videoElement, playerChannel, setAudioTracks, setSelectedAudioTrack);
                setVideoWidth(videoElement.videoWidth);
                setVideoHeight(videoElement.videoHeight);
            } else {
                videoElement.onloadeddata = () => {
                    notifyReady(videoElement, playerChannel, setAudioTracks, setSelectedAudioTrack);
                    setVideoWidth(videoElement.videoWidth);
                    setVideoHeight(videoElement.videoHeight);
                };
                videoElement.ondurationchange = () =>
                    notifyReady(videoElement, playerChannel, setAudioTracks, setSelectedAudioTrack);
            }

            videoElement.oncanplay = () => {
                asbTrace('playback/video-player', 'Video became playable', {
                    readyState: videoElement.readyState,
                    currentTimeMs: videoElement.currentTime * 1000,
                });
                playerChannel.readyState(HTMLMediaElement.HAVE_ENOUGH_DATA);
                clock.setTime(videoElement.currentTime * 1000, { paused: videoElement.paused });
            };

            if (isMobile) videoElement.volume = 1; // Force volume to 1 on mobile - users can control device volume
        },
        [clock, playerChannel]
    );

    const updateSubtitlesWithOffset = useCallback((offset: number, notifyPlayer: boolean, notificationKey: string) => {
        const previousOffset = offsetRef.current;
        offsetRef.current = offset;
        setOffset(offset);
        if (notifyPlayer) {
            setAlert({
                open: true,
                notifications: [{ key: notificationKey, message: formatAsSignedMs(offset), severity: 'info' }],
            });
        }
        if (offset === previousOffset) return;

        const shiftedSubtitles = subtitlesRef.current.map((s, i) => ({
            ...s,
            start: s.originalStart + offset,
            end: s.originalEnd + offset,
            index: i,
        }));
        subtitlesRef.current = shiftedSubtitles;
        setSubtitles(shiftedSubtitles);
    }, []);

    const selectSubtitleOffset = useCallback(() => {
        const engine = playbackEngineRef.current;
        void engine?.subtitleOffsetKeyChanged(
            subtitleOffsetKey(
                videoOffsetIdentityRef.current,
                mainSubtitleOffsetIdentity(subtitleStream.current.sourceStates())
            )
        );
        return engine?.currentSubtitleOffset ?? 0;
    }, []);

    useEffect(() => {
        if (!video) return;

        asbTrace('playback/video-player', 'Creating video playback owner', {
            subtitleCount: subtitlesRef.current.length,
            hasVideoFileName: videoFileNameRef.current !== undefined,
            appIntegration: extension.supportsAppIntegration,
        });
        const playbackEngine = new PlaybackEngine({
            settingsProvider,
            autoPauseCorrectionDisabled: false,
            subtitles: subtitlesRef.current,
            sources: subtitleStream.current.sourceStates(),
            playbackModesDisabled: false,
            playbackModesSuppressed: false,
            playbackPositionKeys: videoFileNameRef.current ? [videoFileNameRef.current] : [],
            timingDriver: new VideoFrameTimingDriver(
                {
                    paused: () => video.paused,
                    playbackRate: () => video.playbackRate,
                    durationMs: () => video.duration * 1000,
                    currentTimeMs: () => video.currentTime * 1000,
                    ready: () => video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
                    preservesPitch: () => video.preservesPitch,
                    volume: () => video.volume,
                    muted: () => video.muted,
                    subscribePlaybackRequests: (onRequest) => {
                        const unbindPlay = playerChannel.onPlay(() => onRequest(false));
                        const unbindPause = playerChannel.onPause(() => onRequest(true));
                        return () => {
                            unbindPlay();
                            unbindPause();
                        };
                    },
                    hasVideoTrack: () =>
                        video.readyState >= HTMLMediaElement.HAVE_METADATA &&
                        video.videoWidth > 0 &&
                        video.videoHeight > 0,
                    frameTimestampMs: () => undefined,
                    externalSeekEvents: false,
                    requestVideoFrameCallback: (callback) => video.requestVideoFrameCallback(callback),
                    cancelVideoFrameCallback: (handle) => video.cancelVideoFrameCallback(handle),
                    addEventListener: (type, listener) => video.addEventListener(type, listener),
                    removeEventListener: (type, listener) => video.removeEventListener(type, listener),
                },
                {
                    onPlay: () => {
                        clock.start();
                        updatePlayerState();
                    },
                    onPause: () => {
                        clock.stop();
                        updatePlayerState();
                    },
                    onSeeked: (timestampMs) => {
                        clock.setTime(timestampMs, { paused: video.paused }); // rVFC may not run during pause
                        updatePlayerState();
                    },
                    onPlaybackRateChanged: handlePlaybackRateChanged,
                    onDurationChanged: handleDurationChanged,
                    onError: () => {
                        const error = errorMessageFromVideo(video);
                        asbTrace('playback/video-player', 'Observed video error', { error });
                        onErrorRef.current?.(error);
                    },
                }
            ),
            callbacks: {
                selectToken: (target, options) =>
                    tokenSelectionRef.current?.selectToken(target, {
                        ...options,
                        autoPause: true,
                        scrollIntoView: false,
                    }) ?? false,
                clearAutoPauseTokenSelection: () => tokenSelectionRef.current?.clearPauseTokenSelection(),
                pause: () => {
                    video.pause();
                    clock.stop();
                },
                play: async () => {
                    await video.play();
                    clock.start();
                },
                seek: async (timestampMs) => {
                    const actualTimestampMs = seekWithNudge(video, timestampMs / 1000) * 1000;
                    clock.setTime(actualTimestampMs, { paused: video.paused });
                },
                setMuted: (muted) => {
                    if (video.muted !== muted) {
                        asbTrace('playback/video-player', 'Changing original video muting', {
                            from: video.muted,
                            to: muted,
                            conversionState: convertedAudioRef.current.state,
                        });
                    }
                    video.muted = muted;
                },
                setPlaybackRate: (playbackRate) => {
                    if (video.playbackRate !== playbackRate) video.playbackRate = playbackRate;
                },
                setSubtitleOffset: (offset, options, notificationKey) => {
                    updateSubtitlesWithOffset(offset, options.notifyPlayer, notificationKey);
                    if (options.restored) playerChannel.offset(offset);
                },
                playbackStateChanged: (state) => {
                    containerRef.current?.classList.toggle(ASB_PLAYBACK_PAUSED_CLASS, state.paused);
                    playbackStateChangedRef.current(state);
                    playerChannel.playbackState(state);
                },
                playbackPositionChanged: (position, ready) => {
                    setPendingPlaybackPosition(position);
                    setResumeSubtitlesReady(ready);
                },
                saveSettings: (settings) => onSettingsChangedRef.current(settings),
                settingChangeBlocked: (settingLocKey) => {
                    const notification = formatRecipeSettingLockedNotification(settingLocKey);
                    setAlert({
                        open: true,
                        notifications: [
                            {
                                key: notification.key,
                                message: notification.text,
                                severity: 'info',
                            },
                        ],
                    });
                },
                recipeChanged: (name, transition) => {
                    synchronizePlaybackModesRef.current(transition.modes);
                    if (subtitlesRef.current.length === 0) return;
                    const notification = formatRecipeNotification(name);
                    setAlert({
                        open: true,
                        notifications: [
                            {
                                key: notification.key,
                                message: notification.text,
                                severity: 'info',
                            },
                        ],
                    });
                },
                playbackModesChanged: (transition) => {
                    const notifications = handlePlaybackModesChanged(transition);
                    if (notifications.length) setAlert({ open: true, notifications });
                },
                initialPlaybackSettingsChanged: (settings) => {
                    asbTrace('playback/video-player', 'Applying initial video playback settings', {
                        subtitleOffset: settings.subtitleOffset,
                        playbackRate: settings.playbackRate,
                        playbackModes: [...settings.playbackModeTransition.modes],
                    });
                    playerChannel.offset(settings.subtitleOffset);
                    clock.rate = settings.playbackRate;
                    playerChannel.playbackRate(settings.playbackRate, false);

                    const offsetAndRate = (_t: TFunction) =>
                        settings.notifications.offsetAndRate
                            .map((notification) =>
                                notification.type === 'message'
                                    ? notification.message
                                    : _t(notification.notification.locKey, notification.notification.replacements)
                            )
                            .join(playbackModeNotificationJoin);
                    const playbackModeNotifications = handlePlaybackModesChanged(settings.playbackModeTransition, {
                        includeTransition: false,
                    });
                    const notifications: AlertNotification[] = [];
                    if (offsetAndRate.length) {
                        notifications.push({
                            message: offsetAndRate,
                            severity: 'info',
                            autoHideDuration: settings.autoHideDuration,
                        });
                    }
                    notifications.push(
                        ...playbackModeNotifications.map((notification) => ({
                            ...notification,
                            autoHideDuration: settings.autoHideDuration,
                        }))
                    );
                    if (settings.recipeName !== null) {
                        const notification = formatRecipeNotification(settings.recipeName);
                        notifications.push({
                            key: notification.key,
                            message: notification.text,
                            severity: 'info',
                            autoHideDuration: settings.autoHideDuration,
                        });
                    }
                    if (notifications.length) setAlert({ open: true, notifications });
                },
                onError: (error) => {
                    asbTrace('playback/video-player', 'Video playback owner reported an error', { error });
                    onErrorRef.current?.(String(error));
                },
            },
        });

        playbackEngineRef.current = playbackEngine;
        selectSubtitleOffset();
        playbackEngine.externalAudioChanged(externalAudioStateRef.current);
        asbTrace('playback/video-player', 'Binding video playback owner');
        playbackEngine.bind();

        return () => {
            asbTrace('playback/video-player', 'Unbinding video playback owner');
            playbackEngine.unbind();
            if (playbackEngineRef.current === playbackEngine) {
                playbackEngineRef.current = undefined;
            }
        };
    }, [
        clock,
        extension,
        handleDurationChanged,
        handlePlaybackRateChanged,
        handlePlaybackModesChanged,
        playerChannel,
        selectSubtitleOffset,
        settingsProvider,
        updatePlayerState,
        updateSubtitlesWithOffset,
        video,
    ]);

    useEffect(() => {
        if (video) playbackEngineRef.current?.externalAudioChanged(externalAudioStateRef.current);
    }, [audioFile, convertedAudio.required, convertedAudio.state, externalAudio, playerChannel, video]);

    useEffect(() => {
        if (profileRef.current === profile) return;
        profileRef.current = profile;
        playbackEngineRef.current?.profileChanged(profile);
    }, [profile]);

    function selectAudioTrack(id: string) {
        const audioTracks = videoRef.current?.audioTracks;

        // Converted-audio track ids are not the element's; leave its tracks alone for those.
        if (!audioTracks || ![...audioTracks].some((t) => t.id === id)) {
            return;
        }

        for (const t of audioTracks) {
            if (t.id === id) {
                t.enabled = true;
            } else {
                t.enabled = false;
            }
        }
    }

    const togglePlaybackMode = useCallback(
        (targetMode: PlayMode) => playbackEngineRef.current?.togglePlaybackMode(targetMode),
        []
    );

    useEffect(() => {
        const playbackEngine = playbackEngineRef.current;
        if (!playerChannelSubscribed || !playbackEngine) return;
        playbackEngine.settingsChanged({ ...settings, ...miscSettings });
    }, [miscSettings, playerChannelSubscribed, settings, video]);

    useEffect(() => {
        const playbackEngine = playbackEngineRef.current;
        if (!playerChannelSubscribed || !playbackEngine) return;
        playbackEngine.subtitlesChanged(subtitles, {
            timingChanged: subtitles !== annotationSubtitlesRef.current,
            sources: subtitleStream.current.sourceStates(),
        });
    }, [playerChannelSubscribed, subtitles, video]);

    useEffect(() => {
        asbTrace('playback/video-player', 'Subscribing to player channel');
        playerChannel.onReady((duration, videoFileName, videoOffsetIdentity) => {
            asbTrace('playback/video-player', 'Received player-channel ready event', {
                durationMs: duration,
                hasVideoFileName: videoFileName !== undefined,
            });
            setLengthMs(duration);
            setVideoFileName(videoFileName);
            videoFileNameRef.current = videoFileName;
            videoOffsetIdentityRef.current = videoOffsetIdentity ?? videoFileName;
            selectSubtitleOffset();
            playbackEngineRef.current?.playbackPositionKeysChanged(videoFileName ? [videoFileName] : [], {
                isNewSource: true,
            });
        });

        playerChannel.onCurrentTime((currentTime) => {
            void playbackEngineRef.current?.seek(currentTime * 1000).catch((error: unknown) => {
                onErrorRef.current?.(String(error));
            });
            if (videoRef.current?.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA) {
                playerChannel.readyState(HTMLMediaElement.HAVE_ENOUGH_DATA);
            }
        });

        playerChannel.onAudioTrackSelected((id) => {
            // Converted tracks are tracked by the owner, not as the element's selected track.
            if (!convertedAudioRef.current.tracks?.some((track) => track.id === id)) {
                selectAudioTrack(id);
                setSelectedAudioTrack(id);
            }
            playerChannel.audioTrackSelected(id);
        });

        playerChannel.onTranscodedAudio((audio) => {
            const previous = convertedAudioRef.current;
            if (
                previous.required !== audio.required ||
                previous.state !== audio.state ||
                Boolean(previous.audio) !== Boolean(audio.audio)
            ) {
                asbTrace('playback/video-player', 'Received converted audio state', {
                    required: audio.required,
                    state: audio.state,
                    codecName: audio.codecName,
                    bytes: audio.audio?.size ?? 0,
                });
            }
            // A mining command can arrive before React renders the latest encoded prefix.
            convertedAudioRef.current = audio;
            // Acknowledged by id, so a selection made elsewhere can't clear a newer pending choice of ours.
            if (audio.tracks === undefined || audio.selectedTrack === requestedConvertedTrackRef.current) {
                requestedConvertedTrackRef.current = undefined;
            }
            setConvertedAudio(audio);
        });

        playerChannel.onClose(() => {
            asbTrace('playback/video-player', 'Received player-channel close command');
            playerChannel.close();
            window.close();
        });

        playerChannel.onSubtitleSource((update) => {
            if (!subtitleStream.current.update(update)) return;
            const offset = selectSubtitleOffset();
            const snapshot = subtitleStream.current.snapshot();
            const current = displaySubtitleSnapshot(snapshot, subtitlesRef.current, offset);
            subtitlesRef.current = current;
            setSubtitles(current);
            setTrackCount(snapshot.tracks.reduce((count, track) => Math.max(count, track.track + 1), 0));
        });

        playerChannel.onSubtitles((subtitles, names, mainTrackOffsetIdentity) => {
            asbTrace('playback/video-player', 'Received subtitles from player channel', {
                subtitleCount: subtitles.length,
            });
            subtitleStream.current.replace(subtitles, names, mainTrackOffsetIdentity);
            const offset = selectSubtitleOffset();
            const videoSubtitles = subtitles.map((s, i) => ({
                ...s,
                start: s.originalStart + offset,
                end: s.originalEnd + offset,
                index: i,
            }));
            subtitlesRef.current = videoSubtitles;
            setSubtitles(videoSubtitles);
            setTrackCount(Math.max(...videoSubtitles.map((s) => s.track)) + 1);

            if (videoSubtitles.length > 0) {
                offsetRef.current = offset;
                setOffset(offset);
            }

            playerChannel.offset(offset);

            setShowSubtitles([]);
            setInvisibleSubtitles([]);
        });
        playerChannel.onSubtitlesUpdated((updatedSubtitles) => {
            asbTrace('playback/video-player', 'Received subtitle update from player channel', {
                subtitleCount: updatedSubtitles.length,
            });
            setShowSubtitles((previous) => mergeSubtitleAnnotations(previous, updatedSubtitles));
            const allSubtitles = mergeSubtitleAnnotations(subtitlesRef.current, updatedSubtitles);
            subtitlesRef.current = allSubtitles;
            annotationSubtitlesRef.current = allSubtitles;
            setSubtitles(allSubtitles);
        });

        playerChannel.onPlayMode((targetMode) => togglePlaybackMode(targetMode));
        playerChannel.onHideSubtitlePlayerToggle((hidden) => setSubtitlePlayerHidden(hidden));
        playerChannel.onAppBarToggle((hidden) => setAppBarHidden(hidden));
        playerChannel.onFullscreenToggle((fullscreen) => requestFullscreen(fullscreen));
        playerChannel.onSubtitleSettings(setSubtitleSettings);
        playerChannel.onMiscSettings(setMiscSettings);
        playerChannel.onAnkiSettings(setAnkiSettings);
        playerChannel.onOffset((offset) => {
            const playbackEngine = playbackEngineRef.current;
            if (!playbackEngine) return;
            playbackEngine.subtitleOffsetChanged(offset, { notifyPlayer: true });
        });
        playerChannel.onPlaybackRate((playbackRate) => updatePlaybackRate(playbackRate, true));
        playerChannel.onAlert((message, severity) => {
            setAlert({
                open: true,
                notifications: [{ message, severity: severity as AlertNotification['severity'] }],
            });
        });

        const handlePageHide = () => {
            if (!poppingInRef.current) {
                playerChannel.close();
            }
        };
        window.addEventListener('pagehide', handlePageHide);

        setPlayerChannelSubscribed(true);
        playerChannel.requestTranscodedAudio(); // Initial conversion updates can precede this frame's listener, even before video metadata exists.
        playerChannel.playModes(playbackEngineRef.current?.playbackModes ?? new Set([PlayMode.normal]));
        asbTrace('playback/video-player', 'Player channel subscribed');
        return () => {
            window.removeEventListener('pagehide', handlePageHide);
            asbTrace('playback/video-player', 'Closing player channel');
            playerChannel.close();
        };
    }, [
        clock,
        playerChannel,
        requestFullscreen,
        selectSubtitleOffset,
        togglePlaybackMode,
        updatePlaybackRate,
        updateSubtitlesWithOffset,
    ]);

    const handlePlay = useCallback(() => {
        if (videoRef.current) {
            playerChannel.play();
        }
    }, [playerChannel]);

    const handlePause = useCallback(() => playerChannel.pause(), [playerChannel]);

    const handleSeek = useCallback(
        (progress: number) => {
            if (!Number.isFinite(lengthMs)) {
                return;
            }

            if (playing()) {
                clock.stop();
            }

            const time = progress * lengthMs;
            // get a screenshot of this time when hovered
            playerChannel.currentTime(time / 1000);
        },
        [lengthMs, clock, playerChannel]
    );

    const handleSeekPreview = useCallback(
        (progress: number): string | undefined => {
            if (!Number.isFinite(lengthMs)) {
                return;
            }

            if (!hiddenVideoRef.current) {
                return;
            }

            const time = progress * lengthMs;
            const video = hiddenVideoRef.current;

            const thumbnailKey = Math.floor(time / 1000 / 5);

            // cached url found, return url
            if (thumbnailsRef.current.has(thumbnailKey)) {
                return thumbnailsRef.current.get(thumbnailKey);
            }

            if (isGeneratingRef.current) return;
            // if not in cache, generate new one in the background
            isGeneratingRef.current = true;

            const onSeeked = () => {
                const canvas = document.createElement('canvas');
                canvas.width = video.videoWidth * 0.7;
                canvas.height = video.videoHeight * 0.7;
                const ctx = canvas.getContext('2d');
                ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);

                const thumbnailUrl = canvas.toDataURL('image/jpeg', 0.7);
                thumbnailsRef.current.set(thumbnailKey, thumbnailUrl);
                isGeneratingRef.current = false;
            };

            video.addEventListener('seeked', onSeeked, { once: true });
            video.currentTime = time / 1000;

            return;
        },
        [lengthMs]
    );

    // load or unload preview thumbnail
    useEffect(() => {
        const videoPreview = hiddenVideoRef.current;

        if (!videoPreview) return;

        if (settings.thumbnailPreview) {
            videoPreview.src = videoFile;
            videoPreview.load();
        } else {
            videoPreview.pause();
            videoPreview.removeAttribute('src');
            videoPreview.load();
        }
    }, [settings.thumbnailPreview, videoFile, hiddenVideoReady]);

    const handleSeekByTimestamp = useCallback(
        (timestampMs: number) => {
            playerChannel.currentTime(timestampMs / 1000);
        },
        [playerChannel]
    );

    const tokenSelectionCurrentTime = useCallback(() => clock.time({ maxMs: lengthMs }), [clock, lengthMs]);
    const tokenSelectionSeekableTracks = useCallback(
        () => playbackSettings.seekableTracks,
        [playbackSettings.seekableTracks]
    );
    const tokenSelectionDisabled = useCallback(() => false, []);
    const handleTokenSelectionMatch = useCallback(
        (match: TokenJumpMatch) => {
            handleSeekByTimestamp(match.subtitle.start);
        },
        [handleSeekByTimestamp]
    );

    const tokenSelection = useTokenSelection({
        rootRef: containerRef,
        maxAttempts: 60,
        keyBinder,
        subtitles,
        getCurrentTime: tokenSelectionCurrentTime,
        getSeekableTracks: tokenSelectionSeekableTracks,
        onMatch: handleTokenSelectionMatch,
        onTokenSelectionClaimed: playerChannel.tokenSelectionFocus,
        disabledGetter: tokenSelectionDisabled,
    });
    tokenSelectionRef.current = tokenSelection;

    useEffect(() => {
        if (seekRequest !== undefined) {
            handleSeek(seekRequest.timestamp / lengthMs);
        }
    }, [handleSeek, seekRequest, lengthMs]);

    const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        lastMouseMovementTimestamp.current = Date.now();

        if (!containerRef.current) {
            return;
        }

        const bounds = containerRef.current.getBoundingClientRect();
        mousePositionRef.current = { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
    }, []);

    const handleMouseLeave = useCallback(() => {
        mousePositionRef.current = undefined;
    }, []);

    const handleAudioTrackSelected = useCallback(
        (id: string) => {
            const converted = convertedAudioRef.current;
            const isConvertedTrack = converted.tracks?.some((track) => track.id === id) ?? false;
            // Compare with the latest request, so choosing a track and quickly going back is not lost.
            const current = requestedConvertedTrackRef.current ?? converted.selectedTrack;
            if (isConvertedTrack && id === current && converted.state !== 'failed') return;

            if (playing()) {
                clock.stop();
                playerChannel.pause();
            }

            if (isConvertedTrack) {
                // The owner restarts conversion for this track; the browser's own tracks stay untouched.
                requestedConvertedTrackRef.current = id;
                playerChannel.audioTrackSelected(id);
                return;
            }

            selectAudioTrack(id);
            setSelectedAudioTrack(id);
            playerChannel.currentTime(0);
            playerChannel.audioTrackSelected(id);
        },
        [playerChannel, clock]
    );

    const handleLoadFiles = useCallback(() => {
        playerChannel.loadFiles();
    }, [playerChannel]);

    const handleLoadSubtitles = useCallback(() => {
        playerChannel.loadSubtitles();
    }, [playerChannel]);

    const updateShowingSubtitles = useCallback(
        (showingSubtitleIndexes: readonly number[], invisibleSubtitleIndexes: readonly number[]) => {
            const subtitlesForIndexes = (indexes: readonly number[]) =>
                indexes
                    .map((index) => subtitlesRef.current[index])
                    .filter(
                        (subtitle): subtitle is IndexedSubtitleModel =>
                            subtitle !== undefined && !disabledSubtitleTracksRef.current[subtitle.track]
                    )
                    .slice()
                    .sort(compareSubtitlesForDisplay);
            const showingSubtitles = subtitlesForIndexes(showingSubtitleIndexes);
            const nextInvisibleSubtitles = subtitlesForIndexes(invisibleSubtitleIndexes);
            const showingChanged = !arrayEquals(showingSubtitles, showSubtitlesRef.current);
            const invisibleChanged = !arrayEquals(nextInvisibleSubtitles, invisibleSubtitlesRef.current);
            if (!showingChanged && !invisibleChanged) return;

            if (showingChanged) {
                showSubtitlesRef.current = showingSubtitles;
                setShowSubtitles(showingSubtitles);
            }
            if (invisibleChanged) {
                invisibleSubtitlesRef.current = nextInvisibleSubtitles;
                setInvisibleSubtitles(nextInvisibleSubtitles);
            }
            if (
                showingChanged &&
                showingSubtitles.length > 0 &&
                miscSettingsRef.current.autoCopyCurrentSubtitle &&
                document.hasFocus()
            ) {
                navigator.clipboard
                    .writeText(showingSubtitles.map((subtitle) => subtitle.text).join('\n'))
                    .catch(() => {
                        // ignore
                    });
            }
        },
        []
    );

    playbackStateChangedRef.current = (state) => {
        const hiddenSubtitleIndexes = state.hiddenSubtitleIndexes ?? [];
        const visibleSubtitleIndexes = state.showingSubtitleIndexes.filter(
            (index) => !hiddenSubtitleIndexes.includes(index)
        );
        showingSubtitleIndexesRef.current = visibleSubtitleIndexes;
        const invisibleSubtitleIndexes = (state.invisibleSubtitleIndexes ?? []).filter(
            (index) => !hiddenSubtitleIndexes.includes(index)
        );
        invisibleSubtitleIndexesRef.current = invisibleSubtitleIndexes;
        updateShowingSubtitles(visibleSubtitleIndexes, invisibleSubtitleIndexes);
    };

    useEffect(() => {
        updateShowingSubtitles(showingSubtitleIndexesRef.current, invisibleSubtitleIndexesRef.current);
    }, [disabledSubtitleTracks, updateShowingSubtitles]);

    const handleOffsetChange = useCallback(
        (offset: number) => {
            playbackEngineRef.current?.subtitleOffsetChanged(offset, { notifyPlayer: true });
            playerChannel.offset(offset);
        },
        [playerChannel]
    );

    const handlePlaybackRateChange = useCallback(
        (playbackRate: number) => {
            updatePlaybackRate(playbackRate, true);
        },
        [updatePlaybackRate]
    );

    useEffect(() => {
        return keyBinder.bindSeekToSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                playerChannel.currentTime(subtitle.start / 1000);
            },
            () => !videoRef.current,
            () => clock.time({ maxMs: lengthMs }),
            () => subtitles,
            () => playbackSettings.seekableTracks
        );
    }, [
        keyBinder,
        playerChannel,
        subtitles,
        lengthMs,
        clock,
        playbackSettings.seekableTracks,
        settings.alwaysPlayOnSubtitleRepeat,
    ]);

    useEffect(() => {
        return keyBinder.bindSeekToBeginningOfCurrentSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                playerChannel.currentTime(subtitle.start / 1000);

                if (settings.alwaysPlayOnSubtitleRepeat) {
                    playerChannel.play();
                }
            },
            () => !videoRef.current,
            () => clock.time({ maxMs: lengthMs }),
            () => subtitles,
            () => playbackSettings.seekableTracks
        );
    }, [
        keyBinder,
        playerChannel,
        subtitles,
        lengthMs,
        clock,
        playbackSettings.seekableTracks,
        settings.alwaysPlayOnSubtitleRepeat,
    ]);

    useEffect(() => {
        return keyBinder.bindSeekBackwardOrForward(
            (event, forward) => {
                event.preventDefault();
                const timestamp = clock.time({ maxMs: lengthMs });
                const seekDuration = miscSettings.seekDuration * 1000;

                if (forward) {
                    playerChannel.currentTime(Math.min(lengthMs / 1000, (timestamp + seekDuration) / 1000));
                } else {
                    playerChannel.currentTime(Math.max(0, (timestamp - seekDuration) / 1000));
                }
            },
            () => !videoRef.current
        );
    }, [keyBinder, playerChannel, lengthMs, clock, miscSettings]);

    const calculateSurroundingSubtitles = useCallback(
        (index: number) => {
            return surroundingSubtitles(
                subtitles,
                index,
                ankiSettings.surroundingSubtitlesCountRadius,
                ankiSettings.surroundingSubtitlesTimeRadius
            );
        },
        [subtitles, ankiSettings.surroundingSubtitlesCountRadius, ankiSettings.surroundingSubtitlesTimeRadius]
    );

    useEffect(() => {
        return keyBinder.bindAdjustOffset(
            (event, offset) => {
                event.preventDefault();
                handleOffsetChange(offset);
            },
            () => false,
            () => subtitles
        );
    }, [keyBinder, handleOffsetChange, subtitles]);

    useEffect(() => {
        return keyBinder.bindResetOffet(
            (event) => {
                event.preventDefault();
                handleOffsetChange(0);
            },
            () => false
        );
    }, [keyBinder, handleOffsetChange]);

    useEffect(() => {
        return keyBinder.bindAdjustPlaybackRate(
            (event, increase) => {
                const playbackEngine = playbackEngineRef.current;
                if (!playbackEngine) return;
                event.preventDefault();

                notifyPlaybackRate(
                    playbackEngine.adjustPlaybackRate(
                        increase ? miscSettings.speedChangeStep : -miscSettings.speedChangeStep
                    )
                );
            },
            () => false
        );
    }, [updatePlaybackRate, keyBinder, miscSettings, notifyPlaybackRate]);

    useEffect(() => {
        return keyBinder.bindToggleSubtitles(
            (event) => {
                event.preventDefault();
                setDisplaySubtitles(!displaySubtitles);
                playbackPreferences.displaySubtitles = !displaySubtitles;
            },
            () => false
        );
    }, [keyBinder, displaySubtitles, playbackPreferences]);

    useEffect(() => {
        return keyBinder.bindToggleSubtitleTrackInVideo(
            (event, track) => {
                event.preventDefault();
                setDisabledSubtitleTracks((tracks) => {
                    const newTracks = { ...tracks };
                    newTracks[track] = !tracks[track];
                    return newTracks;
                });
            },
            () => false
        );
    }, [keyBinder]);

    useEffect(() => {
        return keyBinder.bindAdjustSubtitlePositionOffset(
            (event, increase) => {
                const newSubtitleSettings = { ...subtitleSettings };

                event.preventDefault();
                if (increase) {
                    newSubtitleSettings.subtitlePositionOffset = subtitleSettings.subtitlePositionOffset + 20;
                } else {
                    newSubtitleSettings.subtitlePositionOffset = subtitleSettings.subtitlePositionOffset - 20;
                }

                onSettingsChanged(newSubtitleSettings);
                setSubtitleSettings(newSubtitleSettings);
            },
            () => false
        );
    }, [keyBinder, subtitleSettings, onSettingsChanged]);

    useEffect(() => {
        return keyBinder.bindAdjustTopSubtitlePositionOffset(
            (event, increase) => {
                const newSubtitleSettings = { ...subtitleSettings };

                event.preventDefault();
                if (increase) {
                    newSubtitleSettings.topSubtitlePositionOffset = subtitleSettings.topSubtitlePositionOffset + 20;
                } else {
                    newSubtitleSettings.topSubtitlePositionOffset = subtitleSettings.topSubtitlePositionOffset - 20;
                }

                onSettingsChanged(newSubtitleSettings);
                setSubtitleSettings(newSubtitleSettings);
            },
            () => false
        );
    }, [keyBinder, subtitleSettings, onSettingsChanged]);

    useEffect(() => {
        return keyBinder.bindToggleSubtitleTrackInList(
            (event, track) => {
                event.preventDefault();
                playerChannel.toggleSubtitleTrackInList(track);
            },
            () => false
        );
    }, [keyBinder, playerChannel]);

    useEffect(() => {
        return keyBinder.bindUnblurTrack(
            (event, targetTrack) => {
                event.preventDefault();
                let newSubtitleSettings = { ...subtitleSettings };

                for (let currentTrack = 0; currentTrack < trackCount; ++currentTrack) {
                    const originalValue = textSubtitleSettingsForTrack(subtitleSettings, currentTrack).subtitleBlur!;
                    const targetValue = currentTrack === targetTrack ? !originalValue : originalValue;
                    const change = changeForTextSubtitleSetting(
                        { subtitleBlur: targetValue },
                        newSubtitleSettings,
                        currentTrack
                    );
                    newSubtitleSettings = { ...newSubtitleSettings, ...change };
                }

                onSettingsChanged(newSubtitleSettings);
                setSubtitleSettings(newSubtitleSettings);
            },
            () => false
        );
    }, [keyBinder, subtitleSettings, trackCount, onSettingsChanged]);

    useEffect(() => {
        return keyBinder.bindOffsetToSubtitle(
            (event, offset) => {
                event.preventDefault();
                handleOffsetChange(offset);
            },
            () => false,
            () => clock.time({ maxMs: lengthMs }),
            () => subtitles,
            () => playbackSettings.seekableTracks
        );
    }, [keyBinder, handleOffsetChange, subtitles, clock, lengthMs, playbackSettings.seekableTracks]);

    const extractSubtitles = useCallback(() => {
        if (!subtitles || subtitles.length === 0) {
            const timestamp = clock.time({ maxMs: lengthMs });
            const end = Math.min(timestamp + 5000, lengthMs);
            const currentSubtitle = {
                text: '',
                start: timestamp,
                originalStart: timestamp,
                end: end,
                originalEnd: end,
                track: 0,
            };

            return { currentSubtitle, surroundingSubtitles: mockSurroundingSubtitles(currentSubtitle, lengthMs, 5000) };
        } else if (showSubtitlesRef.current && showSubtitlesRef.current.length > 0) {
            const currentSubtitle = showSubtitlesRef.current[0];
            return { currentSubtitle, surroundingSubtitles: calculateSurroundingSubtitles(currentSubtitle.index) };
        }

        return undefined;
    }, [subtitles, calculateSurroundingSubtitles, lengthMs, clock]);

    /** Resolves to why nothing was mined, if nothing was; the player shows that reason as well. */
    const mineSubtitle = useCallback(
        async (
            postMineAction: PostMineAction,
            videoFileUrl: string,
            videoFileName: string,
            selectedAudioTrack: string | undefined,
            playbackRate: number,
            subtitle: SubtitleModel,
            surroundingSubtitles: SubtitleModel[],
            cardTextFieldValues: CardTextFieldValues,
            timestamp: number,
            minedAudio?: TranscodedAudioPayload
        ): Promise<string | undefined> => {
            try {
                const miningAudio = minedAudio ?? convertedAudioRef.current;
                const requested = requestedConvertedTrackRef.current;
                // Until the owner switches to the latest chosen track, its audio would be the previous dub.
                const awaitingTrackSwitch =
                    minedAudio === undefined && requested !== undefined && requested !== miningAudio.selectedTrack;
                if (awaitingTrackSwitch || !(await canMineWithAudio(miningAudio, subtitle.end))) {
                    setAlert({
                        open: true,
                        notifications: [
                            { message: { locKey: 'info.audioNotReadyForMining', replacements: {} }, severity: 'info' },
                        ],
                    });
                    return i18n.t('info.audioNotReadyForMining');
                }
                const showAnkiDialog = postMineAction === PostMineAction.showAnkiDialog;
                if (showAnkiDialog) {
                    const wasPlaying = playing();
                    if (wasPlaying) playerChannel.pause();
                    setWasPlayingOnAnkiDialogRequest(wasPlaying);
                }
                playerChannel.copy(
                    subtitle,
                    surroundingSubtitles,
                    cardTextFieldValues,
                    videoFileName ?? '',
                    timestamp,
                    showAnkiDialog ? PostMineAction.none : postMineAction,
                    // The audio checked above, even if another track has been chosen since.
                    miningAudio
                );
                if (showAnkiDialog) {
                    onAnkiDialogRequest(
                        videoFileUrl,
                        videoFileName ?? '',
                        AudioClip.createTranscodedAudioSource({
                            ...miningAudio,
                            complete: miningAudio.state === 'ready',
                        }),
                        selectedAudioTrack,
                        playbackRate,
                        subtitle,
                        surroundingSubtitles,
                        cardTextFieldValues,
                        timestamp
                    );
                }
                setLastMinedRecord({
                    videoFileUrl,
                    videoFileName: videoFileName ?? '',
                    selectedAudioTrack,
                    playbackRate,
                    subtitle,
                    surroundingSubtitles,
                    timestamp,
                    convertedAudio: miningAudio,
                });
            } catch (error) {
                onErrorRef.current?.(String(error));
                return String(error);
            }
        },
        [onAnkiDialogRequest, playerChannel]
    );

    const mineCurrentSubtitle = useCallback(
        (
            postMineAction: PostMineAction,
            subtitle?: SubtitleModel,
            surroundingSubtitles?: SubtitleModel[],
            cardTextFieldValues?: CardTextFieldValues
        ) => {
            const video = videoRef.current;

            if (!video) {
                return;
            }

            const currentTimestamp = video.paused ? video.currentTime * 1000 : clock.time({ maxMs: lengthMs });
            let mediaTimestamp: number;

            if (subtitle === undefined || surroundingSubtitles === undefined) {
                const extracted = extractSubtitles();

                if (extracted === undefined) {
                    return;
                }

                subtitle = extracted.currentSubtitle;
                surroundingSubtitles = extracted.surroundingSubtitles;
                mediaTimestamp = currentTimestamp;
            } else if (currentTimestamp >= subtitle.start && currentTimestamp <= subtitle.end) {
                mediaTimestamp = currentTimestamp;
            } else {
                mediaTimestamp = subtitleTimestampWithDelay(subtitle, settings.streamingScreenshotDelay);
            }

            return mineSubtitle(
                postMineAction,
                videoFile,
                videoFileName ?? '',
                selectedAudioTrack,
                video.playbackRate,
                subtitle,
                surroundingSubtitles,
                cardTextFieldValues ?? {},
                mediaTimestamp
            );
        },
        [
            mineSubtitle,
            extractSubtitles,
            clock,
            settings.streamingScreenshotDelay,
            selectedAudioTrack,
            videoFile,
            videoFileName,
            lengthMs,
        ]
    );

    const toggleSelectMiningInterval = useCallback(
        (postMineAction: PostMineAction, cardTextFieldValues?: CardTextFieldValues) => {
            if (mineIntervalStartTimestamp === undefined) {
                setMineIntervalStartTimestamp(clock.time({ maxMs: lengthMs }));

                if (!playing()) {
                    playerChannel.play();
                }

                if (!isMobile) {
                    setAlert({
                        open: true,
                        notifications: [
                            {
                                message: { locKey: 'info.manualMiningIntervalPrompt', replacements: {} },
                                severity: 'info',
                            },
                        ],
                    });
                    setAlertDisableAutoHide(true);
                }
            } else {
                setAlertDisableAutoHide(false);
                setAlert((alert) => ({ ...alert, open: false }));
                const video = videoRef.current;

                if (!video) {
                    return;
                }

                const endTimestamp = clock.time({ maxMs: lengthMs });

                if (endTimestamp > mineIntervalStartTimestamp) {
                    let currentSubtitle: SubtitleModel = {
                        text: '',
                        start: mineIntervalStartTimestamp,
                        originalStart: mineIntervalStartTimestamp,
                        end: endTimestamp,
                        originalEnd: endTimestamp,
                        track: 0,
                    };
                    let surroundingSubtitles: SubtitleModel[];

                    if (subtitles.length === 0) {
                        surroundingSubtitles = mockSurroundingSubtitles(currentSubtitle, lengthMs, 5000);
                    } else {
                        const calculated = surroundingSubtitlesAroundInterval(
                            subtitles,
                            mineIntervalStartTimestamp,
                            endTimestamp,
                            settings.surroundingSubtitlesCountRadius,
                            settings.surroundingSubtitlesTimeRadius
                        );
                        currentSubtitle = {
                            ...currentSubtitle,
                            text: calculated.subtitle?.text ?? '',
                        };
                        surroundingSubtitles = calculated.surroundingSubtitles ?? [];
                    }

                    void mineSubtitle(
                        postMineAction,
                        videoFile,
                        videoFileName ?? '',
                        selectedAudioTrack,
                        video.playbackRate,
                        currentSubtitle,
                        surroundingSubtitles,
                        cardTextFieldValues ?? {},
                        mineIntervalStartTimestamp
                    );
                }

                setMineIntervalStartTimestamp(undefined);
            }
        },
        [
            mineSubtitle,
            playerChannel,
            mineIntervalStartTimestamp,
            clock,
            lengthMs,
            selectedAudioTrack,
            videoFile,
            videoFileName,
            subtitles,
            settings.surroundingSubtitlesCountRadius,
            settings.surroundingSubtitlesTimeRadius,
        ]
    );

    // The word card: clicking a main-track word pauses, highlights it and shows its meaning and Mine.
    const [wordCard, setWordCard] = useState<LivingSubtitleState>();
    const wordCardYomitanRef = useRef<{ url: string; yomitan: Yomitan }>(undefined);
    const wordCardActions = {
        lookup: ({ cue, span, retry }: WordLookupRequest) => {
            const dt = playbackSettings.dictionaryTracks[0];
            if (dt?.dictionaryProvider === 'builtIn') {
                if (!termDictionaries) return Promise.reject(new Error('builtInUnavailable'));
                return termDictionaries.lookup({ cue, span, language: dt.dictionaryLanguage });
            }
            const url = dt?.dictionaryYomitanUrl?.trim();
            if (!dt || !url) return Promise.reject(new Error('noDictionary'));
            if (retry || wordCardYomitanRef.current?.url !== url) {
                wordCardYomitanRef.current = { url, yomitan: new Yomitan(dt) }; // keeps its gloss cache
            }
            return lookUpWithYomitan(wordCardYomitanRef.current.yomitan, { cue, span });
        },
        mine: async (state: Readonly<LivingSubtitleState>, postMineAction = settings.clickToMineDefaultAction) => {
            const target = state.target!;
            const notMined = await mineCurrentSubtitle(
                postMineAction,
                target.cue,
                [...target.surrounding],
                wordCardFieldValues(state, settings.includeDutchArticleInAnkiWord)
            );
            if (notMined) throw new Error(notMined);
            return 'submitted' as const;
        },
        // The app window owns the annotations.
        markKnown: (word: string, lemmas: readonly string[]) =>
            saveKnownWord(
                dictionaryProvider,
                async () => (await settingsProvider.activeProfile())?.name,
                word,
                lemmas,
                (tokens) => playerChannel.tokensWereModified(tokens)
            ),
    };
    const wordCardActionsRef = useRef(wordCardActions);
    wordCardActionsRef.current = wordCardActions;
    const wordCardController = useMemo(
        () =>
            new LivingSubtitleController({
                pause: () => {
                    isPausedDueToHoverRef.current = false; // leaving the subtitle must not resume a captured sentence
                    playerChannel.pause();
                },
                lookup: (request) => wordCardActionsRef.current.lookup(request),
                mine: (state, postMineAction) => wordCardActionsRef.current.mine(state, postMineAction),
                markKnown: (word, lemmas) => wordCardActionsRef.current.markKnown(word, lemmas),
                render: setWordCard,
            }),
        [playerChannel]
    );

    const inferAndExecuteMiningBehavior = useCallback(
        (
            postMineAction: PostMineAction,
            subtitle?: SubtitleModel,
            surroundingSubtitles?: SubtitleModel[],
            cardTextFieldValues?: CardTextFieldValues
        ) => {
            if (!subtitle && !surroundingSubtitles && subtitles.length === 0) {
                toggleSelectMiningInterval(postMineAction, cardTextFieldValues);
            } else {
                if (mineIntervalStartTimestamp !== undefined) {
                    // Edge case: user started manually recording but are now using an "automatic" mining shortcut
                    // Cancel the "recording" operation
                    setAlertDisableAutoHide(false);
                    setAlert((alert) => ({ ...alert, open: false }));
                    setMineIntervalStartTimestamp(undefined);
                }

                if (
                    !subtitle &&
                    !surroundingSubtitles &&
                    !hasCardTextFieldValues(cardTextFieldValues) &&
                    wordCardController.hasWord
                ) {
                    void wordCardController.mine(postMineAction);
                    return;
                }

                void mineCurrentSubtitle(postMineAction, subtitle, surroundingSubtitles, cardTextFieldValues);
            }
        },
        [mineCurrentSubtitle, toggleSelectMiningInterval, mineIntervalStartTimestamp, subtitles, wordCardController]
    );

    useEffect(() => {
        return playerChannel.onCopy(inferAndExecuteMiningBehavior);
    }, [playerChannel, inferAndExecuteMiningBehavior]);

    useEffect(() => {
        return keyBinder.bindAnkiExport(
            (event) => {
                event.preventDefault();
                event.stopPropagation();
                inferAndExecuteMiningBehavior(PostMineAction.showAnkiDialog);
            },
            () => false
        );
    }, [inferAndExecuteMiningBehavior, keyBinder]);

    useEffect(() => {
        return miningContext.onEvent('stopped-mining', () => {
            switch (miscSettings.postMiningPlaybackState) {
                case PostMinePlayback.play:
                    playerChannel.play();
                    break;
                case PostMinePlayback.pause:
                    playerChannel.pause();
                    break;
                case PostMinePlayback.remember:
                    if (wasPlayingOnAnkiDialogRequest) {
                        playerChannel.play();
                    }
                    break;
            }
        });
    }, [miningContext, wasPlayingOnAnkiDialogRequest, miscSettings, playerChannel]);

    useEffect(() => {
        return keyBinder.bindUpdateLastCard(
            (event) => {
                event.preventDefault();
                event.stopPropagation();
                inferAndExecuteMiningBehavior(PostMineAction.updateLastCard);
            },
            () => false
        );
    }, [inferAndExecuteMiningBehavior, keyBinder]);

    useEffect(() => {
        return keyBinder.bindExportCard(
            (event) => {
                event.preventDefault();
                event.stopPropagation();
                inferAndExecuteMiningBehavior(PostMineAction.exportCard);
            },
            () => false
        );
    }, [inferAndExecuteMiningBehavior, keyBinder]);

    useEffect(() => {
        return keyBinder.bindTakeScreenshot(
            (event) => {
                event.preventDefault();

                if (ankiDialogOpen) {
                    onAnkiDialogRewind();
                } else if (lastMinedRecord) {
                    const video = videoRef.current;
                    const currentTimestamp = video?.paused ? video.currentTime * 1000 : clock.time({ maxMs: lengthMs });
                    void mineSubtitle(
                        PostMineAction.showAnkiDialog,
                        lastMinedRecord.videoFileUrl,
                        lastMinedRecord.videoFileName,
                        lastMinedRecord.selectedAudioTrack,
                        lastMinedRecord.playbackRate,
                        lastMinedRecord.subtitle,
                        lastMinedRecord.surroundingSubtitles,
                        {},
                        currentTimestamp,
                        lastMinedRecord.convertedAudio
                    );
                }
            },
            () => false
        );
    }, [clock, lengthMs, keyBinder, lastMinedRecord, mineSubtitle, popOut, ankiDialogOpen, onAnkiDialogRewind]);

    useEffect(() => {
        return keyBinder.bindToggleRecording(
            (event) => {
                event.preventDefault();
                toggleSelectMiningInterval(PostMineAction.showAnkiDialog);
            },
            () => false
        );
    }, [keyBinder, toggleSelectMiningInterval]);

    useEffect(() => {
        return keyBinder.bindCopy(
            (event) => {
                event.preventDefault();
                inferAndExecuteMiningBehavior(PostMineAction.none);
            },
            () => false,
            () => {
                const extracted = extractSubtitles();

                if (extracted === undefined) {
                    return undefined;
                }

                return extracted.currentSubtitle;
            }
        );
    }, [extractSubtitles, inferAndExecuteMiningBehavior, keyBinder]);

    useEffect(() => {
        return keyBinder.bindPlay(
            (event) => {
                event.preventDefault();

                if (playing()) {
                    playerChannel.pause();
                } else {
                    playerChannel.play();
                }
            },
            () => false
        );
    }, [keyBinder, playerChannel]);

    useEffect(() => {
        return keyBinder.bindAutoPause(
            (event) => {
                event.preventDefault();
                togglePlaybackMode(PlayMode.autoPause);
            },
            () => false
        );
    }, [keyBinder, togglePlaybackMode]);

    useEffect(() => {
        return keyBinder.bindCondensedPlayback(
            (event) => {
                event.preventDefault();
                togglePlaybackMode(PlayMode.condensed);
            },
            () => false
        );
    }, [keyBinder, togglePlaybackMode]);

    useEffect(() => {
        return keyBinder.bindFastForwardPlayback(
            (event) => {
                event.preventDefault();
                togglePlaybackMode(PlayMode.fastForward);
            },
            () => false
        );
    }, [keyBinder, togglePlaybackMode]);

    useEffect(() => {
        return keyBinder.bindToggleRepeat(
            (event) => {
                event.preventDefault();
                togglePlaybackMode(PlayMode.repeat);
            },
            () => false
        );
    }, [keyBinder, togglePlaybackMode]);

    useEffect(() => {
        return keyBinder.bindCycleAutoPauseResumeMode(
            (event) => {
                event.preventDefault();
                const notification = playbackEngineRef.current?.cycleAutoPauseResumeMode();
                if (notification === undefined) return;
                setAlert({
                    open: true,
                    notifications: [
                        {
                            key: notification.key,
                            message: {
                                locKey: notification.locKey,
                                replacements: { value: t(notification.valueLocKey) },
                            },
                            severity: 'info',
                        },
                    ],
                });
            },
            () => subtitles.length === 0
        );
    }, [keyBinder, subtitles.length, t]);

    useEffect(() => {
        return keyBinder.bindToggleSubtitleVisibility(
            (event) => {
                event.preventDefault();
                const notification = playbackEngineRef.current?.toggleSubtitleVisibility();
                if (notification === undefined) return;
                setAlert({
                    open: true,
                    notifications: [
                        {
                            key: notification.key,
                            message: {
                                locKey: notification.locKey,
                                replacements: { value: t(notification.valueLocKey) },
                            },
                            severity: 'info',
                        },
                    ],
                });
            },
            () => subtitles.length === 0
        );
    }, [keyBinder, subtitles.length, t]);

    const handleSubtitlesToggle = useCallback(() => {
        setDisplaySubtitles(!displaySubtitles);
        playbackPreferences.displaySubtitles = !displaySubtitles;
    }, [displaySubtitles, playbackPreferences]);

    const handleFullscreenToggle = useCallback(() => {
        requestFullscreen(!fullscreen);
    }, [fullscreen, requestFullscreen]);

    const handleVolumeChange = useCallback((volume: number) => {
        if (videoRef.current) {
            videoRef.current.volume = volume;
        }
    }, []);

    const handlePopOutToggle = useCallback(() => {
        playerChannel.popOutToggle();
        if (popOut) {
            poppingInRef.current = true;
            window.close();
        }
    }, [playerChannel, popOut]);

    const handlePlayMode = useCallback((targetMode: PlayMode) => togglePlaybackMode(targetMode), [togglePlaybackMode]);

    const handleClose = useCallback(() => {
        playerChannel.close();
        window.close();
    }, [playerChannel]);

    const handleHideSubtitlePlayerToggle = useCallback(() => {
        playerChannel.hideSubtitlePlayerToggle();
    }, [playerChannel]);

    const handleTheaterModeToggle = useCallback(() => {
        playerChannel.appBarToggle();
    }, [playerChannel]);

    const handleSubtitleAlignment = useCallback(
        (alignment: SubtitleAlignment) => {
            let change: Partial<SubtitleSettings> = {};

            for (let track = 0; track < subtitleAlignments.length; ++track) {
                change = {
                    ...change,
                    ...changeForTextSubtitleSetting({ subtitleAlignment: alignment }, subtitleSettings, track),
                };
            }

            const newSubtitleSettings = { ...subtitleSettings, ...change };
            setSubtitleAlignments([alignment]);
            onSettingsChanged(newSubtitleSettings);
            setSubtitleSettings(newSubtitleSettings);
        },
        [onSettingsChanged, subtitleSettings, subtitleAlignments]
    );

    const handleClick = useCallback(() => {
        if (playing()) {
            playerChannel.pause();
        } else {
            playerChannel.play();
        }
    }, [playerChannel]);

    const handleDoubleClick = useCallback(() => handleFullscreenToggle(), [handleFullscreenToggle]);

    useEffect(() => {
        if (isMobile) {
            return;
        }

        const interval = setInterval(() => {
            if (Date.now() - lastMouseMovementTimestamp.current > 300) {
                if (showCursor) {
                    setShowCursor(false);
                }
            } else if (!showCursor) {
                setShowCursor(true);
            }
        }, 100);

        return () => clearInterval(interval);
    }, [showCursor]);

    const handleAlertClosed = useCallback(() => {
        setAlertDisableAutoHide(false);
        setAlert((alert) => ({ ...alert, open: false }));
    }, []);
    const renderDictionaryTracks = useStableDictionaryTracks(playbackSettings.dictionaryTracks);
    const trackStyles = useSubtitleStyles(subtitleSettings, trackCount ?? 1, renderDictionaryTracks, 'video');

    const getSubtitleHtml = useCallback(
        (subtitle: IndexedSubtitleModel) =>
            showingSubtitleHtml(
                subtitle,
                videoRef,
                trackStyles[subtitle.track]?.styleString ?? trackStyles[0]?.styleString ?? '',
                trackStyles[subtitle.track]?.classes ?? trackStyles[0]?.classes ?? '',
                subtitleSettings.imageBasedSubtitleScaleFactor,
                renderDictionaryTracks,
                settings.ankiConnectUrl,
                playbackSettings.subtitleVisibility === SubtitleVisibility.whenDue
            ),
        [
            trackStyles,
            renderDictionaryTracks,
            settings.ankiConnectUrl,
            subtitleSettings.imageBasedSubtitleScaleFactor,
            playbackSettings.subtitleVisibility,
        ]
    );

    const subtitleDomCache = useSubtitleDomCache(subtitles, getSubtitleHtml);

    const handleSwipe = useCallback(
        (direction: Direction) => {
            const subtitle = adjacentSubtitle(
                direction === 'right',
                clock.time({ maxMs: lengthMs }),
                subtitles,
                playbackSettings.seekableTracks
            );
            if (subtitle) {
                playerChannel.currentTime(subtitle.start / 1000);
            }
        },
        [clock, lengthMs, subtitles, playerChannel, playbackSettings.seekableTracks]
    );

    useSwipe({
        onSwipe: handleSwipe,
        distance: 50,
        ms: 500,
    });

    const isPausedDueToHoverRef = useRef<boolean>(undefined);

    const hoveredToken = useMemo(() => new HoveredToken(), []);

    const handleSubtitleMouseOver = useCallback(
        (e: React.MouseEvent) => {
            if (playbackSettings.pauseOnHoverMode !== PauseOnHoverMode.disabled && videoRef.current?.paused === false) {
                playerChannel.pause();
                isPausedDueToHoverRef.current = true;
            }
            hoveredToken.handleMouseOver(e.nativeEvent);
        },
        [hoveredToken, playbackSettings.pauseOnHoverMode, playerChannel]
    );

    const handleSubtitleMouseOut = useCallback(
        (e: React.MouseEvent) => hoveredToken.handleMouseOut(e.nativeEvent),
        [hoveredToken]
    );

    const handleSubtitleClick = useCallback(
        (e: React.MouseEvent) => {
            if (e.button !== 0 || !window.getSelection()?.isCollapsed) return; // keep subtitle text selection working
            const target = e.target;
            if (!(target instanceof Element)) return;
            const element = target.closest<HTMLElement>(`[${ASB_SUBTITLE_INDEX_ATTRIBUTE}]`);
            const index = Number(element?.getAttribute(ASB_SUBTITLE_INDEX_ATTRIBUTE));
            const cue = showSubtitlesRef.current.find((subtitle) => subtitle.index === index);
            if (!element || !cue || !livingSubtitleActionable(cue)) return;
            const word = subtitleWordAt(element, cue.text, target, e.clientX, e.clientY);
            if (!word) return;
            if (wordCard?.target && subtitleKey(wordCard.target.cue) !== subtitleKey(cue)) wordCardController.clear();
            wordCardController.hover({ video: videoFile, cue, surrounding: [cue] });
            void wordCardController.selectWord(word);
        },
        [wordCard?.target, wordCardController, videoFile]
    );

    const handleWordCardAction = useCallback(
        (action: LivingSubtitleAction) => {
            if (typeof action === 'object') {
                wordCardController.applySenseAction(action);
                return;
            }
            if (action === 'mine') void wordCardController.mine();
            else if (action === 'known') void wordCardController.markKnown();
            else if (action === 'retry-definition') wordCardController.retryDefinition();
            else wordCardController.closeWord();
        },
        [wordCardController]
    );

    useEffect(() => {
        if (wordCardController.hasTarget) wordCardController.clear(); // a pending Known belongs to the previous profile
    }, [profile, wordCardController]);

    // A meaning looked up under the previous provider, language or dictionaries must not stay on screen.
    const wordLookupSource = wordLookupSourceOf({
        dictionaryTracks: playbackSettings.dictionaryTracks,
        termDictionaries: settings.termDictionaries,
    });
    useEffect(() => {
        if (wordCardController.hasTarget) wordCardController.closeWord();
    }, [wordLookupSource, wordCardController]);

    // Resuming playback, or the sentence leaving the screen, dismisses the card.
    useEffect(() => {
        if (!video) return;
        const clear = () => wordCardController.hasTarget && wordCardController.clear();
        video.addEventListener('play', clear);
        video.addEventListener('seeking', clear);
        return () => {
            video.removeEventListener('play', clear);
            video.removeEventListener('seeking', clear);
        };
    }, [video, wordCardController]);
    useEffect(
        () =>
            wordCardController.reconcile((target) => {
                if (target.video !== videoFile || !displaySubtitles) return undefined;
                const cue = showSubtitles.find((subtitle) => subtitleKey(subtitle) === subtitleKey(target.cue));
                return cue && { ...target, cue, surrounding: [cue] };
            }),
        [displaySubtitles, showSubtitles, videoFile, wordCardController]
    );

    const wordCardWord = wordCard?.word;
    useEffect(() => {
        if (!wordCardWord) return;
        const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && wordCardController.closeWord();
        document.addEventListener('keydown', closeOnEscape);
        return () => document.removeEventListener('keydown', closeOnEscape);
    }, [wordCardWord, wordCardController]);

    const wordCardCue = wordCard?.target?.cue;
    useEffect(() => {
        const element = containerRef.current?.querySelector<HTMLElement>(
            `[${ASB_SUBTITLE_INDEX_ATTRIBUTE}="${wordCardCue?.index}"]`
        );
        if (!wordCardCue || !wordCardWord || !element || !globalThis.CSS?.highlights) return;
        const ranges = subtitleWordRanges(element, wordCardCue.text, wordCardWord);
        CSS.highlights.set('asbplayer-living-subtitle-word', new Highlight(...ranges));
        return () => void CSS.highlights.delete('asbplayer-living-subtitle-word');
    }, [wordCardCue, wordCardWord]);

    useEffect(() => {
        return keyBinder.bindMarkHoveredToken(
            (event, tokenStatus) => {
                const res = hoveredToken.parse();
                if (!res) return;
                void ensureStoragePersisted();
                event.preventDefault();
                event.stopImmediatePropagation();
                playerChannel.saveTokenLocal(res.track, res.token, tokenStatus, [], ApplyStrategy.ADD);
            },
            () => false
        );
    }, [hoveredToken, keyBinder, playerChannel]);

    useEffect(() => {
        return keyBinder.bindToggleHoveredTokenIgnored(
            (event) => {
                const res = hoveredToken.parse();
                if (!res) return;
                void ensureStoragePersisted();
                event.preventDefault();
                event.stopImmediatePropagation();
                playerChannel.saveTokenLocal(res.track, res.token, null, [TokenState.IGNORED], ApplyStrategy.TOGGLE);
            },
            () => false
        );
    }, [hoveredToken, keyBinder, playerChannel]);

    const inBetweenMobileOverlayAndBottomSubtitles = (e: React.MouseEvent<HTMLVideoElement>) => {
        if (!mobileOverlayRef.current || !bottomSubtitleContainerRef.current || !videoRef.current) {
            return;
        }

        const mobileOverlayRect = mobileOverlayRef.current.getBoundingClientRect();
        const subtitleContainerRect = bottomSubtitleContainerRef.current.getBoundingClientRect();
        const videoRect = videoRef.current.getBoundingClientRect();
        const bottom = videoRect.height + videoRect.y;
        const top = subtitleContainerRect.y;
        const left = Math.min(subtitleContainerRect.x, mobileOverlayRect.x);
        const right = Math.max(
            subtitleContainerRect.x + subtitleContainerRect.width,
            mobileOverlayRect.x + mobileOverlayRect.width
        );
        return e.clientY <= bottom && e.clientY >= top && e.clientX >= left && e.clientX <= right;
    };

    const handleVideoMouseOver = useCallback(
        (e: React.MouseEvent<HTMLVideoElement>) => {
            if (
                playbackSettings.pauseOnHoverMode === PauseOnHoverMode.inAndOut &&
                isPausedDueToHoverRef.current &&
                !inBetweenMobileOverlayAndBottomSubtitles(e)
            ) {
                playerChannel.play();
                isPausedDueToHoverRef.current = false;
            }
        },
        [playbackSettings.pauseOnHoverMode, playerChannel]
    );

    const { lastControlType, setLastControlType } = useLastScrollableControlType({
        isMobile,
        fetchLastControlType,
        saveLastControlType,
    });

    // If the video player is taking up the entire screen, then the subtitle player isn't showing
    // This code assumes some behavior in Player, namely that the subtitle player is automatically hidden
    // (and therefore the VideoPlayer takes up all the space) when there isn't enough room for the subtitle player
    // to be displayed.
    const notEnoughRoomForSubtitlePlayer =
        !subtitlePlayerHidden &&
        parent?.document?.body !== undefined &&
        parent.document.body.clientWidth === document.body.clientWidth;

    const elementForSubtitle = (subtitle: IndexedSubtitleModel, visible: boolean) => (
        <CachedShowingSubtitle
            key={subtitleKey(subtitle)}
            subtitle={subtitle}
            visible={visible}
            domCache={subtitleDomCache}
            renderHtml={getSubtitleHtml}
            onMouseOver={handleSubtitleMouseOver}
            onMouseOut={handleSubtitleMouseOut}
            onClick={handleSubtitleClick}
        />
    );

    const subtitleAlignmentForTrack = (track: number) => subtitleAlignments[track] ?? subtitleAlignments[0];
    const subtitleElementsWithAlignment = (alignment: SubtitleAlignment) => {
        const showing = showSubtitles.filter((subtitle) => subtitleAlignmentForTrack(subtitle.track) === alignment);
        const invisible = invisibleSubtitles.filter(
            (subtitle) => subtitleAlignmentForTrack(subtitle.track) === alignment
        );
        return mapSubtitlesForDisplay(showing, invisible, elementForSubtitle);
    };
    const wordCardAlignment = wordCard?.word && subtitleAlignmentForTrack(wordCard.target!.cue.track);
    const wordCardElement = wordCard?.word && (
        <div key="word-card" style={{ pointerEvents: 'auto', width: 'fit-content', margin: '4px auto' }}>
            <LivingSubtitleCard
                word={wordCard.word.text}
                definition={wordCard.definition}
                mining={wordCard.mining}
                known={wordCard.known}
                showDictionaryDetails={settings.showDictionaryDetails}
                onAction={handleWordCardAction}
            />
        </div>
    );
    const topSubtitleElements = displaySubtitles ? subtitleElementsWithAlignment('top') : [];
    const bottomSubtitleElements = displaySubtitles ? subtitleElementsWithAlignment('bottom') : [];
    const mobileOverlayModel = () => {
        if (!isMobile || (playing() && mineIntervalStartTimestamp === undefined)) {
            return undefined;
        }

        const timestamp = clock.time({ maxMs: lengthMs });

        return {
            offset,
            playbackRate: videoRef.current?.playbackRate ?? 1,
            emptySubtitleTrack: subtitles.length === 0,
            recordingEnabled: true,
            recording: mineIntervalStartTimestamp !== undefined,
            previousSubtitleTimestamp:
                adjacentSubtitle(false, timestamp, subtitles, playbackSettings.seekableTracks)?.originalStart ??
                undefined,
            nextSubtitleTimestamp:
                adjacentSubtitle(true, timestamp, subtitles, playbackSettings.seekableTracks)?.originalStart ??
                undefined,
            currentTimestamp: timestamp,
            postMineAction: settings.clickToMineDefaultAction,
            subtitleDisplaying: showSubtitles.length > 0,
            subtitlesAreVisible: displaySubtitles,
            playModes: Array.from(playModes),
            themeType: settings.themeType,
        };
    };
    const baseBottomSubtitleOffset = !playing() && isMobile ? overlayContainerHeight : 0;
    const alertAnchor = subtitleAlignments[0] === 'top' ? 'bottom' : 'top';
    const playbackAlert = (
        <Alert
            inline
            open={alert.open}
            disableAutoHide={alertDisableAutoHide}
            onClose={handleAlertClosed}
            notifications={alert.notifications}
            useAppLogo={false}
        />
    );
    const resumePlaybackPrompt = useMemo(
        () => (
            <>
                {t('info.resumePlaybackPrompt', {
                    time: timeDurationDisplay(pendingPlaybackPosition ?? 0, pendingPlaybackPosition ?? 0, false),
                })}
                <Button
                    size="small"
                    color="inherit"
                    style={{ pointerEvents: 'auto', marginLeft: 12 }}
                    onClick={() => void playbackEngineRef.current?.resumePlaybackPosition()}
                >
                    {t('info.resumePlaybackButton')}
                </Button>
            </>
        ),
        [pendingPlaybackPosition, t]
    );

    if (!playerChannelSubscribed || lastControlType === undefined) {
        return null;
    }

    return (
        <div
            ref={containerRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            className={`${classes.root} ${ASB_TOKEN_CONTAINER_CLASS}`}
            tabIndex={-1}
        >
            <AlertStack anchor="bottom">
                <Alert
                    inline
                    open={resumePlaybackSnackbar.open}
                    onClose={resumePlaybackSnackbar.close}
                    onMouseEnter={resumePlaybackSnackbar.onMouseEnter}
                    onMouseLeave={resumePlaybackSnackbar.onMouseLeave}
                    autoHideDuration={0}
                    disableAutoHide={true}
                    useAppLogo={false}
                    severity="info"
                >
                    {resumePlaybackPrompt}
                </Alert>
                {alertAnchor === 'bottom' && playbackAlert}
            </AlertStack>
            <AlertStack anchor="top">
                {alertAnchor === 'top' && playbackAlert}
                {videoLoadNotifications.conversion && (
                    <MuiAlert severity="info">
                        {t('info.audioConversionStarted', {
                            codec: convertedAudio.codecName,
                        })}
                    </MuiAlert>
                )}
                {videoLoadNotifications.loading && <MuiAlert severity="info">{t('info.videoLoadingDelayed')}</MuiAlert>}
            </AlertStack>
            <MobileVideoOverlay
                ref={mobileOverlayRef}
                model={mobileOverlayModel()}
                className={classes.mobileOverlay}
                anchor="bottom"
                tooltipsEnabled={true}
                initialControlType={lastControlType}
                flexDirection="column"
                onScrollToControlType={setLastControlType}
                onMineSubtitle={() => inferAndExecuteMiningBehavior(settings.clickToMineDefaultAction)}
                onOffset={handleOffsetChange}
                onPlaybackRate={handlePlaybackRateChange}
                recipes={supportsDictionaryPlayback ? miscSettings.recipes : undefined}
                activeRecipeId={miscSettings.activeRecipeId}
                onRecipeSelected={(activeRecipeId) => onSettingsChanged({ activeRecipeId })}
                onPlayModeSelected={handlePlayMode}
                onSeek={handleSeekByTimestamp}
                onToggleSubtitles={handleSubtitlesToggle}
            />
            <video
                preload="auto"
                controls={false}
                onClick={handleClick}
                onDoubleClick={handleDoubleClick}
                className={showCursor ? classes.video : `${classes.cursorHidden} ${classes.video}`}
                ref={videoRefCallback}
                src={videoFile}
                onMouseOver={handleVideoMouseOver}
            />
            {/* this audio replaces the video's own audio track when the browser can't decode it */}
            {convertedAudioInUse && <audio preload="auto" style={{ display: 'none' }} ref={externalAudioRefCallback} />}
            {/* Optional blur mask overlay; constrained to the video bounds within the player container */}
            {blurOverlayVisible && <BlurOverlay anchorRef={containerRef} containerRef={videoRef} />}
            {/* this video is for getting the seek preview below */}
            {miscSettings.thumbnailPreview && (
                <video
                    src={videoFile}
                    muted
                    preload="none"
                    autoPlay={false}
                    style={{ position: 'absolute', left: '-9999px' }}
                    ref={(node) => {
                        hiddenVideoRef.current = node;
                        if (node) {
                            setHiddenVideoReady(true);
                        }
                    }}
                />
            )}
            {topSubtitleElements.length > 0 && (
                <SubtitleContainer
                    alignment={'top'}
                    subtitleSettings={subtitleSettings}
                    baseOffset={0}
                    subtitleZIndex={settings.subtitleAboveThumbnail}
                >
                    {topSubtitleElements}
                    {wordCardAlignment === 'top' && wordCardElement}
                </SubtitleContainer>
            )}
            {bottomSubtitleElements.length > 0 && (
                <SubtitleContainer
                    ref={bottomSubtitleContainerRef}
                    alignment={'bottom'}
                    subtitleSettings={subtitleSettings}
                    baseOffset={baseBottomSubtitleOffset}
                    subtitleZIndex={settings.subtitleAboveThumbnail}
                >
                    {wordCardAlignment === 'bottom' && wordCardElement}
                    {bottomSubtitleElements}
                </SubtitleContainer>
            )}
            <Controls
                videoWidth={videoWidth}
                videoHeight={videoHeight}
                mousePositionRef={mousePositionRef}
                clock={clock}
                length={lengthMs}
                bufferedMs={convertedAudio.state === 'transcoding' ? (audioSeekableRange?.end ?? 0) : undefined}
                audioTracks={convertedAudio.tracks ?? audioTracks}
                selectedAudioTrack={convertedAudio.tracks ? convertedAudio.selectedTrack : selectedAudioTrack}
                subtitlesToggle={subtitles && subtitles.length > 0}
                subtitlesEnabled={displaySubtitles}
                offsetEnabled={true}
                offset={offset}
                playbackRate={videoRef.current?.playbackRate ?? 1}
                playbackRateEnabled={true}
                fullscreenEnabled={true}
                fullscreen={fullscreen}
                closeEnabled={!popOut}
                popOut={popOut}
                volumeEnabled={true}
                popOutEnabled={!isMobile}
                playModeEnabled={subtitles && subtitles.length > 0}
                playModes={playModes}
                previewEnabled={settings.thumbnailPreview}
                hideSubtitlePlayerToggleEnabled={
                    subtitles?.length > 0 && !popOut && !fullscreen && !notEnoughRoomForSubtitlePlayer
                }
                subtitlePlayerHidden={subtitlePlayerHidden}
                onPlay={handlePlay}
                onPause={handlePause}
                onSeek={handleSeek}
                onSeekPreview={handleSeekPreview}
                onAudioTrackSelected={handleAudioTrackSelected}
                onSubtitlesToggle={handleSubtitlesToggle}
                onFullscreenToggle={handleFullscreenToggle}
                onVolumeChange={handleVolumeChange}
                onOffsetChange={handleOffsetChange}
                onPlaybackRateChange={handlePlaybackRateChange}
                onPopOutToggle={handlePopOutToggle}
                recipes={supportsDictionaryPlayback ? miscSettings.recipes : undefined}
                activeRecipeId={miscSettings.activeRecipeId}
                onRecipeSelect={(activeRecipeId) => onSettingsChanged({ activeRecipeId })}
                onPlayMode={handlePlayMode}
                onClose={handleClose}
                onHideSubtitlePlayerToggle={handleHideSubtitlePlayerToggle}
                playbackPreferences={playbackPreferences}
                showOnMouseMovement={false}
                theaterModeToggleEnabled={!popOut && !fullscreen}
                theaterModeEnabled={appBarHidden}
                onTheaterModeToggle={handleTheaterModeToggle}
                subtitleAlignment={subtitleAlignments[0]}
                subtitleAlignmentEnabled={subtitleAlignments.length === 1}
                onSubtitleAlignment={handleSubtitleAlignment}
                hideToolbar={isMobile}
                onLoadFiles={popOut ? undefined : handleLoadFiles}
                onLoadSubtitles={popOut ? undefined : handleLoadSubtitles}
                blurOverlayEnabled={blurOverlayVisible}
                onBlurOverlayToggle={handleBlurOverlayToggle}
                timestampPreviewEnabled={!isMobile}
            />
        </div>
    );
}
