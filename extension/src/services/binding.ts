import {
    displaySubtitleSnapshot,
    SubtitleStream,
    subtitleSourceNames,
    resolveSubtitleReference,
    sameSubtitleText,
} from '@project/common/subtitle-reader/subtitle-stream';
import type { SubtitleSourceState, SubtitleSourceUpdate } from '@project/common/subtitle-reader/subtitle-stream';
import PlaybackEngine, {
    formatRecipeNotification,
    formatRecipeSettingLockedNotification,
} from '@project/common/playback/playback-engine';
import {
    adjacentSubtitle,
    buildSubtitleTracks,
    clampMediaTimestamp,
    errorMessageFromVideo,
    expandToSentence,
    extractText,
    seekWithNudge,
    sourceString,
    subtitleTimestampWithDelay,
    surroundingSubtitlesAroundInterval,
    timeDurationDisplay,
} from '@project/common/util';
import {
    formatPlaybackModeNotifications,
    playbackModeNotificationJoin,
} from '@project/common/playback/controllers/playback-mode-controller';
import type {
    PlaybackModeNotificationFormatOptions,
    PlayModeTransition,
} from '@project/common/playback/controllers/playback-mode-controller';
import type { SubtitleOffsetOptions } from '@project/common/playback/playback-engine';

import type { RecipeShortcut } from '@project/common/key-binder/key-binder';

import { asbError, asbTrace, asbWarn } from '@project/common/util/log';
import {
    cropAndResize,
    resizeCanvas,
    trimBlackBarsFromCanvas,
    PostMineAction,
    PostMinePlayback,
    StartRecordingErrorCode,
    StopRecordingErrorCode,
    VideoDataUiOpenReason,
} from '@project/common';
import type {
    SubtitleSourceMessage,
    SubtitleSourceToVideoMessage,
    AckMessage,
    AnkiUiSavedState,
    AudioBase64Message,
    CapturePreviewScreenshotMessage,
    CapturePreviewScreenshotResponse,
    PreviewScreenshotOverlayMessage,
    StopPreviewTabCaptureMessage,
    CaptureStreamingFrameResult,
    CardExportedMessage,
    CardModel,
    CardSavedMessage,
    CardUpdatedMessage,
    CopySubtitleMessage,
    CurrentTimeFromVideoMessage,
    CurrentTimeToVideoMessage,
    EncodeMp3InServiceWorkerMessage,
    ExtensionSyncMessage,
    LoadableSubtitleTrack,
    ImageCaptureParams,
    NotificationDialogMessage,
    OffsetFromVideoMessage,
    NotifyErrorMessage,
    OffsetToVideoMessage,
    PauseFromVideoMessage,
    PrepareAnimatedWebpRecordingMessage,
    PrepareAnimatedWebpRecordingResponse,
    PlaybackState,
    PlaybackStateFromVideoMessage,
    PlaybackRateFromVideoMessage,
    PlaybackRateToVideoMessage,
    PlayFromVideoMessage,
    PlayMode,
    PlayModeMessage,
    PlayModesMessage,
    ReadyFromVideoMessage,
    InitToVideoMessage,
    ReadyStateFromVideoMessage,
    RecordMediaAndForwardSubtitleMessage,
    RequestingActiveTabPermissionMessage,
    RerecordMediaMessage,
    ScreenshotTakenMessage,
    ReleaseFrameStripMessage,
    SettingsUpdatedMessage,
    ShowAnkiUiAfterRerecordMessage,
    ShowAnkiUiMessage,
    ShowCardSelectUiMessage,
    StartRecordingAudioViaCaptureStreamMessage,
    StartRecordingAudioWithTimeoutViaCaptureStreamMessage,
    StartRecordingMediaMessage,
    StartRecordingResponse,
    StopRecordingAudioMessage,
    StopRecordingMediaMessage,
    StopRecordingResponse,
    SubtitleModel,
    SubtitlesToVideoMessage,
    SubtitlesUpdatedFromVideoMessage,
    TakeScreenshotFromExtensionMessage,
    VideoDisappearedMessage,
    VideoHeartbeatMessage,
    VideoToExtensionCommand,
    IndexedSubtitleModel,
    SaveTokenLocalMessage,
    DictionaryBuildAnkiCacheStateMessage,
    DictionaryBuildWaniKaniCacheStateMessage,
} from '@project/common';

import {
    effectiveSettings,
    recipeIdForShortcut,
    calculateSeekableTracksValue,
    extractAnkiSettings,
    PauseOnHoverMode,
    SettingsProvider,
    SubtitleListPreference,
    SubtitleVisibility,
    isSaveOnlySettings,
} from '@project/common/settings';
import type { AsbplayerSettings, SeekableTracks, StreamingMediaFragmentFormatSetting } from '@project/common/settings';

import { SubtitleReader } from '@project/common/subtitle-reader';

import AnkiUiController from '@project/extension/src/controllers/anki-ui-controller';
import LivingSubtitleHost from '@/controllers/living-subtitle-host';
import { Yomitan } from '@project/common/yomitan';
import {
    createWordLookup,
    wordCardFieldValues,
    wordLookupContext,
    wordLookupSourceOf,
} from '@project/common/living-subtitle/living-subtitle-controller';
import { saveKnownWord } from '@project/common/living-subtitle/known-word';
import { backgroundTermDictionaries } from '@/services/background-term-dictionaries';
import type {
    LivingSubtitleMineOutcome,
    LivingSubtitleState,
} from '@project/common/living-subtitle/living-subtitle-controller';
import ControlsController from '@project/extension/src/controllers/controls-controller';
import DragController from '@project/extension/src/controllers/drag-controller';
import { MobileGestureController } from '@project/extension/src/controllers/mobile-gesture-controller';
import { MobileVideoOverlayController } from '@project/extension/src/controllers/mobile-video-overlay-controller';
import NotificationController from '@project/extension/src/controllers/notification-controller';
import SubtitleController, { VideoFetcher } from '@project/extension/src/controllers/subtitle-controller';
import BulkExportController from '@project/extension/src/controllers/bulk-export-controller';
import VideoDataSyncController from '@project/extension/src/controllers/video-data-sync-controller';
import AudioRecorder, { TimedRecordingInProgressError } from '@project/extension/src/services/audio-recorder';
import { isMobile } from '@project/common/device-detection/mobile';
import { OffsetAnchor } from '@project/extension/src/services/element-overlay';
import { ExtensionSettingsStorage } from '@project/extension/src/services/extension-settings-storage';
import { i18nInit } from '@project/extension/src/services/i18n';
import i18n from 'i18next';
import KeyBindings from '@project/extension/src/services/key-bindings';
import { shouldShowUpdateAlert } from '@project/extension/src/services/update-alert';
import { bufferToBase64 } from '@project/common/base64';
import { pgsParserWorkerFactory } from '@project/extension/src/services/pgs-parser-worker-factory';
import { DictionaryProvider } from '@project/common/dictionary-db/dictionary-provider';
import { ExtensionDictionaryStorage } from '@project/extension/src/services/extension-dictionary-storage';
import { HoveredToken } from '@project/common/annotations';
import { v4 as uuidv4 } from 'uuid';
import { debounced } from '@project/extension/src/services/debounced';

import { videoOverlayParent } from '@project/extension/src/services/video-overlay-parent';
import VideoFrameTimingDriver from '@project/common/playback/media/video-frame-timing-driver';
import InterpolatedContentClock from '@project/extension/src/services/interpolated-content-clock';
import { mediaSourceIdentity, mediaSourceUrl } from '@project/extension/src/pages/util';
import {
    mainSubtitleOffsetIdentity,
    subtitleOffsetKey,
    subtitleOffsetPageIdentity,
    subtitleOffsetTitleIdentity,
} from '@project/common/playback/subtitle-offset-storage';
import { isFirefoxBuild } from '@project/extension/src/services/build-flags';

let netflix = false;
document.addEventListener('asbplayer-netflix-enabled', (e) => {
    netflix = (e as CustomEvent).detail;
});
document.dispatchEvent(new CustomEvent('asbplayer-query-netflix'));

const youtube = /(m|www)\.youtube\.com/.test(window.location.host);
const disneyPlus = /www\.disneyplus\..+/.test(window.location.host);
const crunchyroll = /(www\.)?crunchyroll\.com/.test(window.location.host);
const isHboMax = /(^|\.)(hbo)?max\.com$/.test(window.location.hostname);

interface DisneyPlaybackEventDetail {
    readonly timestampMs: number;
    readonly advancing?: boolean;
    readonly requestId?: string;
}

interface DisneyPendingSeek {
    readonly requestId: string;
    readonly resolve: () => void;
}

const disneyPlusSeekTimeoutMs = 10_000;
const streamingImagePreviewRadiusMs = 5_000;
const recordedFrameStripFps = 10;
const streamingPreviewSeekTimeoutMs = 4_000;
const streamingPreviewRestoreSeekTimeoutMs = 3_000;
const streamingPreviewPaintTimeoutMs = 500;
const streamingPreviewSeekToleranceSeconds = 0.08;

export interface StreamingPreviewBounds {
    readonly minTimestampMs: number;
    readonly maxTimestampMs: number;
    readonly initialTimestampMs: number;
}

export interface StreamingPreviewCaptureRequest {
    readonly timestampMs: number;
    readonly expectedVideoSrc: string;
    readonly expectedMediaGeneration: number;
    readonly minTimestampMs: number;
    readonly maxTimestampMs: number;
    readonly isStillValid: () => boolean;
    readonly suppressOverlay: (hidden: boolean) => void;
    readonly dockedSessionId?: string;
    readonly holdPosition?: boolean;
}

enum RecordingState {
    requested,
    started,
    notRecording,
}

const startAudioRecordingErrorResponse: (e: any) => StartRecordingResponse = (e: any) => {
    let errorCode: StartRecordingErrorCode;

    if (e.name === 'NS_ERROR_FAILURE') {
        errorCode = StartRecordingErrorCode.drmProtected;
    } else {
        asbError('recording/audio', e);
        errorCode = StartRecordingErrorCode.other;
    }

    const errorResponse: StartRecordingResponse = {
        started: false,
        error: { code: errorCode, message: e.message },
    };
    return errorResponse;
};

export interface BindingOptions {
    readonly hasPageScript: boolean;
    readonly frameId?: string;
    readonly videoSrcChangesIndicateNewVideo: boolean;
    readonly durationChangesIndicateNewVideo?: boolean;
}

const subtitleParsingSettingsKeys = [
    'subtitleRegexFilter',
    'subtitleRegexFilterTextReplacement',
    'subtitleHtml',
    'convertNetflixRuby',
] as const;

type SubtitleParsingSettings = Pick<AsbplayerSettings, (typeof subtitleParsingSettingsKeys)[number]>;

interface SubtitleSource {
    readonly tracks: LoadableSubtitleTrack[];
    settings: SubtitleParsingSettings;
    offset: number;
}

interface PendingLivingSubtitleMine {
    readonly postMineAction: PostMineAction;
    readonly subtitle: SubtitleModel;
    resolve: (outcome: LivingSubtitleMineOutcome) => void;
    reject: (error: Error) => void;
    suspendTimeout: () => void;
}

interface MineAwaitingCaptureAccess {
    readonly message: CopySubtitleMessage;
    readonly exactText: boolean;
    stage: 'starting' | 'permission-requested' | 'permission-granted';
}

interface CapturePermissionPrompt {
    readonly requestId: string;
    readonly ready: Promise<void>;
    readonly onClose: () => void;
    readonly wordMine?: PendingLivingSubtitleMine;
}

export default class Binding {
    private readonly subtitleStream = new SubtitleStream();

    private readonly _fallbackVideoSrc = uuidv4();
    private _screenshotCaptureId?: string;

    subscribed: boolean = false;

    ankiUiSavedState?: AnkiUiSavedState;
    alwaysPlayOnSubtitleRepeat: boolean;

    private _synced: boolean;
    private _syncedTimestamp?: number;
    private _lastSyncedLocation?: string;
    private _lastLoadedMetadataMediaIdentity: unknown;
    private _mediaGeneration = 0;
    private _lastMediaIdentity: unknown;
    private _lastPreviewDuration = NaN;
    private readonly _videoSrcChangesIndicateNewVideo: boolean;
    private readonly _durationChangesIndicateNewVideo: boolean;
    private _offsetKeyDuration?: number;

    private _recordingState: RecordingState = RecordingState.notRecording;
    private _mineAwaitingCaptureAccess?: MineAwaitingCaptureAccess;
    private _capturePermissionPrompt?: CapturePermissionPrompt;
    private _showedCapturePermissionNotice = false;
    private _tabNeedsCapturePermission = !isFirefoxBuild;
    recordingPostMineAction?: PostMineAction;
    wasPlayingBeforeRecordingMedia?: boolean;
    postMinePlayback: PostMinePlayback = PostMinePlayback.remember;
    seekableTracks: SeekableTracks = calculateSeekableTracksValue([0]);
    private recordingMediaStartedTimestamp?: number;
    private recordingMediaWithScreenshot: boolean;
    private pausedDueToHover = false;
    /** Desktop only: hover-driven sentence actions make no sense on touch devices. */
    readonly livingSubtitleHost?: LivingSubtitleHost;
    private pendingLivingSubtitleMine?: PendingLivingSubtitleMine;
    private readonly lookupWord = createWordLookup(
        (track) => new Yomitan(track, new VideoFetcher(() => this._registeredVideoSrc))
    );
    private _wordLookupSource?: string;
    private _seekDurationMs = 3000;
    private _speedChangeStep = 0.1;
    private _lastProfile?: string;
    private _subtitleSource?: SubtitleSource;
    private _subtitleRefreshId = 0;
    private recipeSelectionQueue: Promise<void> = Promise.resolve();
    private _previewCaptureInFlight?: Promise<void>;
    private _dockedPreviewPosition?: {
        id: string;
        timeSeconds: number;
        mediaGeneration: number;
        interrupted: () => boolean;
        dispose: () => void;
        lastCapture?: { requestedTimestampMs: number; frame: Extract<CaptureStreamingFrameResult, { ok: true }> };
    };
    private _previewSeekTargetMs?: number;
    private _pauseRequests = 0;
    private _previewScreenshotOverlay?: {
        readonly requestId: string;
        prepare(): Promise<boolean>;
        restore(): void;
    };

    readonly video: HTMLMediaElement;
    readonly hasPageScript: boolean;
    readonly subtitleController: SubtitleController;
    readonly videoDataSyncController: VideoDataSyncController;
    readonly controlsController: ControlsController;
    readonly dragController: DragController;
    readonly ankiUiController: AnkiUiController;
    readonly notificationController: NotificationController;
    readonly mobileVideoOverlayController: MobileVideoOverlayController;
    readonly mobileGestureController: MobileGestureController;
    readonly keyBindings: KeyBindings;
    readonly dictionary: DictionaryProvider;
    readonly settings: SettingsProvider;
    private readonly _audioRecorder = new AudioRecorder();
    readonly bulkExportController: BulkExportController;

    private copyToClipboardOnMine: boolean;
    private alwaysUseSubtitleForSentence: boolean;
    private clickToMineDefaultAction: PostMineAction;
    private includeDutchArticleInAnkiWord = false;
    private takeScreenshot: boolean;
    private cleanScreenshot: boolean;
    private cropScreenshot = true;
    private audioPaddingStart: number;
    private audioPaddingEnd: number;
    private mediaFragmentFormat: StreamingMediaFragmentFormatSetting;
    private maxImageWidth: number;
    private maxImageHeight: number;
    private trimBlackBars = false;
    private imageDelay = 0;
    private pauseOnHoverMode: PauseOnHoverMode = PauseOnHoverMode.disabled;
    private _disablePauseOnHover: boolean;
    hoveredToken: HoveredToken;
    recordMedia: boolean;

    private seekedListener?: EventListener;
    private recordingPauseListener?: EventListener;
    private videoChangeListener?: EventListener;
    private durationChangeListener?: EventListener;
    private previewMediaLifecycleListener?: EventListener;
    private previewDurationChangeListener?: EventListener;
    private _lastEpisodeDuration = NaN;
    private canPlayListener?: EventListener;
    private mouseMoveListener?: (event: MouseEvent) => void;
    private listener?: (
        message: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => void;
    private heartbeatInterval?: ReturnType<typeof setInterval>;
    private playbackEngine: PlaybackEngine<IndexedSubtitleModel>;
    private _registeredVideoSrc: string;

    private disneyPlusTimeListener?: EventListener;
    private disneyPlusSeekStartedListener?: EventListener;
    private disneyPlusSeekedListener?: EventListener;
    private disneyPlusSeekCancelledListener?: EventListener;
    private netflixSeekCancelledListener?: EventListener;
    private readonly disneyPlusClock = new InterpolatedContentClock();
    private readonly disneyPlusPendingSeeks = new Map<string, DisneyPendingSeek>();

    // In the case of firefox, we need to avoid capturing the audio stream more than once,
    // so we keep a reference to the first one we capture here.
    private audioStream?: MediaStream;
    private audioContext?: AudioContext;
    private audioVolumeChangeListener?: () => void;
    private currentAudioRecordingRequestId?: string;
    private unsubscribeStatisticsSeek?: () => void;
    private unsubscribeStatisticsSubtitleMine?: () => void;

    private readonly frameId?: string;

    constructor(video: HTMLMediaElement, options: BindingOptions) {
        this.video = video;
        this._registeredVideoSrc = video.src || this._fallbackVideoSrc;
        this._lastLoadedMetadataMediaIdentity = mediaSourceIdentity(video);
        this._lastMediaIdentity = this._lastLoadedMetadataMediaIdentity;
        if (Number.isFinite(video.duration) && video.duration > 0) {
            this._lastPreviewDuration = video.duration;
        }
        this.hasPageScript = options.hasPageScript;
        this._videoSrcChangesIndicateNewVideo = options.videoSrcChangesIndicateNewVideo;
        this._durationChangesIndicateNewVideo = options.durationChangesIndicateNewVideo ?? false;
        this.dictionary = new DictionaryProvider(new ExtensionDictionaryStorage());
        this.settings = new SettingsProvider(new ExtensionSettingsStorage());
        this.subtitleController = new SubtitleController(this, this.dictionary, this.settings);
        this.playbackEngine = this._createPlaybackEngine();
        this.videoDataSyncController = new VideoDataSyncController(this, this.settings);
        this.controlsController = new ControlsController(video);
        this.dragController = new DragController(video);
        this.keyBindings = new KeyBindings();
        this.ankiUiController = new AnkiUiController();
        this.notificationController = new NotificationController(this);
        this.mobileVideoOverlayController = new MobileVideoOverlayController(this, OffsetAnchor.top);
        this.subtitleController.onOffsetChange = (offset) => {
            if (this._subtitleSource !== undefined) this._subtitleSource.offset = offset;
            this.subtitlesChanged();
            return this.mobileVideoOverlayController.updateModel();
        };
        this.mobileGestureController = new MobileGestureController(this);
        this.bulkExportController = new BulkExportController(this);
        if (!isMobile) this.livingSubtitleHost = this._createLivingSubtitleHost();
        this._disablePauseOnHover = false;
        this.hoveredToken = new HoveredToken();
        this.recordMedia = true;
        this.takeScreenshot = true;
        this.cleanScreenshot = true;
        this.clickToMineDefaultAction = PostMineAction.showAnkiDialog;
        this.audioPaddingStart = 0;
        this.audioPaddingEnd = 500;
        this.mediaFragmentFormat = 'jpeg';
        this.maxImageWidth = 0;
        this.maxImageHeight = 0;
        this.copyToClipboardOnMine = false;
        this.alwaysUseSubtitleForSentence = false;
        this.alwaysPlayOnSubtitleRepeat = true;
        this.postMinePlayback = PostMinePlayback.remember;
        this._synced = false;
        this.recordingMediaWithScreenshot = false;
        this.frameId = options.frameId;

        asbTrace('playback/binding', 'Created media binding', {
            hasPageScript: this.hasPageScript,
            hasFrameId: this.frameId !== undefined,
            videoSrcChangesIndicateNewVideo: this._videoSrcChangesIndicateNewVideo,
            hasVideoSrc: video.src.length > 0,
            readyState: video.readyState,
        });
    }

    get registeredVideoSrc() {
        return this._registeredVideoSrc;
    }

    get mediaGeneration(): number {
        return this._syncMediaGeneration();
    }

    private _syncMediaGeneration(): number {
        const mediaIdentity = mediaSourceIdentity(this.video);
        if (!Object.is(mediaIdentity, this._lastMediaIdentity)) {
            this._lastMediaIdentity = mediaIdentity;
            this._mediaGeneration += 1;
        }
        const videoSrc = this.video.src || this._fallbackVideoSrc;
        if (videoSrc !== this._registeredVideoSrc) {
            this._updateRegisteredVideoSrc(videoSrc);
        }
        return this._mediaGeneration;
    }

    private _advanceMediaGeneration() {
        this._mediaGeneration += 1;
        this._lastMediaIdentity = mediaSourceIdentity(this.video);
    }

    get recordingMedia() {
        return this.recordingState !== RecordingState.notRecording;
    }

    get recordingState(): RecordingState {
        return this._recordingState;
    }

    set recordingState(recordingState: RecordingState) {
        if (this._recordingState !== recordingState) {
            asbTrace('playback/binding', 'Recording state changed', {
                previousState: this._recordingState,
                state: recordingState,
            });
        }
        this._recordingState = recordingState;
        this.playbackEngine.playbackModesSuppressedChanged(this.recordingMedia);
    }

    get synced() {
        return this._synced;
    }

    get speedChangeStep() {
        return this._speedChangeStep;
    }

    get seekDurationMs() {
        return this._seekDurationMs;
    }

    get currentTimeMs(): number {
        if (disneyPlus) return this._disneyPlusTimeAt(performance.now());
        return this.video.currentTime * 1000;
    }

    private _disneyPlusTimeAt(performanceTime: number): number {
        return this.disneyPlusClock.hasAnchor
            ? this.disneyPlusClock.timeAt(performanceTime)
            : this.video.currentTime * 1000;
    }

    disablePauseOnHover(): () => void {
        this._disablePauseOnHover = true;
        return () => {
            this._disablePauseOnHover = false;
        };
    }

    selectRecipe(action: RecipeShortcut): Promise<void> {
        const selection = this.recipeSelectionQueue.then(() => this._selectRecipe(action));
        this.recipeSelectionQueue = selection.catch(() => undefined);
        return selection;
    }

    private async _selectRecipe(action: RecipeShortcut): Promise<void> {
        const settings = await this.settings.getAll();
        const activeRecipeId = recipeIdForShortcut(settings, action);
        if (activeRecipeId === undefined) return;
        await this.settings.set({ activeRecipeId });
        const command: VideoToExtensionCommand<SettingsUpdatedMessage> = {
            sender: 'asbplayer-video',
            src: this._registeredVideoSrc,
            message: { command: 'settings-updated' },
        };
        try {
            await browser.runtime.sendMessage(command);
        } finally {
            await this._refreshSettings();
        }
        asbTrace('playback/recipe', 'Recipe shortcut applied', {
            action,
            previousRecipeId: settings.activeRecipeId,
            activeRecipeId,
        });
    }

    togglePlayMode(targetMode: PlayMode) {
        this.playbackEngine.togglePlaybackMode(targetMode);
    }

    subtitlesChanged(options?: { readonly timingChanged?: boolean }): void {
        this.playbackEngine.subtitlesChanged(this.subtitleController.subtitles, {
            ...options,
            sources: this.subtitleStream.sourceStates(),
        });
        this.livingSubtitleHost?.subtitlesChanged();
    }

    adjustPlaybackRate(delta: number): void {
        this.notifyPlaybackRate(this.playbackEngine.adjustPlaybackRate(delta));
    }

    subtitleOffsetChanged(offset: number, options: SubtitleOffsetOptions): void {
        this.playbackEngine.subtitleOffsetChanged(offset, options);
    }

    private notifyPlaybackRate(options: ReturnType<PlaybackEngine<IndexedSubtitleModel>['playbackRateChanged']>) {
        if (!options?.notify) return;
        this.subtitleController.notification(options.notification);
    }

    cycleAutoPauseResumeMode(): void {
        const notification = this.playbackEngine.cycleAutoPauseResumeMode();
        if (notification === undefined) return;
        this.subtitleController.notification({
            locKey: notification.locKey,
            replacements: { value: i18n.t(notification.valueLocKey) },
        });
    }

    toggleSubtitleVisibility(): void {
        const notification = this.playbackEngine.toggleSubtitleVisibility();
        if (notification === undefined) return;
        this.subtitleController.notification({
            locKey: notification.locKey,
            replacements: { value: i18n.t(notification.valueLocKey) },
        });
    }

    private _handlePlaybackModesChanged(
        transition: PlayModeTransition,
        options: Omit<PlaybackModeNotificationFormatOptions, 'summarySeparator'> = {}
    ): string | undefined {
        this._notifyPlaybackModes(transition.modes);
        if (!transition.added.size && !transition.removed.size) return;
        this.mobileVideoOverlayController.setPlaybackModes(transition.modes);
        void this.mobileVideoOverlayController.updateModel();
        return formatPlaybackModeNotifications(transition, {
            ...options,
            summarySeparator: ':\n',
        })
            .map((notification) =>
                typeof notification.text === 'string' ? notification.text : notification.text(i18n.t)
            )
            .join('\n');
    }

    subtitleFileName(track: number = 0) {
        return this.subtitleController.subtitleFileNames?.[track] ?? '';
    }

    private get _imageCaptureParams(): ImageCaptureParams {
        const rect = this.video.getBoundingClientRect();

        return {
            maxWidth: this.maxImageWidth,
            maxHeight: this.maxImageHeight,
            trimBlackBars: this.trimBlackBars,
            rect: {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
            },
            frameId: this.frameId,
        };
    }

    private _supportsStreamingImagePreview(): boolean {
        return (
            this.subscribed &&
            this.takeScreenshot &&
            !this.recordingMedia &&
            this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            this.video.seekable.length > 0
        );
    }

    canCapturePreviewWhileDragging(): boolean {
        const video = this.video;
        if (!this._canReadPreviewVideo(video)) return false;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        if (!context) return false;
        try {
            context.drawImage(video, 0, 0, 1, 1);
            context.getImageData(0, 0, 1, 1);
            return true;
        } catch {
            return false;
        }
    }

    dockStreamingImagePreview(): { width: number; restore: () => void } | undefined {
        const video = this.video;
        if (
            isFirefoxBuild ||
            !this.cropScreenshot ||
            window.top !== window ||
            window.innerWidth < 760 ||
            !(video instanceof HTMLVideoElement)
        ) {
            return undefined;
        }

        const width = Math.min(480, Math.round(window.innerWidth * 0.42));
        const areaWidth = window.innerWidth - width;
        const rect = video.getBoundingClientRect();
        if (
            rect.left < -1 ||
            rect.top < -1 ||
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.right > window.innerWidth + 1 ||
            rect.bottom > window.innerHeight + 1
        ) {
            return undefined;
        }

        const style = video.style;
        const originalTransform = style.getPropertyValue('transform');
        const originalPriority = style.getPropertyPriority('transform');
        const transform = getComputedStyle(video).transform;
        const scale = Math.min(1, areaWidth / rect.width);
        const scaledTransform = (transform === 'none' ? '' : transform + ' ') + 'scale(' + scale + ')';
        style.setProperty('transform', scaledTransform, 'important');
        const scaled = video.getBoundingClientRect();
        const targetLeft = Math.min(Math.max(0, rect.left), areaWidth - scaled.width);
        const dockTransform = 'translateX(' + (targetLeft - scaled.left) + 'px) ' + scaledTransform;
        style.setProperty('transform', dockTransform, 'important');
        const appliedTransform = style.getPropertyValue('transform');
        const restore = () => {
            if (style.getPropertyValue('transform') !== appliedTransform) return;
            if (originalTransform) style.setProperty('transform', originalTransform, originalPriority);
            else style.removeProperty('transform');
        };
        const fitted = video.getBoundingClientRect();
        if (fitted.left < -1 || fitted.right > areaWidth + 1) {
            restore();
            return undefined;
        }
        return { width, restore };
    }

    private _previewTimeOffsetMs() {
        return disneyPlus ? this.currentTimeMs - this.video.currentTime * 1000 : 0;
    }

    private _bufferedEndMs(): number | undefined {
        const { buffered } = this.video;
        let maxEndMs: number | undefined;
        for (let i = 0; i < buffered.length; i++) {
            const endMs = buffered.end(i) * 1000;
            if (Number.isFinite(endMs) && (maxEndMs === undefined || endMs > maxEndMs)) {
                maxEndMs = endMs;
            }
        }
        return maxEndMs;
    }

    private _seekableRangeFor(anchorTimestampMs: number): readonly [number, number] | undefined {
        const { seekable } = this.video;
        let bestRange: readonly [number, number] | undefined;
        let bestDistance = Infinity;
        const offsetMs = this._previewTimeOffsetMs();
        const bufferedEnd = this._bufferedEndMs();
        const bufferedEndMs = bufferedEnd === undefined ? undefined : bufferedEnd + offsetMs;

        for (let i = 0; i < seekable.length; i++) {
            const startMs = seekable.start(i) * 1000 + offsetMs;
            const rawEndMs = seekable.end(i) * 1000 + offsetMs;
            if (!Number.isFinite(startMs) || rawEndMs <= startMs) {
                continue;
            }
            const endMs = Number.isFinite(rawEndMs)
                ? rawEndMs
                : bufferedEndMs !== undefined && bufferedEndMs > startMs
                  ? bufferedEndMs
                  : Math.max(startMs, anchorTimestampMs) + streamingImagePreviewRadiusMs;
            if (!Number.isFinite(endMs) || endMs <= startMs) {
                continue;
            }
            if (anchorTimestampMs >= startMs && anchorTimestampMs <= endMs) {
                return [startMs, endMs];
            }
            const distance = anchorTimestampMs < startMs ? startMs - anchorTimestampMs : anchorTimestampMs - endMs;
            if (distance < bestDistance) {
                bestDistance = distance;
                bestRange = [startMs, endMs];
            }
        }

        return bestRange;
    }

    private _isTimestampSeekable(timestampMs: number): boolean {
        const { seekable } = this.video;
        const offsetMs = this._previewTimeOffsetMs();
        for (let i = 0; i < seekable.length; i++) {
            const startMs = seekable.start(i) * 1000 + offsetMs;
            const endMs = seekable.end(i) * 1000 + offsetMs;
            if (timestampMs >= startMs - 5 && timestampMs <= endMs + 5) {
                return true;
            }
        }
        return false;
    }

    streamingImagePreviewBounds(
        subtitle: SubtitleModel,
        anchorTimestampMs?: number
    ): StreamingPreviewBounds | undefined {
        if (!this._supportsStreamingImagePreview()) {
            return undefined;
        }

        const anchorCandidateMs =
            anchorTimestampMs !== undefined && Number.isFinite(anchorTimestampMs) && anchorTimestampMs >= 0
                ? anchorTimestampMs
                : (subtitle.start + subtitle.end) / 2;
        const seekableRange = this._seekableRangeFor(anchorCandidateMs);
        if (seekableRange === undefined) {
            return undefined;
        }

        const [rangeStartMs, rangeEndMs] = seekableRange;
        const clampedAnchorMs = Math.min(rangeEndMs, Math.max(rangeStartMs, anchorCandidateMs));
        const minTimestampMs = Math.max(rangeStartMs, clampedAnchorMs - streamingImagePreviewRadiusMs);
        const maxTimestampMs = Math.min(rangeEndMs, clampedAnchorMs + streamingImagePreviewRadiusMs);
        if (maxTimestampMs <= minTimestampMs) {
            return undefined;
        }

        return {
            minTimestampMs: Math.round(minTimestampMs),
            maxTimestampMs: Math.round(maxTimestampMs),
            initialTimestampMs: Math.round(clampedAnchorMs),
        };
    }

    async captureStreamingPreviewFrame(request: StreamingPreviewCaptureRequest): Promise<CaptureStreamingFrameResult> {
        if (this._previewCaptureInFlight !== undefined) {
            return {
                ok: false,
                reason: 'busy',
                message: 'A frame preview capture is already in progress.',
            };
        }

        const dock = this._dockedPreviewPosition;
        if (
            this.cropScreenshot &&
            request.dockedSessionId &&
            !request.holdPosition &&
            dock?.id === request.dockedSessionId &&
            dock.lastCapture?.requestedTimestampMs === request.timestampMs &&
            !dock.interrupted() &&
            request.isStillValid() &&
            document.visibilityState === 'visible'
        ) {
            const { frame } = dock.lastCapture;
            await this.restoreDockedPreviewPosition(dock.id);
            if (
                request.isStillValid() &&
                this.subscribed &&
                this.mediaGeneration === request.expectedMediaGeneration &&
                this._registeredVideoSrc === request.expectedVideoSrc &&
                document.visibilityState === 'visible' &&
                Math.abs(this.currentTimeMs / 1000 - dock.timeSeconds) <= streamingPreviewSeekToleranceSeconds
            ) {
                return frame;
            }
            return { ok: false, reason: 'stale', message: 'The preview session ended before capture completed.' };
        }

        let settleInFlight: () => void = () => {};
        this._previewCaptureInFlight = new Promise<void>((resolve) => {
            settleInFlight = resolve;
        });

        try {
            return await this._executeStreamingPreviewCapture(request);
        } finally {
            this._previewCaptureInFlight = undefined;
            settleInFlight();
        }
    }

    private _rememberDockedPreviewPosition(id: string, timeSeconds: number) {
        const mediaGeneration = this.mediaGeneration;
        let interrupted = false;
        const onPlay = () => {
            interrupted = true;
        };
        const onSeek = () => {
            if (!this._isPreviewSeekEvent()) interrupted = true;
        };
        const onVisibilityChange = () => {
            if (document.visibilityState !== 'visible') void this.restoreDockedPreviewPosition(id);
        };
        this.video.addEventListener('play', onPlay);
        this.video.addEventListener('seeking', onSeek);
        document.addEventListener('visibilitychange', onVisibilityChange);
        this._dockedPreviewPosition = {
            id,
            timeSeconds,
            mediaGeneration,
            interrupted: () => interrupted,
            dispose: () => {
                this.video.removeEventListener('play', onPlay);
                this.video.removeEventListener('seeking', onSeek);
                document.removeEventListener('visibilitychange', onVisibilityChange);
            },
        };
    }

    async restoreDockedPreviewPosition(sessionId: string) {
        if (this._dockedPreviewPosition?.id !== sessionId) return;
        await this._previewCaptureInFlight;
        const previous = this._dockedPreviewPosition;
        if (previous?.id !== sessionId) return;
        this._dockedPreviewPosition = undefined;
        if (!this.subscribed || this.mediaGeneration !== previous.mediaGeneration || previous.interrupted()) {
            previous.dispose();
            return;
        }
        this._previewSeekTargetMs = previous.timeSeconds * 1000;
        const restoration = this._seekVideoAndWait(previous.timeSeconds, streamingPreviewRestoreSeekTimeoutMs, {
            expectedMediaGeneration: previous.mediaGeneration,
            interrupted: previous.interrupted,
        }).then(
            () => undefined,
            (error) => {
                asbWarn('video/binding', 'Failed to restore video position after preview capture:', error);
            }
        );
        this._previewCaptureInFlight = restoration;
        try {
            await restoration;
        } finally {
            previous.dispose();
            if (this._previewCaptureInFlight === restoration) this._previewCaptureInFlight = undefined;
            this._previewSeekTargetMs = undefined;
        }
    }

    private async _executeStreamingPreviewCapture(
        request: StreamingPreviewCaptureRequest
    ): Promise<CaptureStreamingFrameResult> {
        const hasSameMedia = () =>
            this.subscribed &&
            this._registeredVideoSrc === request.expectedVideoSrc &&
            this.mediaGeneration === request.expectedMediaGeneration;
        const previous =
            request.dockedSessionId !== undefined && this._dockedPreviewPosition?.id === request.dockedSessionId
                ? this._dockedPreviewPosition
                : undefined;
        let interrupted = previous?.interrupted() ?? false;
        const hasValidOwnership = () =>
            !interrupted &&
            request.isStillValid() &&
            hasSameMedia() &&
            (!request.dockedSessionId || this.cropScreenshot);

        if (!hasValidOwnership()) {
            return {
                ok: false,
                reason: 'stale',
                message: 'The video source changed before the frame could be captured.',
            };
        }

        if (!this._supportsStreamingImagePreview()) {
            return {
                ok: false,
                reason: 'unavailable',
                message: 'This video cannot be seeked for frame preview.',
            };
        }

        if (document.visibilityState !== 'visible') {
            return {
                ok: false,
                reason: 'inactive-tab',
                message: 'Switch back to the video tab to preview another frame.',
            };
        }

        if (
            !Number.isFinite(request.timestampMs) ||
            request.timestampMs < request.minTimestampMs ||
            request.timestampMs > request.maxTimestampMs ||
            !this._isTimestampSeekable(request.timestampMs)
        ) {
            return {
                ok: false,
                reason: 'unavailable',
                message: 'The requested frame is outside the seekable range.',
            };
        }

        if (this.video.seeking) {
            return { ok: false, reason: 'busy', message: 'The video is already seeking.' };
        }

        const originalTimeSeconds = previous?.timeSeconds ?? this.currentTimeMs / 1000;
        if (request.dockedSessionId && request.holdPosition && !previous) {
            this._dockedPreviewPosition?.dispose();
            this._rememberDockedPreviewPosition(request.dockedSessionId, originalTimeSeconds);
        }
        const wasPaused = this.video.paused;
        let didSeek = false;
        const cover = request.dockedSessionId ? undefined : this._freezeStreamingPreviewVideo();
        let result: CaptureStreamingFrameResult = {
            ok: false,
            reason: 'capture-failed',
            message: 'Failed to capture preview frame.',
        };

        const onUnexpectedPlayback = () => {
            interrupted = true;
        };
        const onExternalSeek = () => {
            if (!this._isPreviewSeekEvent()) interrupted = true;
        };
        const seekForPreview = async (seconds: number, timeoutMs: number, abortOnHidden = false) => {
            this._previewSeekTargetMs = clampMediaTimestamp(
                seconds * 1000,
                disneyPlus ? undefined : this.video.duration * 1000
            );
            try {
                return await this._seekVideoAndWait(seconds, timeoutMs, {
                    expectedMediaGeneration: request.expectedMediaGeneration,
                    abortOnHidden,
                    interrupted: () => interrupted,
                });
            } finally {
                this._previewSeekTargetMs = undefined;
            }
        };
        this.video.addEventListener('play', onUnexpectedPlayback);
        this.video.addEventListener('seeking', onExternalSeek);

        try {
            if (!this.video.paused) {
                this.pause();
            }

            if (request.dockedSessionId && !previous) {
                const warmup: VideoToExtensionCommand<CapturePreviewScreenshotMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'capture-preview-screenshot',
                        requestId: uuidv4(),
                        dockedSessionId: request.dockedSessionId,
                        warmup: true,
                        ...this._imageCaptureParams,
                    },
                    src: this._registeredVideoSrc,
                };
                void browser.runtime.sendMessage(warmup).catch(() => undefined);
            }

            const targetSeconds =
                !disneyPlus && Number.isFinite(this.video.duration)
                    ? clampMediaTimestamp(request.timestampMs, this.video.duration * 1000) / 1000
                    : Math.max(0, request.timestampMs) / 1000;
            didSeek = true;
            const seekOutcome = await seekForPreview(targetSeconds, streamingPreviewSeekTimeoutMs, true);
            if (seekOutcome === 'stale' || !hasValidOwnership()) {
                result = {
                    ok: false,
                    reason: 'stale',
                    message: 'The preview session ended before capture.',
                };
            } else if (seekOutcome === 'inactive-tab' || document.visibilityState !== 'visible') {
                result = {
                    ok: false,
                    reason: 'inactive-tab',
                    message: 'Switch back to the video tab to preview another frame.',
                };
            } else {
                result = await this._captureStreamingPreviewImage(request, cover, hasValidOwnership, !previous);
            }
        } catch (error) {
            asbWarn('video/binding', 'Failed to capture streaming preview frame:', error);
            result = {
                ok: false,
                reason: 'capture-failed',
                message: error instanceof Error ? error.message : 'Failed to capture preview frame.',
            };
        } finally {
            let restoreFailed = false;
            let restoreStale = false;
            if (didSeek && (!request.holdPosition || !result.ok || !hasValidOwnership())) {
                if (request.dockedSessionId && this._dockedPreviewPosition?.id === request.dockedSessionId) {
                    this._dockedPreviewPosition.dispose();
                    this._dockedPreviewPosition = undefined;
                }
                if (interrupted || !hasSameMedia()) {
                    restoreStale = true;
                } else {
                    if (wasPaused && !this.video.paused) {
                        this.pause();
                    }
                    try {
                        const restoreOutcome = await seekForPreview(
                            originalTimeSeconds,
                            streamingPreviewRestoreSeekTimeoutMs
                        );
                        if (restoreOutcome === 'stale' || !hasSameMedia()) {
                            restoreStale = true;
                        } else if (cover && restoreOutcome === 'seeked') {
                            await this._waitForPaintedFrame(
                                streamingPreviewPaintTimeoutMs,
                                request.expectedMediaGeneration
                            );
                        }
                    } catch (error) {
                        if (!hasSameMedia()) {
                            restoreStale = true;
                        } else {
                            restoreFailed = true;
                            asbWarn('video/binding', 'Failed to restore video position after preview capture:', error);
                        }
                    }
                }
            }
            this.video.removeEventListener('play', onUnexpectedPlayback);
            this.video.removeEventListener('seeking', onExternalSeek);
            cover?.remove();
            if (result.ok) {
                if (restoreStale || !hasValidOwnership()) {
                    result = {
                        ok: false,
                        reason: 'stale',
                        message: 'The preview session ended before capture completed.',
                    };
                } else if (restoreFailed) {
                    result = {
                        ok: false,
                        reason: 'capture-failed',
                        message: 'Failed to restore video position after preview capture.',
                    };
                }
            }
        }

        if (
            result.ok &&
            request.holdPosition &&
            this._dockedPreviewPosition?.id === request.dockedSessionId &&
            this._dockedPreviewPosition
        ) {
            this._dockedPreviewPosition.lastCapture = { requestedTimestampMs: request.timestampMs, frame: result };
        }
        return result;
    }

    private async _captureStreamingPreviewImage(
        request: StreamingPreviewCaptureRequest,
        cover: HTMLCanvasElement | undefined,
        hasValidOwnership: () => boolean,
        firstRequest: boolean
    ): Promise<CaptureStreamingFrameResult> {
        const stale: CaptureStreamingFrameResult = {
            ok: false,
            reason: 'stale',
            message: 'The preview session ended before capture completed.',
        };
        const inactive: CaptureStreamingFrameResult = {
            ok: false,
            reason: 'inactive-tab',
            message: 'Switch back to the video tab to preview another frame.',
        };
        const decodedVideoFrame = request.dockedSessionId ? undefined : await this._captureDecodedVideoFrame();
        if (!hasValidOwnership()) return stale;
        if (document.visibilityState !== 'visible') return inactive;

        const requestId = uuidv4();
        const captureParams = this._imageCaptureParams;
        const hasCaptureGeometry = () => {
            if (!request.dockedSessionId) return true;
            const rect = this._imageCaptureParams.rect;
            const original = captureParams.rect;
            return (
                Math.abs(rect.left - original.left) <= 0.5 &&
                Math.abs(rect.top - original.top) <= 0.5 &&
                Math.abs(rect.width - original.width) <= 0.5 &&
                Math.abs(rect.height - original.height) <= 0.5
            );
        };
        const cleanScreenshot = this.cleanScreenshot;
        let suppressed = false;
        let releaseCursor: (() => void) | undefined;
        const overlay = {
            requestId,
            prepare: async () => {
                if (
                    suppressed ||
                    !hasValidOwnership() ||
                    !hasCaptureGeometry() ||
                    document.visibilityState !== 'visible'
                ) {
                    return false;
                }
                suppressed = true;
                releaseCursor = this.controlsController.suppressCursor();
                if (cover) cover.hidden = true;
                if (!request.dockedSessionId) request.suppressOverlay(true);
                if (cleanScreenshot) await this.controlsController.hide();

                const paint = await this._waitForPaintedFrame(
                    streamingPreviewPaintTimeoutMs,
                    request.expectedMediaGeneration
                );
                return (
                    paint === 'painted' &&
                    hasValidOwnership() &&
                    hasCaptureGeometry() &&
                    document.visibilityState === 'visible'
                );
            },
            restore: () => {
                if (!suppressed) return;
                suppressed = false;
                releaseCursor?.();
                releaseCursor = undefined;
                if (cover) cover.hidden = false;
                if (cleanScreenshot) this.controlsController.show();
                if (!request.dockedSessionId) request.suppressOverlay(false);
            },
        };
        if (decodedVideoFrame === undefined) this._previewScreenshotOverlay = overlay;

        try {
            const capturedTimestampMs = Math.min(
                request.maxTimestampMs,
                Math.max(request.minTimestampMs, Math.round(this.currentTimeMs))
            );
            const command: VideoToExtensionCommand<CapturePreviewScreenshotMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'capture-preview-screenshot',
                    requestId,
                    ...captureParams,
                    dockedSessionId: request.dockedSessionId,
                    preferScreenshot: firstRequest && Boolean(request.dockedSessionId),
                    ...(decodedVideoFrame === undefined ? {} : { decodedVideoFrame }),
                },
                src: this._registeredVideoSrc,
            };
            const response: CapturePreviewScreenshotResponse | undefined = await browser.runtime.sendMessage(command);
            if (!hasValidOwnership() || !hasCaptureGeometry()) return stale;
            if (document.visibilityState !== 'visible') return inactive;
            if (!response?.ok) {
                return {
                    ok: false,
                    reason: response?.reason ?? 'capture-failed',
                    message: response?.message ?? 'Failed to capture preview frame.',
                };
            }
            return { ...response, timestampMs: capturedTimestampMs };
        } finally {
            this._previewScreenshotOverlay = undefined;
            overlay.restore();
        }
    }

    private _freezeStreamingPreviewVideo() {
        const video = this.video;
        if (!(video instanceof HTMLVideoElement) || video.mediaKeys || !video.videoWidth || !video.videoHeight) {
            return undefined;
        }
        const rect = video.getBoundingClientRect();
        if (!rect.width || !rect.height) return undefined;

        const cover = document.createElement('canvas');
        cover.className = 'asbplayer-streaming-preview-cover';
        cover.setAttribute('aria-hidden', 'true');
        cover.width = video.videoWidth;
        cover.height = video.videoHeight;
        const context = cover.getContext('2d');
        if (!context) return undefined;
        try {
            context.drawImage(video, 0, 0);
        } catch {
            return undefined;
        }

        const { objectFit, objectPosition } = getComputedStyle(video);
        Object.assign(cover.style, {
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            objectFit,
            objectPosition,
            position: 'fixed',
            zIndex: '2147483645',
            pointerEvents: 'none',
            backgroundColor: 'black',
        });
        videoOverlayParent(video).appendChild(cover);
        return cover;
    }

    private _canReadPreviewVideo(video: HTMLMediaElement): video is HTMLVideoElement {
        return (
            this.cleanScreenshot &&
            (this.cropScreenshot || this.trimBlackBars) &&
            video instanceof HTMLVideoElement &&
            !video.mediaKeys &&
            video.videoWidth > 0 &&
            video.videoHeight > 0 &&
            video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        );
    }

    private async _captureDecodedVideoFrame(): Promise<string | undefined> {
        const video = this.video;
        if (!this._canReadPreviewVideo(video)) return undefined;
        try {
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const context = canvas.getContext('2d');
            if (!context) return undefined;
            context.drawImage(video, 0, 0);
            if (this.trimBlackBars) trimBlackBarsFromCanvas(canvas, context);
            await resizeCanvas(canvas, context, this.maxImageWidth, this.maxImageHeight);
            return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
        } catch {
            // Cross-origin sources without CORS still use the existing tab capture.
            return undefined;
        }
    }

    private _isPreviewSeekEvent(): boolean {
        const target = this._previewSeekTargetMs;
        return (
            target !== undefined &&
            (disneyPlus || Math.abs(this.currentTimeMs - target) <= streamingPreviewSeekToleranceSeconds * 1000)
        );
    }

    private _seekVideoAndWait(
        targetSeconds: number,
        timeoutMs: number,
        options: {
            readonly expectedMediaGeneration: number;
            readonly abortOnHidden?: boolean;
            readonly interrupted: () => boolean;
        }
    ): Promise<'seeked' | 'stale' | 'inactive-tab'> {
        if (!this.subscribed || this.mediaGeneration !== options.expectedMediaGeneration) {
            return Promise.resolve('stale');
        }
        if (options.abortOnHidden && document.visibilityState !== 'visible') {
            return Promise.resolve('inactive-tab');
        }

        const clampedSeconds =
            !disneyPlus && Number.isFinite(this.video.duration)
                ? clampMediaTimestamp(targetSeconds, this.video.duration)
                : Math.max(0, targetSeconds);
        if (
            !this.video.seeking &&
            Math.abs(this.currentTimeMs / 1000 - clampedSeconds) <= 0.005 &&
            this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        ) {
            return Promise.resolve('seeked');
        }

        return new Promise((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
                clearTimeout(timer);
                this.video.removeEventListener('seeked', onSeeked);
                if (netflix) document.removeEventListener('asbplayer-netflix-seek-cancelled', onSeekCancelled);
                this.video.removeEventListener('error', onError);
                this.video.removeEventListener('emptied', onMediaChange);
                this.video.removeEventListener('loadstart', onMediaChange);
                this.video.removeEventListener('loadedmetadata', onMediaChange);
                this.video.removeEventListener('durationchange', onMediaChange);
                if (options.abortOnHidden) {
                    document.removeEventListener('visibilitychange', onVisibilityChange);
                }
            };
            const finish = (outcome: 'seeked' | 'stale' | 'inactive-tab') => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(outcome);
            };
            const fail = (error: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            };
            const onMediaChange = () => {
                if (!this.subscribed || this.mediaGeneration !== options.expectedMediaGeneration) {
                    finish('stale');
                }
            };
            const onVisibilityChange = () => {
                if (document.visibilityState !== 'visible') {
                    finish('inactive-tab');
                }
            };
            const onSeeked = () => {
                if (settled) return;
                if (
                    options.interrupted() ||
                    !this.subscribed ||
                    this.mediaGeneration !== options.expectedMediaGeneration
                ) {
                    finish('stale');
                    return;
                }
                if (options.abortOnHidden && document.visibilityState !== 'visible') {
                    finish('inactive-tab');
                    return;
                }
                if (this.video.seeking) {
                    return;
                }
                if (Math.abs(this.currentTimeMs / 1000 - clampedSeconds) > streamingPreviewSeekToleranceSeconds) {
                    return;
                }
                finish('seeked');
            };
            const onError = () => {
                fail(new Error('Video failed while seeking for frame preview.'));
            };
            const onSeekCancelled = () => fail(new Error('The streaming player cancelled the frame preview seek.'));
            const timer = setTimeout(
                () => {
                    fail(new Error('Timed out waiting for video seek to complete.'));
                },
                disneyPlus ? Math.max(timeoutMs, disneyPlusSeekTimeoutMs + 250) : timeoutMs
            );

            if (netflix) document.addEventListener('asbplayer-netflix-seek-cancelled', onSeekCancelled);
            this.video.addEventListener('seeked', onSeeked);
            this.video.addEventListener('error', onError, { once: true });
            this.video.addEventListener('emptied', onMediaChange);
            this.video.addEventListener('loadstart', onMediaChange);
            this.video.addEventListener('loadedmetadata', onMediaChange);
            this.video.addEventListener('durationchange', onMediaChange);
            if (options.abortOnHidden) {
                document.addEventListener('visibilitychange', onVisibilityChange);
            }
            void this._seekMedia(clampedSeconds * 1000, false).then(
                () => {
                    if (
                        disneyPlus &&
                        Math.abs(this.currentTimeMs / 1000 - clampedSeconds) > streamingPreviewSeekToleranceSeconds
                    ) {
                        onSeekCancelled();
                    } else {
                        onSeeked();
                    }
                },
                (error) => fail(error instanceof Error ? error : new Error(String(error)))
            );
        });
    }

    private _waitForPaintedFrame(
        timeoutMs: number,
        expectedMediaGeneration: number
    ): Promise<'painted' | 'hidden' | 'stale' | 'timeout'> {
        if (!this.subscribed || this.mediaGeneration !== expectedMediaGeneration) {
            return Promise.resolve('stale');
        }
        if (document.visibilityState !== 'visible') {
            return Promise.resolve('hidden');
        }
        if (typeof requestAnimationFrame !== 'function') {
            return new Promise((resolve) => {
                let settled = false;
                const finish = (outcome: 'painted' | 'hidden' | 'stale') => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    document.removeEventListener('visibilitychange', onVisibilityChange);
                    resolve(outcome);
                };
                const onVisibilityChange = () => {
                    if (document.visibilityState !== 'visible') {
                        finish('hidden');
                    }
                };
                document.addEventListener('visibilitychange', onVisibilityChange);
                const timer = setTimeout(() => {
                    if (!this.subscribed || this.mediaGeneration !== expectedMediaGeneration) {
                        finish('stale');
                    } else if (document.visibilityState !== 'visible') {
                        finish('hidden');
                    } else {
                        finish('painted');
                    }
                }, 0);
            });
        }

        return new Promise((resolve) => {
            let settled = false;
            let raf1: number | undefined;
            let raf2: number | undefined;
            const cancelRaf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : undefined;

            const cleanup = () => {
                clearTimeout(timer);
                if (raf1 !== undefined) {
                    cancelRaf?.(raf1);
                    raf1 = undefined;
                }
                if (raf2 !== undefined) {
                    cancelRaf?.(raf2);
                    raf2 = undefined;
                }
                document.removeEventListener('visibilitychange', onVisibilityChange);
                this.video.removeEventListener('emptied', onMediaChange);
                this.video.removeEventListener('loadstart', onMediaChange);
                this.video.removeEventListener('loadedmetadata', onMediaChange);
                this.video.removeEventListener('durationchange', onMediaChange);
            };
            const finish = (outcome: 'painted' | 'hidden' | 'stale' | 'timeout') => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(outcome);
            };
            const onVisibilityChange = () => {
                if (document.visibilityState !== 'visible') {
                    finish('hidden');
                }
            };
            const onMediaChange = () => {
                if (!this.subscribed || this.mediaGeneration !== expectedMediaGeneration) {
                    finish('stale');
                }
            };
            const timer = setTimeout(() => finish('timeout'), timeoutMs);

            document.addEventListener('visibilitychange', onVisibilityChange);
            this.video.addEventListener('emptied', onMediaChange);
            this.video.addEventListener('loadstart', onMediaChange);
            this.video.addEventListener('loadedmetadata', onMediaChange);
            this.video.addEventListener('durationchange', onMediaChange);

            raf1 = requestAnimationFrame(() => {
                raf1 = undefined;
                if (settled) return;
                if (!this.subscribed || this.mediaGeneration !== expectedMediaGeneration) {
                    finish('stale');
                    return;
                }
                if (document.visibilityState !== 'visible') {
                    finish('hidden');
                    return;
                }
                raf2 = requestAnimationFrame(() => {
                    raf2 = undefined;
                    if (!this.subscribed || this.mediaGeneration !== expectedMediaGeneration) {
                        finish('stale');
                    } else if (document.visibilityState !== 'visible') {
                        finish('hidden');
                    } else {
                        finish('painted');
                    }
                });
            });
        });
    }

    private get _shouldAutoResumeOnSubtitlesMouseOut() {
        return this.pauseOnHoverMode === PauseOnHoverMode.inAndOut && this.pausedDueToHover && this.video.paused;
    }

    private _createPlaybackEngine(): PlaybackEngine<IndexedSubtitleModel> {
        const video = this.video as HTMLVideoElement;
        const subtitles = this.subtitleController.subtitles;
        asbTrace('playback/binding', 'Creating media playback owner', {
            subtitleCount: subtitles.length,
            appIntegration: true,
            externalSeekEvents: disneyPlus,
            netflix,
            disneyPlus,
        });
        return new PlaybackEngine({
            settingsProvider: this.settings,
            subtitleOffsetStorage: {
                get: async (key) => {
                    const value = (await browser.storage.local.get(key))[key];
                    return typeof value === 'number' ? value : undefined;
                },
                set: (key, offset) =>
                    offset === 0 ? browser.storage.local.remove(key) : browser.storage.local.set({ [key]: offset }),
            },
            autoPauseCorrectionDisabled: disneyPlus,
            subtitles,
            sources: this.subtitleStream.sourceStates(),
            playbackModesDisabled: false,
            playbackModesSuppressed: this.recordingMedia,
            playbackPositionKeys: this._playbackPositionKeys(
                this._nonEmptyTrackIndexes(subtitles),
                this.subtitleController.subtitleFileNames ?? []
            ),
            timingDriver: new VideoFrameTimingDriver(
                {
                    paused: () => this.video.paused,
                    playbackRate: () => this.video.playbackRate,
                    durationMs: () => this.video.duration * 1000,
                    currentTimeMs: () => this.currentTimeMs,
                    ready: () => this.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
                    preservesPitch: () => this.video.preservesPitch,
                    volume: () => this.video.volume,
                    muted: () => this.video.muted,
                    subscribePlaybackRequests: () => () => {},
                    hasVideoTrack: () =>
                        video.readyState >= HTMLMediaElement.HAVE_METADATA &&
                        video.videoWidth > 0 &&
                        video.videoHeight > 0,
                    frameTimestampMs: disneyPlus ? (now) => this._disneyPlusTimeAt(now) : () => undefined,
                    externalSeekEvents: disneyPlus,
                    isTemporarySeek: () => this._isPreviewSeekEvent(),
                    requestVideoFrameCallback: (callback) => video.requestVideoFrameCallback(callback),
                    cancelVideoFrameCallback: (handle) => video.cancelVideoFrameCallback(handle),
                    addEventListener: (type, listener) => this.video.addEventListener(type, listener),
                    removeEventListener: (type, listener) => this.video.removeEventListener(type, listener),
                },
                {
                    onPlay: () => {
                        const command: VideoToExtensionCommand<PlayFromVideoMessage> = {
                            sender: 'asbplayer-video',
                            message: {
                                command: 'play',
                                echo: false,
                            },
                            src: this._registeredVideoSrc,
                        };
                        void browser.runtime.sendMessage(command);
                        this.pausedDueToHover = false;
                        this.livingSubtitleHost?.playbackResumedOrSeeked();
                    },
                    onPause: () => {
                        const command: VideoToExtensionCommand<PauseFromVideoMessage> = {
                            sender: 'asbplayer-video',
                            message: {
                                command: 'pause',
                                echo: false,
                            },
                            src: this._registeredVideoSrc,
                        };
                        void browser.runtime.sendMessage(command);
                    },
                    onSeeked: () => this.seekedListener?.(new Event('seeked')),
                    onPlaybackRateChanged: (playbackRate) => {
                        if (disneyPlus) this.disneyPlusClock.updateRate(playbackRate, performance.now());
                        this._notifyPlaybackRateChanged(playbackRate);

                        this.notifyPlaybackRate(this.playbackEngine.playbackRateChanged(playbackRate));
                        void this.mobileVideoOverlayController.updateModel();
                    },
                    onDurationChanged: (durationMs) => this.playbackEngine.durationChanged(durationMs),
                    onError: () => asbError('video/binding', errorMessageFromVideo(this.video)),
                }
            ),
            callbacks: {
                selectToken: (target, options) =>
                    this.subtitleController.selectToken(target, {
                        ...options,
                        autoPause: true,
                        scrollIntoView: false,
                    }),
                clearAutoPauseTokenSelection: () => this.subtitleController.clearAutoPauseTokenSelection(),
                pause: () => this.pause(),
                play: async () => {
                    await this.play();
                },
                seek: async (targetTimestampMs) => {
                    await this.seek(targetTimestampMs);
                },
                setMuted: (muted) => {
                    this.video.muted = muted;
                },
                setPlaybackRate: (playbackRate) => {
                    if (this.video.playbackRate !== playbackRate) this.video.playbackRate = playbackRate;
                },
                setSubtitleOffset: (offset, options) => {
                    this.subtitleController.offset(offset, !options.notifyPlayer);
                    if (options.restored) this._notifySubtitleOffset(offset);
                },
                playbackStateChanged: (state) => {
                    this.subtitleController.setPlaybackPaused(state.paused);
                    this.subtitleController.playbackStateChanged(state);
                    this._notifyPlaybackState(state);
                },
                playbackPositionChanged: (position, ready) => {
                    if (position === undefined) {
                        this.notificationController.hide();
                        this.notificationController.onAction = undefined;
                        this.notificationController.onClose = undefined;
                        this.notificationController.onTimeout = undefined;
                        return;
                    }
                    this.notificationController.onClose = () => this.playbackEngine.dismissPlaybackPosition();
                    this.notificationController.onTimeout = () => {
                        if (ready) this.playbackEngine.dismissPlaybackPosition();
                    };
                    this.notificationController.onAction = () => {
                        void this.playbackEngine.resumePlaybackPosition();
                    };
                    void this.notificationController.showSnackbar('info.resumePlaybackPrompt', {
                        actionLocKey: 'info.resumePlaybackButton',
                        replacements: {
                            time: timeDurationDisplay(position, position, false),
                        },
                    });
                },
                saveSettings: (settings) => {
                    void this.settings
                        .set(settings)
                        .then(() => {
                            if (isSaveOnlySettings(settings)) return;
                            const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                                sender: 'asbplayer-video',
                                message: { command: 'settings-updated' },
                                src: this._registeredVideoSrc,
                            };
                            return browser.runtime.sendMessage(settingsUpdatedCommand);
                        })
                        .catch((error) => asbError('video/binding', error));
                },
                settingChangeBlocked: (settingLocKey) =>
                    this.subtitleController.notification({
                        text: formatRecipeSettingLockedNotification(settingLocKey).text(i18n.t),
                    }),
                recipeChanged: (name, transition) => {
                    this._handlePlaybackModesChanged(transition);
                    if (!this.synced || this.subtitleController.subtitles.length === 0) return;
                    this.subtitleController.notification({
                        text: formatRecipeNotification(name).text(i18n.t),
                    });
                },
                playbackModesChanged: (transition) => {
                    const notification = this._handlePlaybackModesChanged(transition);
                    if (notification) this.subtitleController.notification({ text: notification });
                },
                initialPlaybackSettingsChanged: (settings) => {
                    asbTrace('playback/binding', 'Applying initial playback settings to media owner', {
                        subtitleOffset: settings.subtitleOffset,
                        playbackRate: settings.playbackRate,
                        playbackModes: [...settings.playbackModeTransition.modes],
                    });
                    this._notifySubtitleOffset(settings.subtitleOffset);
                    const notifications = settings.notifications.offsetAndRate.map((notification) =>
                        notification.type === 'message'
                            ? notification.message
                            : i18n.t(notification.notification.locKey, notification.notification.replacements)
                    );
                    const playbackMode = this._handlePlaybackModesChanged(settings.playbackModeTransition, {
                        includeTransition: false,
                    });
                    if (playbackMode) notifications.push(playbackMode);
                    if (settings.recipeName !== null) {
                        notifications.push(formatRecipeNotification(settings.recipeName).text(i18n.t));
                    }
                    if (notifications.length) {
                        this.subtitleController.notification({
                            text: notifications.join(playbackModeNotificationJoin),
                            autoHideDuration: settings.autoHideDuration,
                        });
                    }
                },
                onError: (error) => asbError('video/binding', 'Playback plan update failed', error),
            },
        });
    }

    private _notifyPlaybackModes(modes: ReadonlySet<PlayMode>): void {
        const command: VideoToExtensionCommand<PlayModesMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'playModes',
                playModes: [...modes],
            },
            src: this._registeredVideoSrc,
        };
        void browser.runtime.sendMessage(command);
    }

    private _notifySubtitleOffset(offset: number): void {
        const command: VideoToExtensionCommand<OffsetFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'offset',
                value: offset,
            },
            src: this._registeredVideoSrc,
        };
        void browser.runtime.sendMessage(command);
    }

    private _notifyPlaybackRateChanged(playbackRate: number): void {
        const command: VideoToExtensionCommand<PlaybackRateFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'playbackRate',
                value: playbackRate,
                echo: false,
            },
            src: this._registeredVideoSrc,
        };
        void browser.runtime.sendMessage(command);
    }

    private _notifyPlaybackState(state: PlaybackState): void {
        const command: VideoToExtensionCommand<PlaybackStateFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'playbackState',
                ...state,
            },
            src: this._registeredVideoSrc,
        };
        void browser.runtime.sendMessage(command);
    }

    bind() {
        asbTrace('playback/binding', 'Binding media owner', {
            readyState: this.video.readyState,
            hasVideoSrc: this.video.src.length > 0,
        });
        let bound = false;

        if (this.video.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA) {
            this._bind();
            bound = true;
        } else {
            this.canPlayListener = () => {
                asbTrace('playback/binding', 'Media became playable', { readyState: this.video.readyState });
                if (!bound) {
                    this._bind();
                    bound = true;
                }

                const command: VideoToExtensionCommand<ReadyStateFromVideoMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'readyState',
                        value: 4,
                    },
                    src: this._registeredVideoSrc,
                };

                void browser.runtime.sendMessage(command);
            };
            this.video.addEventListener('canplay', this.canPlayListener);
        }
    }

    private _bind() {
        asbTrace('playback/binding', 'Starting media-owner bind');
        this._notifyReady();
        this._subscribe();
        void this._refreshSettings()
            .then(() => {
                void this.videoDataSyncController
                    .requestSubtitles({ kind: 'reload', videoChanged: false })
                    .catch((error) => {
                        asbError('video/binding', 'Failed to request subtitles while binding video:', error);
                    });
            })
            .catch((error) => {
                asbError('video/binding', 'Failed to refresh settings while binding video:', error);
            });
        this.subtitleController.bind();
        this.playbackEngine.bind();
        this.dragController.bind(this);
        this.mobileGestureController.bind();
        this.bulkExportController.bind();

        this.mobileGestureController.onSwipeLeft = () => this._seekToAdjacentSubtitle(false);
        this.mobileGestureController.onSwipeRight = () => this._seekToAdjacentSubtitle(true);
        asbTrace('playback/binding', 'Media-owner bind finished');
    }

    _notifyReady(channelId?: string) {
        asbTrace('playback/binding', 'Sending media-ready state', {
            durationMs: this.video.duration * 1000,
            currentTimeMs: this.currentTimeMs,
            paused: this.video.paused,
            playbackRate: this.video.playbackRate,
            readyState: this.video.readyState,
        });
        const command: VideoToExtensionCommand<ReadyFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'ready',
                channelId,
                duration: this.video.duration,
                currentTime: this.currentTimeMs / 1000,
                paused: this.video.paused,
                audioTracks: undefined,
                selectedAudioTrack: undefined,
                playbackRate: this.video.playbackRate,
            },
            src: this._registeredVideoSrc,
        };

        void browser.runtime.sendMessage(command);
    }

    _subscribe() {
        // Recording must respond to pauses even when no subtitles are loaded and
        // the playback engine's timing driver is unbound.
        this.recordingPauseListener = () => {
            if (!this.recordingMedia || this.recordingPostMineAction === undefined) return;
            void this._toggleRecordingMedia(this.recordingPostMineAction);
        };
        this.video.addEventListener('pause', this.recordingPauseListener);

        this.seekedListener = () => {
            if (this._isPreviewSeekEvent()) {
                return;
            }
            this.livingSubtitleHost?.playbackResumedOrSeeked();
            const currentTimeCommand: VideoToExtensionCommand<CurrentTimeFromVideoMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'currentTime',
                    value: this.currentTimeMs / 1000,
                    echo: false,
                },
                src: this._registeredVideoSrc,
            };
            const readyStateCommand: VideoToExtensionCommand<ReadyStateFromVideoMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'readyState',
                    value: this.video.readyState,
                },
                src: this._registeredVideoSrc,
            };

            void browser.runtime.sendMessage(currentTimeCommand);
            void browser.runtime.sendMessage(readyStateCommand);
        };

        if (disneyPlus) {
            this.disneyPlusTimeListener = (e: Event) => {
                const detail = (e as CustomEvent<DisneyPlaybackEventDetail>).detail;
                if (detail === undefined || !Number.isFinite(detail.timestampMs)) return;
                const now = performance.now();
                this.disneyPlusClock.updateAnchor(detail.timestampMs, now);
                if (detail.advancing !== undefined) this.disneyPlusClock.updateAdvancing(detail.advancing, now);
            };
            document.addEventListener('asbplayer-disney-plus-time', this.disneyPlusTimeListener);

            this.disneyPlusSeekStartedListener = (e: Event) => {
                const detail = (e as CustomEvent<DisneyPlaybackEventDetail>).detail;
                if (detail === undefined || !Number.isFinite(detail.timestampMs)) return;
                this.disneyPlusTimeListener?.(new CustomEvent('asbplayer-disney-plus-time', { detail }));
                asbTrace('playback/binding', 'Observed Disney+ seek start', {
                    timestampMs: detail.timestampMs,
                    hasRequestId: detail.requestId !== undefined,
                });
                if (!this._isPreviewSeekEvent()) this.playbackEngine.seekStarted();
            };
            document.addEventListener('asbplayer-disney-plus-seek-started', this.disneyPlusSeekStartedListener);

            this.disneyPlusSeekedListener = (e: Event) => {
                const detail = (e as CustomEvent<DisneyPlaybackEventDetail>).detail;
                if (detail === undefined || !Number.isFinite(detail.timestampMs)) return;
                this.disneyPlusTimeListener?.(new CustomEvent('asbplayer-disney-plus-time', { detail }));
                asbTrace('playback/binding', 'Observed Disney+ seek completion', {
                    timestampMs: detail.timestampMs,
                    hasRequestId: detail.requestId !== undefined,
                });
                if (!this._isPreviewSeekEvent()) this.playbackEngine.seeked(detail.timestampMs);
                if (detail.requestId !== undefined) {
                    const pending = this.disneyPlusPendingSeeks.get(detail.requestId);
                    if (pending !== undefined) {
                        this.disneyPlusPendingSeeks.delete(detail.requestId);
                        pending.resolve();
                    }
                }
                this.seekedListener?.(new Event('seeked'));
            };
            document.addEventListener('asbplayer-disney-plus-seeked', this.disneyPlusSeekedListener);

            this.disneyPlusSeekCancelledListener = (e: Event) => {
                const requestId = (e as CustomEvent<string>).detail;
                const pending = this.disneyPlusPendingSeeks.get(requestId);
                if (pending === undefined) return;
                asbTrace('playback/binding', 'Cancelled pending Disney+ seek', { hasRequestId: true });
                if (!this._isPreviewSeekEvent()) this.playbackEngine.seekCanceled();
                this.disneyPlusPendingSeeks.delete(requestId);
                pending.resolve();
            };
            document.addEventListener('asbplayer-disney-plus-seek-cancelled', this.disneyPlusSeekCancelledListener);
        }

        if (netflix) {
            this.netflixSeekCancelledListener = () => {
                asbTrace('playback/binding', 'Observed Netflix seek cancellation');
                if (!this._isPreviewSeekEvent()) this.playbackEngine.seekCanceled();
            };
            document.addEventListener('asbplayer-netflix-seek-cancelled', this.netflixSeekCancelledListener);
        }

        this.subtitleController.onMouseOver = (mouseEvent: MouseEvent) => {
            if (
                this.pauseOnHoverMode !== PauseOnHoverMode.disabled &&
                !this.video.paused &&
                !this._disablePauseOnHover
            ) {
                this.pause();
                this.pausedDueToHover = true;

                if (this.mouseMoveListener) {
                    document.removeEventListener('mousemove', this.mouseMoveListener);
                    this.mouseMoveListener = undefined;
                }

                this.mouseMoveListener = (e: MouseEvent) => {
                    if (
                        this._shouldAutoResumeOnSubtitlesMouseOut &&
                        !this.subtitleController.intersects(e.clientX, e.clientY) &&
                        // A captured sentence stays paused while the pointer moves to its actions.
                        !this.livingSubtitleHost?.captured
                    ) {
                        void this.play();
                        this.pausedDueToHover = false;
                    }
                };

                document.addEventListener('mousemove', this.mouseMoveListener);
            }
            this.hoveredToken.handleMouseOver(mouseEvent);
        };
        this.subtitleController.onMouseOut = (mouseEvent: MouseEvent) => this.hoveredToken.handleMouseOut(mouseEvent);
        this.subtitleController.onDisplayedSubtitlesChanged = () => this.livingSubtitleHost?.subtitlesChanged();

        this.previewMediaLifecycleListener = (event: Event) => {
            this._advanceMediaGeneration();
            if (event.type === 'emptied') {
                this._lastPreviewDuration = NaN;
            } else if (Number.isFinite(this.video.duration) && this.video.duration > 0) {
                this._lastPreviewDuration = this.video.duration;
            }
        };
        this.video.addEventListener('emptied', this.previewMediaLifecycleListener);
        this.video.addEventListener('loadstart', this.previewMediaLifecycleListener);
        this.video.addEventListener('loadedmetadata', this.previewMediaLifecycleListener);

        this.previewDurationChangeListener = () => {
            const duration = this.video.duration;
            if (!Number.isFinite(duration) || duration <= 0) {
                return;
            }
            const previous = this._lastPreviewDuration;
            this._lastPreviewDuration = duration;
            if (
                this._durationChangesIndicateNewVideo &&
                Number.isFinite(previous) &&
                Math.abs(duration - previous) > 1
            ) {
                this._advanceMediaGeneration();
            }
        };
        this.video.addEventListener('durationchange', this.previewDurationChangeListener);

        if (this.hasPageScript) {
            const debouncedChangeListener = debounced(
                (videoChanged: boolean) => {
                    void this.videoDataSyncController.requestSubtitles({ kind: 'reload', videoChanged });
                    this._resetSubtitles();
                },
                disneyPlus ? 1000 : 0
            );
            const onMediaChange = (durationChanged: boolean) => {
                const mediaIdentity = mediaSourceIdentity(this.video);
                const sourceChanged = !Object.is(mediaIdentity, this._lastLoadedMetadataMediaIdentity);
                this._lastLoadedMetadataMediaIdentity = mediaIdentity;
                const videoSrc = this.video.src || this._fallbackVideoSrc;
                this._updateRegisteredVideoSrc(videoSrc);
                const sameLocationVideoChanged =
                    (this._videoSrcChangesIndicateNewVideo && sourceChanged) || durationChanged;

                asbTrace('playback/binding', 'Observed media metadata load', {
                    sourceChanged,
                    sameLocationVideoChanged,
                    pickerVisible: this.videoDataSyncController.pickerVisible,
                    alreadySynced: this._synced,
                });

                // Player events (e.g. Hulu blob URL rotation) can fire loadedmetadata
                // without an actual video change. Skip refresh when the picker is open
                // here or subtitles are already synced for it.
                if (
                    this.videoDataSyncController.pickerVisible &&
                    this.videoDataSyncController.openedLocation === window.location.href &&
                    !sameLocationVideoChanged
                ) {
                    return;
                }

                if (this._synced && this._lastSyncedLocation === window.location.href && !sameLocationVideoChanged) {
                    return;
                }

                debouncedChangeListener(sameLocationVideoChanged);
                if (disneyPlus) this.disneyPlusClock.reset();
            };
            this.videoChangeListener = () => onMediaChange(this._episodeDurationChanged());
            this.video.addEventListener('loadedmetadata', this.videoChangeListener);
            // e.g. Prime autoplays the next episode in the same player, URL and blob src: only the duration changes.
            this.durationChangeListener = () => {
                if (this._episodeDurationChanged()) {
                    this._offsetKeyDuration = undefined;
                    onMediaChange(true);
                }
                // Subtitles can load before the duration is known; rekey so the offset isn't saved under a duration-less key.
                else if (
                    this._synced &&
                    this._durationChangesIndicateNewVideo &&
                    this._offsetKeyDuration === undefined
                ) {
                    void this._pinOffsetKeyDuration();
                }
            };
            this.video.addEventListener('durationchange', this.durationChangeListener);
        }

        this.heartbeatInterval = setInterval(() => {
            this._updateRegisteredVideoSrc(this.video.src || this._fallbackVideoSrc);

            const command: VideoToExtensionCommand<VideoHeartbeatMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'heartbeat',
                    subscribed: this.subscribed,
                    synced: this._synced,
                    syncedTimestamp: this._syncedTimestamp,
                    loadedSubtitles: this.subtitleController.subtitles.length > 0,
                    recordAudio:
                        this.subscribed &&
                        this.recordMedia &&
                        this.video.readyState >= HTMLMediaElement.HAVE_METADATA &&
                        this.video.clientWidth > 0 &&
                        this.video.clientHeight > 0,
                    subtitleTracks: buildSubtitleTracks(
                        this.subtitleController.subtitles,
                        this.subtitleController.subtitleFileNames ?? []
                    ),
                },
                src: this._registeredVideoSrc,
            };

            void browser.runtime.sendMessage(command).then(
                (needsPermission) => {
                    if (this.subscribed && typeof needsPermission === 'boolean') {
                        this._tabNeedsCapturePermission = needsPermission;
                        this._updateCapturePermissionNotice(this.recordMedia && needsPermission);
                    }
                },
                () => undefined
            );
        }, 1000);

        window.addEventListener('beforeunload', () => {
            if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
        });

        this.listener = (
            request: any,
            sender: Browser.runtime.MessageSender,
            sendResponse: (response?: any) => void
        ) => {
            if (request.sender === 'asbplayer-extension-to-video' && request.src === this._registeredVideoSrc) {
                switch (request.message.command) {
                    case 'init':
                        this._notifyReady((request.message as InitToVideoMessage).channelId);
                        break;
                    case 'ready':
                        // ignore
                        break;
                    case 'play':
                        void this.play();
                        break;
                    case 'pause':
                        this.pause();
                        break;
                    case 'currentTime': {
                        const currentTimeMessage = request.message as CurrentTimeToVideoMessage;
                        void this.seek(currentTimeMessage.value * 1000);
                        break;
                    }
                    case 'close':
                        // ignore
                        break;
                    case 'subtitleSource': {
                        if (this.applySubtitleSource((request.message as SubtitleSourceToVideoMessage).update)) {
                            this.videoDataSyncController.cancelSubtitleLoad({ clearSubtitles: false });
                        }
                        break;
                    }
                    case 'requestSubtitleSource': {
                        void browser.runtime.sendMessage({
                            sender: 'asbplayer-video',
                            src: this._registeredVideoSrc,
                            message: {
                                command: 'subtitleSource',
                                update: {
                                    type: 'snapshot',
                                    ...this.subtitleStream.sourceSnapshot(),
                                    offset: this.playbackEngine.currentSubtitleOffset,
                                },
                            } satisfies SubtitleSourceMessage,
                        });
                        // Generated annotations are separate from the source snapshot.
                        const annotated = this.subtitleController.subtitles.filter(
                            (subtitle) => subtitle.tokenization !== undefined
                        );
                        if (annotated.length) {
                            void browser.runtime.sendMessage({
                                sender: 'asbplayer-video',
                                src: this._registeredVideoSrc,
                                message: {
                                    command: 'subtitlesUpdated',
                                    updatedSubtitles: annotated,
                                } satisfies SubtitlesUpdatedFromVideoMessage,
                            });
                        }
                        break;
                    }
                    case 'subtitles': {
                        this.videoDataSyncController.cancelSubtitleLoad({ clearSubtitles: false });
                        this._subtitleSource = undefined;
                        const subtitlesMessage = request.message as SubtitlesToVideoMessage;
                        const subtitles: SubtitleModel[] = subtitlesMessage.value;
                        void this._updateSubtitles(
                            subtitles.map((s, index) => ({ ...s, index })),
                            // Keyed by name like the page's own loads; mainTrackOffsetIdentity (name+size) is for the web app player.
                            subtitlesMessage.names || [subtitlesMessage.name]
                        );
                        break;
                    }
                    case 'request-subtitles': {
                        sendResponse({
                            subtitles: this.subtitleController.subtitles,
                            subtitleFileNames: this.subtitleController.subtitleFileNames ?? [],
                        });
                        break;
                    }
                    // This is useful because when we kick off bulk export the side panel needs to know
                    // what subtitle to start from.
                    case 'request-current-subtitle': {
                        const [currentSubtitle] = this.subtitleController.currentSubtitle();
                        sendResponse({
                            currentSubtitle: currentSubtitle,
                            currentSubtitleIndex: currentSubtitle?.index ?? null,
                        });
                        break;
                    }
                    case 'start-bulk-export':
                        void this.bulkExportController.start();
                        break;
                    case 'cancel-bulk-export':
                        void this.bulkExportController.cancel();
                        break;
                    case 'offset': {
                        const offsetMessage = request.message as OffsetToVideoMessage;
                        this.playbackEngine.subtitleOffsetChanged(offsetMessage.value, {
                            notifyPlayer: offsetMessage.echo === true,
                        });
                        break;
                    }
                    case 'playbackRate': {
                        const playbackRateMessage = request.message as PlaybackRateToVideoMessage;
                        this.playbackEngine.playbackRateChanged(playbackRateMessage.value, { notifyBlocked: true });
                        break;
                    }
                    case 'playMode': {
                        const playModeMessage = request.message as PlayModeMessage;
                        this.playbackEngine.togglePlaybackMode(playModeMessage.playMode);
                        break;
                    }
                    case 'subtitleSettings':
                        // ignore
                        break;
                    case 'ankiSettings':
                        // ignore
                        break;
                    case 'miscSettings':
                        // ignore
                        break;
                    case 'settings-updated':
                        void this._refreshSettings();
                        break;
                    case 'copy-subtitle': {
                        const copySubtitleMessage = request.message as CopySubtitleMessage;

                        if (this._synced) {
                            if (
                                copySubtitleMessage.subtitle !== undefined &&
                                copySubtitleMessage.surroundingSubtitles !== undefined
                            ) {
                                const { subtitle, surroundingSubtitles } = copySubtitleMessage;
                                const subtitles = this.subtitleController.subtitles;
                                const selected =
                                    subtitle.index === undefined
                                        ? undefined
                                        : resolveSubtitleReference(subtitles, { ...subtitle, index: subtitle.index });

                                if (
                                    !copySubtitleMessage.isBulkExport &&
                                    selected !== undefined &&
                                    selected.track === subtitle.track &&
                                    selected.originalStart === subtitle.originalStart &&
                                    selected.originalEnd === subtitle.originalEnd &&
                                    sameSubtitleText(selected, subtitle)
                                ) {
                                    void this._copySentence(copySubtitleMessage, selected, surroundingSubtitles);
                                } else {
                                    void this._copySubtitle(copySubtitleMessage);
                                }
                            } else if (
                                // Only a bare shortcut or menu command: API calls bring their own fields and note.
                                Object.keys(copySubtitleMessage).every(
                                    (key) => key === 'command' || key === 'postMineAction'
                                ) &&
                                this.livingSubtitleHost?.mineWord(copySubtitleMessage.postMineAction)
                            ) {
                                // A shortcut with a word in the card mines that card, like its Mine button.
                            } else if (this.subtitleController.subtitles.length > 0) {
                                const [current, currentSurrounding] = this.subtitleController.currentSubtitle();
                                if (current !== null && currentSurrounding !== null) {
                                    void this._copySentence(copySubtitleMessage, current, currentSurrounding);
                                }
                            } else {
                                void this._toggleRecordingMedia(copySubtitleMessage.postMineAction);
                            }

                            void this.mobileVideoOverlayController.updateModel();
                        }
                        break;
                    }
                    case 'toggle-recording':
                        if (this._synced) {
                            void this._toggleRecordingMedia(PostMineAction.showAnkiDialog);
                            void this.mobileVideoOverlayController.updateModel();
                        }
                        break;
                    case 'card-updated':
                    case 'card-exported':
                    case 'card-saved': {
                        const cardMessage = request.message as
                            | CardUpdatedMessage
                            | CardExportedMessage
                            | CardSavedMessage;
                        this._settleLivingSubtitleMine(
                            cardMessage.command === 'card-exported' && cardMessage.exportError
                                ? new Error(cardMessage.exportError)
                                : undefined,
                            { card: cardMessage }
                        );
                        let locKey: string;
                        switch (cardMessage.command) {
                            case 'card-updated':
                                locKey = 'info.updatedCard';
                                this.subtitleController.subtitleAnnotations.ankiCardWasModified();
                                break;
                            case 'card-exported':
                                locKey = 'info.exportedCard';
                                this.subtitleController.subtitleAnnotations.ankiCardWasModified();
                                break;
                            case 'card-saved':
                                locKey = 'info.copiedSubtitle2';
                                break;
                        }
                        this.subtitleController.notification({
                            locKey,
                            replacements: { result: request.message.cardName },
                        });
                        this.ankiUiSavedState = {
                            ...cardMessage,
                            text: cardMessage.text ?? '',
                            definition: cardMessage.definition ?? '',
                            word: cardMessage.word ?? cardMessage.cardName,
                            source: sourceString(this.subtitleFileName(), cardMessage.subtitle.start),
                            url: cardMessage.url ?? '',
                            customFieldValues: cardMessage.customFieldValues ?? {},
                            timestampInterval: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                            initialTimestampInterval: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                            lastAppliedTimestampIntervalToText: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                            lastAppliedTimestampIntervalToAudio: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                            dialogRequestedTimestamp: this.currentTimeMs,
                        };
                        void this.mobileVideoOverlayController.updateModel();
                        break;
                    }
                    case 'card-updated-dialog':
                    case 'card-exported-dialog':
                        this.subtitleController.subtitleAnnotations.ankiCardWasModified();
                        break;
                    case 'save-token-local': {
                        const { track, token, status, states, applyStates, location } =
                            request.message as SaveTokenLocalMessage;
                        void this.subtitleController.subtitleAnnotations.saveTokenLocal(
                            track,
                            token,
                            status,
                            states,
                            applyStates,
                            location
                        );
                        break;
                    }
                    case 'dictionary-build-anki-cache-state': {
                        const state = request.message as DictionaryBuildAnkiCacheStateMessage;
                        this.subtitleController.subtitleAnnotations.buildAnkiCacheStateChange(state);
                        break;
                    }
                    case 'dictionary-build-wanikani-cache-state': {
                        const state = request.message as DictionaryBuildWaniKaniCacheStateMessage;
                        this.subtitleController.subtitleAnnotations.buildWaniKaniCacheStateChange(state);
                        break;
                    }
                    case 'notify-error': {
                        const notifyErrorMessage = request.message as NotifyErrorMessage;
                        this._settleLivingSubtitleMine(new Error(notifyErrorMessage.message));
                        this.subtitleController.notification({
                            locKey: 'info.error',
                            replacements: { message: notifyErrorMessage.message },
                        });
                        break;
                    }
                    case 'recording-started':
                        this.recordingState = RecordingState.started;
                        this._cancelCapturePermissionMine();
                        break;
                    case 'recording-finished':
                        if (
                            this.pendingLivingSubtitleMine?.postMineAction === PostMineAction.none &&
                            this.pendingLivingSubtitleMine !== this._capturePermissionPrompt?.wordMine
                        ) {
                            this._settleLivingSubtitleMine();
                        }
                        this.recordingState = RecordingState.notRecording;
                        this.recordingMediaStartedTimestamp = undefined;

                        switch (this.postMinePlayback) {
                            case PostMinePlayback.remember:
                                if (!this.wasPlayingBeforeRecordingMedia) {
                                    this.pause();
                                } else if (!this.video.paused) {
                                    this.mobileVideoOverlayController.hide();
                                }
                                break;
                            case PostMinePlayback.play:
                                // already playing, don't need to do anything
                                this.mobileVideoOverlayController.hide();
                                break;
                            case PostMinePlayback.pause:
                                this.pause();
                                break;
                        }
                        if (this._mineAwaitingCaptureAccess?.stage === 'starting') {
                            this._mineAwaitingCaptureAccess = undefined;
                        }
                        this._resumeMineAfterCaptureGrant();
                        break;
                    case 'show-anki-ui': {
                        const showAnkiUiMessage = request.message as ShowAnkiUiMessage;
                        this._settleLivingSubtitleMine('dialog', { card: showAnkiUiMessage }); // the dialog owns the card now
                        this._catchAnkiUi(this.ankiUiController.show(this, showAnkiUiMessage));
                        break;
                    }
                    case 'show-card-select-ui': {
                        const showCardSelectUiMessage = request.message as ShowCardSelectUiMessage;
                        this._settleLivingSubtitleMine('dialog', { card: showCardSelectUiMessage });
                        this._catchAnkiUi(this.ankiUiController.showCardSelect(this, showCardSelectUiMessage));
                        break;
                    }
                    case 'show-anki-ui-after-rerecord': {
                        const showAnkiUiAfterRerecordMessage = request.message as ShowAnkiUiAfterRerecordMessage;
                        this._catchAnkiUi(
                            this.ankiUiController.showAfterRerecord(this, showAnkiUiAfterRerecordMessage.uiState)
                        );
                        break;
                    }
                    case 'take-screenshot':
                        if (this._synced) {
                            if (this.ankiUiController.showing) {
                                this._catchAnkiUi(this.ankiUiController.requestRewind(this));
                            } else {
                                void this._takeScreenshot();
                            }
                        }
                        break;
                    case 'stop-preview-tab-capture': {
                        const { sessionId } = request.message as StopPreviewTabCaptureMessage;
                        void this.restoreDockedPreviewPosition(sessionId);
                        break;
                    }
                    case 'prepare-preview-screenshot':
                    case 'restore-preview-screenshot': {
                        const message = request.message as PreviewScreenshotOverlayMessage;
                        const overlay = this._previewScreenshotOverlay;
                        if (!overlay || overlay.requestId !== message.requestId) return;
                        if (message.command === 'prepare-preview-screenshot') {
                            void overlay.prepare().then(sendResponse, () => sendResponse(false));
                            return true;
                        }
                        overlay.restore();
                        sendResponse(true);
                        break;
                    }
                    case 'prepare-mining-screenshot':
                        void this._captureDecodedVideoFrame()
                            .then(async (base64) => {
                                if (base64 === undefined) {
                                    await this._prepareScreenshot();
                                    await this._waitForPaintedFrame(
                                        streamingPreviewPaintTimeoutMs,
                                        this.mediaGeneration
                                    );
                                }
                                sendResponse({ base64 });
                            })
                            .catch(() => sendResponse({}));
                        return true;
                    case 'screenshot-taken': {
                        const screenshotTakenMessage = request.message as ScreenshotTakenMessage;
                        this._finishScreenshot(screenshotTakenMessage.captureId);

                        if (!this.recordingMedia && screenshotTakenMessage.ankiUiState) {
                            this._catchAnkiUi(
                                this.ankiUiController.showAfterRetakingScreenshot(
                                    this,
                                    screenshotTakenMessage.ankiUiState
                                )
                            );
                        }
                        break;
                    }
                    case 'alert':
                        // ignore
                        break;
                    case 'request-active-tab-permission':
                        this._showCapturePermissionPrompt();
                        break;
                    case 'granted-active-tab-permission':
                        if (typeof request.message.requestId === 'string') {
                            void this._finishCapturePermissionPrompt(request.message.requestId);
                        }
                        break;
                    case 'load-subtitles':
                        this.showVideoDataDialog(false);
                        break;
                    case 'start-recording-audio-with-timeout': {
                        const startRecordingAudioWithTimeoutMessage =
                            request.message as StartRecordingAudioWithTimeoutViaCaptureStreamMessage;

                        this._captureStream()
                            .then((stream) =>
                                this._audioRecorder
                                    .stopSafely(true)
                                    .then(() =>
                                        this._audioRecorder.startWithTimeout(
                                            stream,
                                            startRecordingAudioWithTimeoutMessage.timeout,
                                            () => sendResponse({ started: true }),
                                            true
                                        )
                                    )
                            )
                            .then((audioBase64) =>
                                this._sendAudioBase64(
                                    audioBase64,
                                    startRecordingAudioWithTimeoutMessage.requestId,
                                    startRecordingAudioWithTimeoutMessage.encodeAsMp3
                                )
                            )
                            .catch((e) => {
                                sendResponse(startAudioRecordingErrorResponse(e));
                            });
                        return true;
                    }
                    case 'start-recording-audio':
                        this.currentAudioRecordingRequestId = (
                            request.message as StartRecordingAudioViaCaptureStreamMessage
                        ).requestId;
                        this._captureStream()
                            .then((stream) =>
                                this._audioRecorder.stopSafely(true).then(() => this._audioRecorder.start(stream, true))
                            )
                            .then(() => sendResponse({ started: true }))
                            .catch((e) => {
                                sendResponse(startAudioRecordingErrorResponse(e));
                            });
                        return true;
                    case 'stop-recording-audio': {
                        const stopRecordingAudioMessage = request.message as StopRecordingAudioMessage;
                        this._audioRecorder
                            .stop(true)
                            .then((audioBase64) => {
                                sendResponse({ stopped: true });
                                void this._sendAudioBase64(
                                    audioBase64,
                                    this.currentAudioRecordingRequestId!,
                                    stopRecordingAudioMessage.encodeAsMp3
                                );
                            })
                            .catch((e) => {
                                let errorCode: StopRecordingErrorCode;

                                if (e instanceof TimedRecordingInProgressError) {
                                    errorCode = StopRecordingErrorCode.timedAudioRecordingInProgress;
                                } else {
                                    asbError('recording/audio', e);
                                    errorCode = StopRecordingErrorCode.other;
                                }

                                const errorResponse: StopRecordingResponse = {
                                    stopped: false,
                                    error: {
                                        code: errorCode,
                                        message: e.message,
                                    },
                                };
                                sendResponse(errorResponse);
                            });
                        return true;
                    }
                    case 'notification-dialog': {
                        const notificationDialogMessage = request.message as NotificationDialogMessage;
                        void this.notificationController.show(
                            notificationDialogMessage.titleLocKey,
                            notificationDialogMessage.messageLocKey
                        );
                        break;
                    }
                }

                if ('messageId' in request.message) {
                    const ackCommand: VideoToExtensionCommand<AckMessage> = {
                        sender: 'asbplayer-video',
                        message: {
                            command: 'ack-message',
                            messageId: request.message['messageId'],
                        },
                        src: this._registeredVideoSrc,
                    };
                    void browser.runtime.sendMessage(ackCommand);
                }
            }
        };

        browser.runtime.onMessage.addListener(this.listener);
        this.unsubscribeStatisticsSeek = this.dictionary.onRequestStatisticsSeek((timestamp) => {
            void this.seek(timestamp);
        });
        this.unsubscribeStatisticsSubtitleMine = this.dictionary.onRequestStatisticsMineSentences(
            (_mediaId, references) => {
                const reference = references[0];
                if (reference === undefined) return;
                const subtitle = resolveSubtitleReference(this.subtitleController.subtitles, reference);
                if (!subtitle) return;
                const [resolvedSubtitle, resolvedSurroundingSubtitles] = this.subtitleController.subtitleAtIndex(
                    subtitle.index
                );
                if (resolvedSubtitle === null || resolvedSurroundingSubtitles === null) return;
                void this._copySentence(
                    { command: 'copy-subtitle', postMineAction: this.clickToMineDefaultAction },
                    resolvedSubtitle,
                    resolvedSurroundingSubtitles
                );
            }
        );
        this.subscribed = true;
    }

    async _refreshSettings() {
        const subtitleRefreshId = ++this._subtitleRefreshId;
        const subtitleSource = this._subtitleSource;
        asbTrace('playback/binding', 'Refreshing media-owner settings');
        const activeProfile = (await this.settings.activeProfile())?.name;
        const profileChanged = this._lastProfile !== activeProfile;
        this._lastProfile = activeProfile;
        if (profileChanged) this.livingSubtitleHost?.controller.clear(); // a pending Known belongs to the previous profile
        this.playbackEngine.profileChanged(activeProfile);
        const underlyingSettings = await this.settings.getAll();
        const currentSettings = effectiveSettings(underlyingSettings);
        this.playbackEngine.settingsChanged(underlyingSettings);
        this._seekDurationMs = currentSettings.seekDuration * 1000;
        this._speedChangeStep = currentSettings.speedChangeStep;
        this.seekableTracks = currentSettings.seekableTracks;
        this.recordMedia = currentSettings.streamingRecordMedia;
        this.livingSubtitleHost?.setNeedsCapturePermission(this.recordMedia && this._tabNeedsCapturePermission);
        this.takeScreenshot = currentSettings.streamingTakeScreenshot;
        this.cleanScreenshot = currentSettings.streamingTakeScreenshot && currentSettings.streamingCleanScreenshot;
        this.cropScreenshot = currentSettings.streamingCropScreenshot;
        this.imageDelay = currentSettings.streamingScreenshotDelay;
        this.audioPaddingStart = currentSettings.audioPaddingStart;
        this.audioPaddingEnd = currentSettings.audioPaddingEnd;
        this.mediaFragmentFormat = currentSettings.streamingMediaFragmentFormat;
        this.clickToMineDefaultAction = currentSettings.clickToMineDefaultAction;
        this.includeDutchArticleInAnkiWord = currentSettings.includeDutchArticleInAnkiWord;
        this.maxImageWidth = currentSettings.maxImageWidth;
        this.maxImageHeight = currentSettings.maxImageHeight;
        this.trimBlackBars = currentSettings.trimBlackBars;
        this.copyToClipboardOnMine = currentSettings.copyToClipboardOnMine;
        this.alwaysUseSubtitleForSentence = currentSettings.alwaysUseSubtitleForSentence;
        this.alwaysPlayOnSubtitleRepeat = currentSettings.alwaysPlayOnSubtitleRepeat;
        this.pauseOnHoverMode = currentSettings.pauseOnHoverMode;

        this.subtitleController.displaySubtitles = currentSettings.streamingDisplaySubtitles;
        this.subtitleController.bottomSubtitlePositionOffset = currentSettings.subtitlePositionOffset;
        this.subtitleController.topSubtitlePositionOffset = currentSettings.topSubtitlePositionOffset;
        this.subtitleController.setSubtitlesWidth(currentSettings.subtitlesWidth, currentSettings.subtitlesWidthUnit);
        this.subtitleController.surroundingSubtitlesCountRadius = currentSettings.surroundingSubtitlesCountRadius;
        this.subtitleController.surroundingSubtitlesTimeRadius = currentSettings.surroundingSubtitlesTimeRadius;
        this.subtitleController.autoCopyCurrentSubtitle = currentSettings.autoCopyCurrentSubtitle;
        this.subtitleController.dictionaryTrackSettings = currentSettings.dictionaryTracks;
        const wordLookupSource = wordLookupSourceOf(currentSettings);
        // A meaning looked up under the previous provider, language or dictionaries must not stay on screen.
        if (this._wordLookupSource !== undefined && this._wordLookupSource !== wordLookupSource) {
            this.livingSubtitleHost?.controller.closeWord();
        }
        this._wordLookupSource = wordLookupSource;
        this.subtitleController.ankiConnectUrl = currentSettings.ankiConnectUrl;
        this.subtitleController.setAdaptiveWordVisibilityEnabled(
            currentSettings.subtitleVisibility === SubtitleVisibility.whenDue
        );
        this.subtitleController.autoCopyableTracks = currentSettings.autoCopyableTracks;

        const convertNetflixRubyChanged =
            this.subtitleController.convertNetflixRuby !== currentSettings.convertNetflixRuby;
        this.subtitleController.convertNetflixRuby = currentSettings.convertNetflixRuby;

        const subtitleHtmlChanged = this.subtitleController.subtitleHtml !== currentSettings.subtitleHtml;
        this.subtitleController.subtitleHtml = currentSettings.subtitleHtml;

        if (profileChanged) {
            this.subtitleController.subtitleAnnotations.profileChanged(underlyingSettings);
        } else {
            this.subtitleController.subtitleAnnotations.settingsUpdated(underlyingSettings, { force: false });
        }
        this.subtitleController.setSubtitleSettings(currentSettings);

        if (convertNetflixRubyChanged || subtitleHtmlChanged) {
            this.subtitleController.cacheHtml();
        }

        this.subtitleController.refresh();

        this.videoDataSyncController.updateSettings(currentSettings);
        this.ankiUiController.updateSettings(
            {
                ...extractAnkiSettings(currentSettings),
                themeType: currentSettings.themeType,
                lastSelectedAnkiExportMode: currentSettings.lastSelectedAnkiExportMode,
            },
            this.settings
        );
        this.postMinePlayback = currentSettings.postMiningPlaybackState;
        this.keyBindings.setKeyBindSet(this, currentSettings.keyBindSet);
        // A refresh that outlived unbind() must not reattach the host's document listeners.
        if (this.subscribed) {
            this.livingSubtitleHost?.bind({
                language: currentSettings.language,
                themeType: currentSettings.themeType,
                showDictionaryDetails: currentSettings.showDictionaryDetails,
            });
        }

        if (currentSettings.streamingSubsDragAndDrop) {
            this.dragController.bind(this);
        } else {
            this.dragController.unbind();
        }

        this.mobileVideoOverlayController.offsetAnchor =
            currentSettings.subtitleAlignment === 'bottom' ? OffsetAnchor.top : OffsetAnchor.bottom;
        this.mobileVideoOverlayController.enabled = currentSettings.streamingEnableOverlay;
        if (currentSettings.streamingEnableOverlay) {
            void this.mobileVideoOverlayController.updateModel();
        }

        if (
            subtitleSource !== undefined &&
            subtitleSource === this._subtitleSource &&
            subtitleRefreshId === this._subtitleRefreshId &&
            subtitleParsingSettingsKeys.some((key) => subtitleSource.settings[key] !== currentSettings[key])
        ) {
            asbTrace('playback/binding', 'Refreshing subtitles after parsing settings changed', {
                changedSettings: subtitleParsingSettingsKeys.filter(
                    (key) => subtitleSource.settings[key] !== currentSettings[key]
                ),
            });
            subtitleSource.settings = {
                ...subtitleSource.settings,
                subtitleRegexFilter: currentSettings.subtitleRegexFilter,
                subtitleRegexFilterTextReplacement: currentSettings.subtitleRegexFilterTextReplacement,
                subtitleHtml: currentSettings.subtitleHtml,
                convertNetflixRuby: currentSettings.convertNetflixRuby,
            };
            void this._reloadSubtitles(subtitleSource).catch((error) =>
                asbError('video/binding', 'Failed to refresh subtitles:', error)
            );
        }

        await i18nInit(currentSettings.language);
        asbTrace('playback/binding', 'Media-owner settings refreshed', {
            activeProfile,
            seekDurationMs: this._seekDurationMs,
            speedChangeStep: this._speedChangeStep,
            displaySubtitles: currentSettings.streamingDisplaySubtitles,
            disabledSubtitleTracks: this.subtitleController.disabledSubtitleTracks,
            pauseOnHoverMode: this.pauseOnHoverMode,
        });
    }

    unbind() {
        this._previewScreenshotOverlay?.restore();
        this._abortMiningCapture(this._screenshotCaptureId);
        this._clearCapturePermissionPrompt();
        this._mineAwaitingCaptureAccess = undefined;
        this._subtitleSource = undefined;
        asbTrace('playback/binding', 'Unbinding media owner', {
            subscribed: this.subscribed,
            pendingDisneyPlusSeeks: this.disneyPlusPendingSeeks.size,
        });
        if (this.canPlayListener) {
            this.video.removeEventListener('canplay', this.canPlayListener);
            this.canPlayListener = undefined;
        }

        if (this.recordingPauseListener) {
            this.video.removeEventListener('pause', this.recordingPauseListener);
            this.recordingPauseListener = undefined;
        }

        if (this.disneyPlusTimeListener) {
            document.removeEventListener('asbplayer-disney-plus-time', this.disneyPlusTimeListener);
            this.disneyPlusTimeListener = undefined;
        }

        if (this.disneyPlusSeekStartedListener) {
            document.removeEventListener('asbplayer-disney-plus-seek-started', this.disneyPlusSeekStartedListener);
            this.disneyPlusSeekStartedListener = undefined;
        }

        if (this.disneyPlusSeekedListener) {
            document.removeEventListener('asbplayer-disney-plus-seeked', this.disneyPlusSeekedListener);
            this.disneyPlusSeekedListener = undefined;
        }

        if (this.disneyPlusSeekCancelledListener) {
            document.removeEventListener('asbplayer-disney-plus-seek-cancelled', this.disneyPlusSeekCancelledListener);
            this.disneyPlusSeekCancelledListener = undefined;
        }
        if (this.netflixSeekCancelledListener) {
            document.removeEventListener('asbplayer-netflix-seek-cancelled', this.netflixSeekCancelledListener);
            this.netflixSeekCancelledListener = undefined;
        }
        this._cancelDisneyPlusSeeks();

        this._advanceMediaGeneration();
        if (this.previewMediaLifecycleListener) {
            this.video.removeEventListener('emptied', this.previewMediaLifecycleListener);
            this.video.removeEventListener('loadstart', this.previewMediaLifecycleListener);
            this.video.removeEventListener('loadedmetadata', this.previewMediaLifecycleListener);
            this.previewMediaLifecycleListener = undefined;
        }
        if (this.previewDurationChangeListener) {
            this.video.removeEventListener('durationchange', this.previewDurationChangeListener);
            this.previewDurationChangeListener = undefined;
        }

        if (this.videoChangeListener) {
            this.video.removeEventListener('loadedmetadata', this.videoChangeListener);
            this.videoChangeListener = undefined;
        }
        if (this.durationChangeListener) {
            this.video.removeEventListener('durationchange', this.durationChangeListener);
            this.durationChangeListener = undefined;
        }

        if (this.mouseMoveListener) {
            document.removeEventListener('mousemove', this.mouseMoveListener);
            this.mouseMoveListener = undefined;
        }

        if (this.heartbeatInterval) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = undefined;
        }

        if (this.audioVolumeChangeListener) {
            this.video.removeEventListener('volumechange', this.audioVolumeChangeListener);
            this.audioVolumeChangeListener = undefined;
        }

        void this.audioContext?.close();
        this.audioContext = undefined;

        if (this.listener) {
            browser.runtime.onMessage.removeListener(this.listener);
            this.listener = undefined;
        }

        this.unsubscribeStatisticsSeek?.();
        this.unsubscribeStatisticsSeek = undefined;
        this.unsubscribeStatisticsSubtitleMine?.();
        this.unsubscribeStatisticsSubtitleMine = undefined;

        this.playbackEngine.unbind();
        this.subtitleController.unbind();
        this.dragController.unbind();
        this.keyBindings.unbind();
        this.videoDataSyncController.unbind();
        this.ankiUiController.unbind();
        this.mobileVideoOverlayController.unbind();
        this.mobileGestureController.unbind();
        this.notificationController.unbind();
        this.bulkExportController.unbind();
        this.livingSubtitleHost?.unbind();
        this._settleLivingSubtitleMine(new Error('unbound'));
        this.subscribed = false;

        this._notifyVideoDisappeared(this._registeredVideoSrc);
        this._registeredVideoSrc = '';
        this._lastSyncedLocation = undefined;
        asbTrace('playback/binding', 'Media-owner unbind finished');
    }

    private _catchAnkiUi(opening: Promise<unknown>) {
        opening.catch((error) => asbError('anki/ui', 'Failed to open the Anki dialog:', error));
    }

    async _takeScreenshot() {
        if (!this.takeScreenshot) {
            return;
        }

        await this._prepareScreenshot();

        const command: VideoToExtensionCommand<TakeScreenshotFromExtensionMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'take-screenshot',
                ankiUiState: this.ankiUiSavedState,
                ...this._imageCaptureParams,
                subtitleFileName: this.subtitleFileName(),
                mediaTimestamp: this.currentTimeMs,
            },
            src: this._registeredVideoSrc,
        };

        void browser.runtime.sendMessage(command).catch(() => this.controlsController.restoreCaptureStyles());
        this.ankiUiSavedState = undefined;
    }

    private _createLivingSubtitleHost() {
        return new LivingSubtitleHost({
            video: this.video,
            containers: () => this.subtitleController.subtitleContainers(),
            displayed: () => this.subtitleController.displayedSubtitles,
            targetFor: (cue) => ({
                video: this._registeredVideoSrc,
                cue,
                surrounding: this.subtitleController.subtitleAtIndex(cue.index)[1] ?? [],
            }),
            resolve: (target) => {
                if (target.video !== this._registeredVideoSrc) return undefined;
                const cue = resolveSubtitleReference(this.subtitleController.subtitles, target.cue);
                // Progressive transcripts add cues; the card's context must come from the current list too.
                return (
                    cue && { ...target, cue, surrounding: this.subtitleController.subtitleAtIndex(cue.index)[1] ?? [] }
                );
            },
            pause: () => {
                // A captured sentence stays paused: leaving the subtitles must not auto-resume it.
                this.pausedDueToHover = false;
                this.pause();
            },
            mine: (state, postMineAction) => this.mineLivingSubtitle(state, postMineAction),
            lookupContext: (cue) => wordLookupContext(this.subtitleController.subtitles, cue),
            lookup: async (request) =>
                this.lookupWord(
                    request,
                    (await this.settings.getSingle('dictionaryTracks'))[0],
                    backgroundTermDictionaries
                ),
            // Read the profile at the click: _lastProfile lags a switch until _refreshSettings catches up.
            markKnown: (word, lemmas) =>
                saveKnownWord(
                    this.dictionary,
                    async () => (await this.settings.activeProfile())?.name,
                    word,
                    lemmas,
                    (tokens) => this.subtitleController.subtitleAnnotations.tokensWereModified(tokens)
                ),
        });
    }

    private _seekToAdjacentSubtitle(forward: boolean) {
        const subtitle = adjacentSubtitle(
            forward,
            this.currentTimeMs,
            this.subtitleController.subtitles,
            this.seekableTracks
        );

        if (subtitle !== null) {
            void this.seek(subtitle.start);
        }
    }

    /**
     * Mines exactly the captured sentence (no sentence expansion) with the chosen word. Resolves when the export
     * flow reports a card or opens the dialog, not when the request is queued.
     */
    mineLivingSubtitle(
        state: Readonly<LivingSubtitleState>,
        postMineAction = this.clickToMineDefaultAction
    ): Promise<LivingSubtitleMineOutcome> {
        const { target } = state;
        if (!target) return Promise.reject(new Error('No subtitle'));
        if (this.recordMedia && this.recordingMedia) return Promise.reject(new Error('Recording in progress'));
        if (this.pendingLivingSubtitleMine) return Promise.reject(new Error('Mining in progress'));
        let request: PendingLivingSubtitleMine;
        const completion = new Promise<LivingSubtitleMineOutcome>((resolve, reject) => {
            const timeout = setTimeout(
                () => this._settleLivingSubtitleMine(new Error('timeout'), { request }),
                120_000
            );
            request = this.pendingLivingSubtitleMine = {
                postMineAction,
                subtitle: target.cue,
                suspendTimeout: () => clearTimeout(timeout),
                resolve: (outcome) => {
                    clearTimeout(timeout);
                    resolve(outcome);
                },
                reject: (error) => {
                    clearTimeout(timeout);
                    reject(error);
                },
            };
        });
        let sent: Promise<unknown> | undefined;
        this._copySubtitle(
            {
                command: 'copy-subtitle',
                postMineAction,
                subtitle: target.cue,
                surroundingSubtitles: [...target.surrounding],
                ...wordCardFieldValues(state, this.includeDutchArticleInAnkiWord),
            },
            { exactText: true, onSent: (promise) => void (sent = promise) }
        )
            .then(async () => {
                if (sent === undefined) throw new Error('Not sent'); // _copySubtitle skipped it, e.g. recording began
                await sent;
                // With no post-mine action, card-saved is sent only when mining history is on; the request is the
                // whole job, unless recording still has to finish.
                if (postMineAction === PostMineAction.none && !this.recordMedia) {
                    this._settleLivingSubtitleMine('saved', { request });
                }
            })
            .catch((error) => {
                if (this._capturePermissionPrompt?.wordMine === request) return;
                this._settleLivingSubtitleMine(error instanceof Error ? error : new Error(String(error)), { request });
            });
        return completion;
    }

    /**
     * Settles the pending mine. `request`: only if it is still that mine. `card`: only if the event is about its
     * subtitle, so an earlier mine still exporting cannot settle a newer one.
     * shortcut: notify-error, recording-finished and two exports of the same subtitle carry no request id, so they
     * settle whichever mine is pending; thread an id through the background card events if that proves confusing.
     */
    private _settleLivingSubtitleMine(
        result: Error | LivingSubtitleMineOutcome = 'saved',
        { card, request }: { card?: CardModel; request?: PendingLivingSubtitleMine } = {}
    ) {
        const pending = this.pendingLivingSubtitleMine;
        if (request && request !== pending) return;
        if (
            card &&
            pending &&
            (card.subtitle.start !== pending.subtitle.start ||
                card.subtitle.track !== pending.subtitle.track ||
                card.subtitle.text !== pending.subtitle.text)
        ) {
            return;
        }
        this.pendingLivingSubtitleMine = undefined;
        if (result instanceof Error) pending?.reject(result);
        else pending?.resolve(result);
    }

    private _copySentence(message: CopySubtitleMessage, selected: IndexedSubtitleModel, surrounding: SubtitleModel[]) {
        const [subtitle, surroundingSubtitles] = expandToSentence(
            this.subtitleController.subtitles,
            selected.index,
            surrounding
        );
        return this._copySubtitle({
            ...message,
            subtitle: subtitle === selected ? (message.subtitle ?? selected) : subtitle,
            surroundingSubtitles,
        });
    }

    /**
     * `exactText`: the sentence is the subtitle's own text, not every cue across tracks that overlaps it.
     * `onSent`: receives the request once it is sent; it is not called when mining is skipped.
     */
    async _copySubtitle(
        message: CopySubtitleMessage,
        {
            exactText = false,
            onSent,
            retryingCapture = false,
        }: { exactText?: boolean; onSent?: (sent: Promise<unknown>) => void; retryingCapture?: boolean } = {}
    ) {
        const {
            postMineAction,
            subtitle,
            surroundingSubtitles,
            definition,
            word,
            customFieldValues,
            isBulkExport,
            noteId,
        } = message;
        if (!subtitle || !surroundingSubtitles) {
            return;
        }

        if (this.recordMedia && this.recordingMedia) {
            return;
        }

        if (this.copyToClipboardOnMine && !retryingCapture) {
            void navigator.clipboard.writeText(subtitle.text);
        }

        const mediaTimestamp = subtitleTimestampWithDelay(subtitle, this.imageDelay);
        const shouldRecordFrameStrip =
            recordedFrameStripFps > 0 &&
            !isFirefoxBuild &&
            this.recordMedia &&
            this.takeScreenshot &&
            this.mediaFragmentFormat === 'jpeg' &&
            !isBulkExport &&
            (postMineAction === PostMineAction.showAnkiDialog ||
                postMineAction === PostMineAction.showUpdateCardDialog);
        const deferScreenshotPreparation =
            !shouldRecordFrameStrip &&
            this.cleanScreenshot &&
            exactText &&
            this.pendingLivingSubtitleMine !== undefined &&
            this.mediaFragmentFormat === 'jpeg';

        if (this.takeScreenshot && !deferScreenshotPreparation && !shouldRecordFrameStrip) {
            await this._prepareScreenshot();
        }

        if (this.recordMedia && this.recordingMedia) {
            // In case recording state changed during the await above
            return;
        }

        let animatedWebpArmed = false;
        let frameStripRecording: RecordMediaAndForwardSubtitleMessage['frameStripRecording'];
        let captureId: string | undefined;
        const mineSource = this._registeredVideoSrc;
        const mineGeneration = this.mediaGeneration;
        const mineIsCurrent = () =>
            this.subscribed &&
            this.mediaGeneration === mineGeneration &&
            this._registeredVideoSrc === mineSource &&
            (captureId === undefined || this._screenshotCaptureId === captureId);

        if (this.recordMedia) {
            this._mineAwaitingCaptureAccess =
                !retryingCapture && !isFirefoxBuild && !isBulkExport && postMineAction === PostMineAction.showAnkiDialog
                    ? { message, exactText, stage: 'starting' }
                    : undefined;
            this.recordingState = RecordingState.requested;
            this.recordingPostMineAction = postMineAction;
            this.wasPlayingBeforeRecordingMedia = !this.video.paused;
            this.recordingMediaStartedTimestamp = this.currentTimeMs;
            this.recordingMediaWithScreenshot = this.takeScreenshot;

            // Negotiate and open the tab-capture stream before seeking, so it's already flowing by the
            // time playback resumes at the padding-adjusted start (see animated-webp-capture.ts).
            try {
                if (shouldRecordFrameStrip) {
                    const id = uuidv4();
                    captureId = id;
                    this._screenshotCaptureId = id;
                    await this._prepareScreenshot();
                    if (!mineIsCurrent()) return this._abortMiningCapture(id);
                    const armed = await this._armVideoCapture(recordedFrameStripFps, id);
                    if (!mineIsCurrent()) {
                        this._discardFrameStripCapture(id, mineSource);
                        return this._abortMiningCapture(id);
                    }
                    if (armed) {
                        if (this.cleanScreenshot) this.controlsController.hideRecordingControls();
                    } else {
                        this._screenshotCaptureId = undefined;
                        captureId = undefined;
                    }
                } else if (this.takeScreenshot && this.mediaFragmentFormat === 'webp' && !isFirefoxBuild) {
                    animatedWebpArmed = await this._armVideoCapture();
                }

                const start = Math.max(0, subtitle.start - this.audioPaddingStart);
                if (!mineIsCurrent()) return;
                if (captureId !== undefined) {
                    const outcome = await this._seekVideoAndWait(start / 1000, streamingPreviewSeekTimeoutMs, {
                        expectedMediaGeneration: mineGeneration,
                        interrupted: () => !mineIsCurrent(),
                    });
                    if (outcome !== 'seeked' || !mineIsCurrent()) return this._abortMiningCapture(captureId);
                } else {
                    await this.seek(start);
                    if (!mineIsCurrent()) return;
                }
                await this.play();
                if (!mineIsCurrent()) return;
                if (captureId !== undefined) {
                    frameStripRecording = {
                        captureId,
                        fps: recordedFrameStripFps,
                        cropScreenshot: this.cropScreenshot,
                        playbackClock: {
                            mediaTimestampMs: this.currentTimeMs,
                            clockTimestampMs: performance.timeOrigin + performance.now(),
                        },
                    };
                }
            } catch (error) {
                if (mineIsCurrent()) this._abortMiningCapture(captureId);
                throw error;
            }
        }

        let text = message.text;
        if (exactText) {
            text = subtitle.text;
        } else if (this.alwaysUseSubtitleForSentence || !text || subtitle.text.includes(text.trim())) {
            text = extractText(subtitle, surroundingSubtitles);
        }

        const imageDelay = Math.max(0, mediaTimestamp - this.currentTimeMs);

        const command: VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'record-media-and-forward-subtitle',
                subtitle: subtitle,
                surroundingSubtitles: surroundingSubtitles,
                record: this.recordMedia,
                screenshot: this.takeScreenshot,
                url: this.url(subtitle.start, subtitle.end),
                mediaTimestamp,
                subtitleFileName: this.subtitleFileName(subtitle.track),
                postMineAction: postMineAction,
                audioPaddingStart: this.audioPaddingStart,
                audioPaddingEnd: this.audioPaddingEnd,
                imageDelay,
                playbackRate: this.video.playbackRate,
                text,
                definition,
                word,
                customFieldValues,
                isBulkExport,
                noteId,
                animatedWebpArmed,
                frameStripRecording,
                deferScreenshotPreparation,
                ...this._imageCaptureParams,
            },
            src: mineSource,
        };

        const sent = browser.runtime.sendMessage(command);
        onSent?.(sent);
        void sent.catch(() => this._abortMiningCapture(captureId));
    }

    private _resumeMineAfterCaptureGrant() {
        const mine = this._mineAwaitingCaptureAccess;
        if (mine?.stage !== 'permission-granted' || this.recordingMedia) {
            return;
        }

        this._mineAwaitingCaptureAccess = undefined;
        void this._copySubtitle(mine.message, { exactText: mine.exactText, retryingCapture: true });
    }

    // Public helper for controllers to reuse copy-subtitle flow (e.g., bulk export)
    async copySubtitleForBulk(message: CopySubtitleMessage) {
        await this._copySubtitle(message);
    }

    async _toggleRecordingMedia(postMineAction: PostMineAction) {
        if (this.recordingState === RecordingState.requested) {
            return;
        }

        if (this.recordingState === RecordingState.started) {
            const currentTimestamp = this.currentTimeMs;
            const command: VideoToExtensionCommand<StopRecordingMediaMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'stop-recording-media',
                    postMineAction: postMineAction,
                    startTimestamp: this.recordingMediaStartedTimestamp!,
                    endTimestamp: currentTimestamp,
                    playbackRate: this.video.playbackRate,
                    screenshot: this.recordingMediaWithScreenshot,
                    videoDuration: this.video.duration * 1000,
                    url: this.url(this.recordingMediaStartedTimestamp!, currentTimestamp),
                    subtitleFileName: this.subtitleFileName(),
                    ...this._imageCaptureParams,
                    ...this._surroundingSubtitlesAroundInterval(this.recordingMediaStartedTimestamp!, currentTimestamp),
                },
                src: this._registeredVideoSrc,
            };

            void browser.runtime.sendMessage(command);
        } else {
            this.ankiUiSavedState = undefined;

            if (this.takeScreenshot) {
                await this._prepareScreenshot();
            }

            const timestamp = this.currentTimeMs;

            if (this.recordMedia) {
                this.recordingState = RecordingState.requested;
                this.wasPlayingBeforeRecordingMedia = !this.video.paused;
                this.recordingMediaStartedTimestamp = timestamp;
                this.recordingMediaWithScreenshot = this.takeScreenshot;
                this.recordingPostMineAction = postMineAction;

                if (this.video.paused) {
                    try {
                        await this.play();
                    } catch (error) {
                        this.controlsController.restoreCaptureStyles();
                        throw error;
                    }
                }
            }

            const command: VideoToExtensionCommand<StartRecordingMediaMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'start-recording-media',
                    mediaTimestamp: timestamp,
                    record: this.recordMedia,
                    postMineAction: postMineAction,
                    screenshot: this.takeScreenshot,
                    url: this.url(timestamp),
                    subtitleFileName: this.subtitleFileName(),
                    imageDelay: this.imageDelay,
                    ...this._imageCaptureParams,
                },
                src: this._registeredVideoSrc,
            };

            void browser.runtime.sendMessage(command).catch(() => this.controlsController.restoreCaptureStyles());
        }
    }

    private _surroundingSubtitlesAroundInterval(start: number, end: number) {
        return surroundingSubtitlesAroundInterval(
            this.subtitleController.subtitles,
            start,
            end,
            this.ankiUiController.settings!.surroundingSubtitlesCountRadius,
            this.ankiUiController.settings!.surroundingSubtitlesTimeRadius
        );
    }

    private _abortMiningCapture(captureId?: string) {
        if (captureId !== this._screenshotCaptureId) return;
        this._finishScreenshot(captureId);
        this.recordingState = RecordingState.notRecording;
        this.recordingMediaStartedTimestamp = undefined;
        if (captureId !== undefined) this._discardFrameStripCapture(captureId, this._registeredVideoSrc);
    }

    private _discardFrameStripCapture(captureId: string, src: string) {
        const command: VideoToExtensionCommand<ReleaseFrameStripMessage> = {
            sender: 'asbplayer-video',
            src,
            message: { command: 'discard-frame-strip-arm', captureId },
        };
        void browser.runtime.sendMessage(command).catch(() => undefined);
    }

    private _finishScreenshot(captureId?: string) {
        if (captureId !== this._screenshotCaptureId) return;
        this._screenshotCaptureId = undefined;
        this.controlsController.restoreCaptureStyles();
        this.controlsController.show();
        this.livingSubtitleHost?.setScreenshotHidden(false);
        this.subtitleController.forceHideSubtitles = false;
        this.mobileVideoOverlayController.forceHide = false;
    }

    async _prepareScreenshot() {
        this.controlsController.hideScreenshotCursor();
        if (this.cleanScreenshot) {
            this.livingSubtitleHost?.setScreenshotHidden(true);
            this.notificationController.hide();
            this.subtitleController.forceHideSubtitles = true;
            this.mobileVideoOverlayController.forceHide = true;
            await this.controlsController.hide();
        }
    }

    async rerecord(start: number, end: number, uiState: AnkiUiSavedState) {
        if (this.recordingMedia) {
            return;
        }

        const noSubtitles = this.subtitleController.subtitles.length === 0;
        const audioPaddingStart = noSubtitles ? 0 : this.audioPaddingStart;
        const audioPaddingEnd = noSubtitles ? 0 : this.audioPaddingEnd;
        this.recordingPostMineAction = PostMineAction.showAnkiDialog;
        this.recordingState = RecordingState.requested;
        this.recordingMediaStartedTimestamp = this.currentTimeMs;
        const rerecordSeekTargetMs = Math.max(0, start - audioPaddingStart);
        await this.seek(rerecordSeekTargetMs);

        await this.play();

        const command: VideoToExtensionCommand<RerecordMediaMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'rerecord-media',
                duration: end - start,
                uiState: uiState,
                audioPaddingStart: audioPaddingStart,
                audioPaddingEnd: audioPaddingEnd,
                playbackRate: this.video.playbackRate,
                timestamp: start,
                subtitleFileName: this.subtitleFileName(),
            },
            src: this._registeredVideoSrc,
        };

        void browser.runtime.sendMessage(command);
    }

    async seek(timestampMs: number): Promise<void> {
        if (this._previewCaptureInFlight) {
            const generation = this.mediaGeneration;
            await this._previewCaptureInFlight;
            if (!this.subscribed || generation !== this.mediaGeneration) return;
        }
        await this._seekMedia(timestampMs, true);
    }

    private async _seekMedia(timestampMs: number, nudge: boolean): Promise<void> {
        const clampedTimestampMs = clampMediaTimestamp(
            timestampMs,
            disneyPlus ? undefined : this.video.duration * 1000
        );

        asbTrace('playback/binding', 'Seeking media owner', {
            requestedTimestampMs: timestampMs,
            clampedTimestampMs,
            route: netflix ? 'netflix' : disneyPlus ? 'disney-plus' : isHboMax ? 'hbo-player-api' : 'video-element',
        });

        if (netflix) {
            document.dispatchEvent(
                new CustomEvent('asbplayer-netflix-seek', {
                    detail: clampedTimestampMs,
                })
            );
        } else if (disneyPlus) {
            // Disney+ ignores direct video.currentTime writes; drive the player API
            // instead. detail is absolute content time in milliseconds.
            const requestId = uuidv4();
            await new Promise<void>((resolve) => {
                const timeout = setTimeout(() => {
                    const pending = this.disneyPlusPendingSeeks.get(requestId);
                    if (pending === undefined) return;
                    this.disneyPlusPendingSeeks.delete(requestId);
                    document.dispatchEvent(
                        new CustomEvent('asbplayer-disney-plus-seek-cancelled', { detail: requestId })
                    );
                    asbTrace('playback/binding', 'Disney+ seek timed out', { clampedTimestampMs });
                    resolve();
                }, disneyPlusSeekTimeoutMs);
                this.disneyPlusPendingSeeks.set(requestId, {
                    requestId,
                    resolve: () => {
                        clearTimeout(timeout);
                        resolve();
                    },
                });
                document.dispatchEvent(
                    new CustomEvent('asbplayer-disney-plus-seek', {
                        detail: { requestId, timestampMs: clampedTimestampMs },
                    })
                );
            });
        } else if (!(crunchyroll && this._seekCrunchyroll(clampedTimestampMs / 1000))) {
            if (isHboMax) {
                const handled = !this.video.dispatchEvent(
                    new CustomEvent('asbplayer-hbo-max-seek', {
                        detail: clampedTimestampMs,
                        bubbles: true,
                        composed: true,
                        cancelable: true,
                    })
                );
                if (!handled) this.video.currentTime = clampedTimestampMs / 1000; // Avoid the extra nudge seek on HBO even when the player API is unavailable.
            } else if (nudge) {
                seekWithNudge(this.video, clampedTimestampMs / 1000);
            } else {
                this.video.currentTime = clampedTimestampMs / 1000;
            }
        }
    }

    private _seekCrunchyroll(timestampSeconds: number) {
        // Crunchyroll stalls on backward video.currentTime writes. The page script cancels the event if it seeked.
        return !document.dispatchEvent(
            new CustomEvent('asbplayer-crunchyroll-seek', { detail: timestampSeconds, cancelable: true })
        );
    }

    async play() {
        if (this._previewCaptureInFlight) {
            const generation = this.mediaGeneration;
            const pauseRequests = this._pauseRequests;
            await this._previewCaptureInFlight;
            if (!this.subscribed || generation !== this.mediaGeneration || pauseRequests !== this._pauseRequests) {
                return;
            }
        }
        asbTrace('playback/binding', 'Requesting media playback', {
            currentTimeMs: this.currentTimeMs,
            paused: this.video.paused,
            route: netflix ? 'netflix' : disneyPlus ? 'disney-plus' : 'video-element',
        });
        if (netflix) {
            await this._playNetflix();
            return;
        }

        if (disneyPlus) {
            await this._playDisneyPlus();
            return;
        }

        try {
            await this.video.play();
        } catch {
            // Ignore exception

            if (this.video.readyState !== HTMLMediaElement.HAVE_ENOUGH_DATA) {
                // Deal with Amazon Prime player pausing in the middle of play, without loss of generality
                return new Promise((resolve, reject) => {
                    const listener = () => {
                        void (async () => {
                            const retries = 3;

                            for (let i = 0; i < retries; ++i) {
                                try {
                                    await this.video.play();
                                    break;
                                } catch (ex2) {
                                    asbError('video/binding', ex2);
                                }
                            }

                            resolve(undefined);
                            this.video.removeEventListener('canplay', listener);
                        })().catch(reject);
                    };

                    this.video.addEventListener('canplay', listener);
                });
            }
        }
    }

    _playNetflix() {
        return new Promise((resolve) => {
            const listener = () => {
                this.video.removeEventListener('play', listener);
                this.video.removeEventListener('playing', listener);
                resolve(undefined);
            };

            this.video.addEventListener('play', listener);
            this.video.addEventListener('playing', listener);
            document.dispatchEvent(new CustomEvent('asbplayer-netflix-play'));
            if (!this.video.paused) listener();
        });
    }

    _playDisneyPlus() {
        document.dispatchEvent(new CustomEvent('asbplayer-disney-plus-play'));

        // If already playing, the play/playing events won't fire, so resolve immediately
        // to avoid hanging (e.g. during mining where the video is already playing).
        if (!this.video.paused) {
            return Promise.resolve(undefined);
        }

        return new Promise((resolve) => {
            const listener = () => {
                this.video.removeEventListener('play', listener);
                this.video.removeEventListener('playing', listener);
                resolve(undefined);
            };

            this.video.addEventListener('play', listener);
            this.video.addEventListener('playing', listener);
        });
    }

    pause() {
        this._pauseRequests++;
        asbTrace('playback/binding', 'Requesting media pause', {
            currentTimeMs: this.currentTimeMs,
            paused: this.video.paused,
            route: netflix ? 'netflix' : disneyPlus ? 'disney-plus' : 'video-element',
        });
        if (netflix) {
            document.dispatchEvent(new CustomEvent('asbplayer-netflix-pause'));
            return;
        }

        if (disneyPlus) {
            document.dispatchEvent(new CustomEvent('asbplayer-disney-plus-pause'));
            return;
        }

        this.video.pause();
    }

    showVideoDataDialog(openedFromMiningCommand: boolean, fromAsbplayerId?: string) {
        void this.videoDataSyncController.show({
            reason: openedFromMiningCommand ? VideoDataUiOpenReason.miningCommand : VideoDataUiOpenReason.userRequested,
            fromAsbplayerId,
        });
    }

    async cropAndResize(tabImageDataUrl: string): Promise<string> {
        const rect = this.video.getBoundingClientRect();
        const maxWidth = this.maxImageWidth;
        const maxHeight = this.maxImageHeight;
        // Thumbnail for identifying the video, not a card image, so bars are left as-is
        return cropAndResize(maxWidth, maxHeight, rect, tabImageDataUrl, false);
    }

    /**
     * Loads selected tracks; each group's fileParts belong to one track, and
     * group order defines track indexes. Parses locally or delegates to the app
     * according to the subtitle-list preference. Local loading also syncs files
     * to an already-synced app, or the app explicitly named by syncWithAsbplayerId.
     */
    async loadSubtitles(
        tracks: LoadableSubtitleTrack[],
        { syncWithAsbplayerId, signal }: { syncWithAsbplayerId?: string; signal?: AbortSignal } = {}
    ) {
        this._subtitleSource = undefined;
        if (!signal) this.videoDataSyncController.cancelSubtitleLoad({ clearSubtitles: true });
        const {
            streamingSubtitleListPreference,
            subtitleRegexFilter,
            subtitleRegexFilterTextReplacement,
            subtitleHtml,
            convertNetflixRuby: convertNetflixRuby,
        } = await this.settings.get([
            'streamingSubtitleListPreference',
            'subtitleRegexFilter',
            'subtitleRegexFilterTextReplacement',
            'subtitleHtml',
            'convertNetflixRuby',
        ]);
        const syncWithAsbplayerTab = async (withSyncedAsbplayerOnly: boolean, withAsbplayerId: string | undefined) => {
            // The existing sync protocol carries a flat file list. Include each
            // file's group index so the app can reconstruct the selected tracks.
            const syncMessage: VideoToExtensionCommand<ExtensionSyncMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'sync',
                    subtitles: (
                        await Promise.all(
                            tracks.map(async ({ fileParts }, track) =>
                                Promise.all(
                                    // Preserve empty selected slots for clients receiving serialized files.
                                    (fileParts.length ? fileParts : [new File([], '.srt')]).map(
                                        async (subtitleSourceFile) => ({
                                            name: subtitleSourceFile.name,
                                            base64: bufferToBase64(await subtitleSourceFile.arrayBuffer()),
                                            track,
                                        })
                                    )
                                )
                            )
                        )
                    ).flat(),
                    // Older app versions only understand the all-files flattening flag.
                    flatten: tracks.some(({ fileParts }) => fileParts.length > 1),
                    withSyncedAsbplayerOnly,
                    withAsbplayerId,
                },
                src: this._registeredVideoSrc,
            };
            signal?.throwIfAborted();
            await browser.runtime.sendMessage(syncMessage);
        };

        switch (streamingSubtitleListPreference) {
            case SubtitleListPreference.noSubtitleList: {
                const source: SubtitleSource = {
                    tracks: tracks.map(({ fileParts }) => ({ fileParts: [...fileParts] })),
                    settings: {
                        subtitleRegexFilter,
                        subtitleRegexFilterTextReplacement,
                        subtitleHtml,
                        convertNetflixRuby,
                    },
                    offset: 0,
                };
                const subtitles = await this._parseSubtitles(source);

                // Order is important: sync with tab first, then update our subtitle controller
                // since the subtitle controller may send coloring messages as soon as it gets
                // the new subtitles, and the tab needs to have the new subtitles loaded before
                // receiving their colors.

                // If target asbplayer is not specified, then sync with any already-synced asbplayer
                // Otherwise, sync with the target asbplayer.

                const withSyncedAsbplayerOnly = syncWithAsbplayerId === undefined;
                try {
                    await syncWithAsbplayerTab(withSyncedAsbplayerOnly, syncWithAsbplayerId);
                } catch (error) {
                    asbWarn('video/binding', 'Failed to sync with asbplayer tab when loading subtitles:', error);
                }

                signal?.throwIfAborted();
                this._subtitleSource = source;
                await this._updateSubtitles(
                    subtitles,
                    tracks.map(({ fileParts }) => {
                        const firstFilePart = fileParts[0];
                        return firstFilePart?.name ?? '';
                    })
                );
                break;
            }
            case SubtitleListPreference.app:
                await syncWithAsbplayerTab(false, undefined);
                break;
        }
    }

    /**
     * The producer stays with the video in either list mode; app mode opens a list consuming its updates.
     */
    async loadProgressiveSubtitles(
        tracks: LoadableSubtitleTrack[],
        pending: readonly Pick<SubtitleSourceState, 'track' | 'loadId' | 'name'>[],
        signal: AbortSignal,
        { isNewSource, syncWithAsbplayerId }: { isNewSource: boolean; syncWithAsbplayerId?: string }
    ): Promise<void> {
        const settings = await this.settings.getAll();
        const subtitles = await this._parseSubtitles({
            tracks,
            settings,
            offset: 0,
        });
        signal.throwIfAborted();
        const source = new SubtitleStream();
        source.replace(
            subtitles,
            tracks.map(({ fileParts }) => fileParts[0]?.name ?? '')
        );
        for (const track of pending) source.update({ type: 'start', ...track });
        await browser.runtime.sendMessage({
            sender: 'asbplayer-video',
            src: this._registeredVideoSrc,
            message: {
                command: 'sync',
                subtitles: [],
                subtitleSource: { tracks: source.sourceStates() },
                withSyncedAsbplayerOnly:
                    settings.streamingSubtitleListPreference === SubtitleListPreference.noSubtitleList &&
                    syncWithAsbplayerId === undefined,
                withAsbplayerId: syncWithAsbplayerId,
            } satisfies ExtensionSyncMessage,
        });
        signal.throwIfAborted();
        this.updateSubtitleSource({ type: 'snapshot', ...source.sourceSnapshot() }, { isNewSource });
    }

    private async _parseSubtitles(source: SubtitleSource) {
        const settings = source.settings;
        const reader = new SubtitleReader({
            regexFilter: settings.subtitleRegexFilter,
            regexFilterTextReplacement: settings.subtitleRegexFilterTextReplacement,
            subtitleHtml: settings.subtitleHtml,
            convertNetflixRuby: settings.convertNetflixRuby,
            pgsParserWorkerFactory,
        });
        const subtitles = await reader.subtitles(source.tracks);
        return subtitles.map((subtitle, index) => ({
            ...subtitle,
            start: subtitle.start + source.offset,
            end: subtitle.end + source.offset,
            originalStart: subtitle.start,
            originalEnd: subtitle.end,
            index,
        }));
    }

    private async _reloadSubtitles(source: SubtitleSource) {
        const settings = source.settings;
        const subtitles = await this._parseSubtitles(source);
        const sourceChanged = this._subtitleSource !== source;
        const settingsChanged = source.settings !== settings;
        if (sourceChanged || settingsChanged) {
            asbTrace('playback/binding', 'Discarded subtitle refresh', { sourceChanged, settingsChanged });
            return;
        }
        const subtitleFileNames = this.subtitleController.subtitleFileNames ?? [];
        const nonEmptyTrackIndexes = this._nonEmptyTrackIndexes(subtitles);
        asbTrace('playback/binding', 'Reloading media-owner subtitles', {
            subtitleCount: subtitles.length,
            trackCount: nonEmptyTrackIndexes.length,
            fileCount: source.tracks.reduce((count, { fileParts }) => count + fileParts.length, 0),
            subtitleFileNames,
            subtitleCountsByTrack: source.tracks.map(
                (_, track) => subtitles.filter((subtitle) => subtitle.track === track).length
            ),
        });
        this.subtitleStream.replace(
            subtitles,
            subtitleFileNames,
            mainSubtitleOffsetIdentity(this.subtitleStream.sourceStates())
        );
        this.subtitleController.subtitles = [...this.subtitleStream.snapshot().subtitles];
        this.subtitleController.cacheHtml();
        this.subtitleController.refreshCurrentSubtitle = true;

        this.playbackEngine.playbackPositionKeysChanged(
            this._playbackPositionKeys(nonEmptyTrackIndexes, subtitleFileNames),
            { isNewSource: false }
        );
        this.subtitlesChanged();

        this.ankiUiSavedState = undefined;
        void this.mobileVideoOverlayController.updateModel();
    }

    /** Seals retained tracks whose producers were interrupted by a failed reload. */
    failSubtitleLoad(error: string): void {
        for (const { track, loadId, status } of this.subtitleStream.sourceStates()) {
            if (status === 'loading') this.updateSubtitleSource({ type: 'failed', track, loadId, error });
        }
    }

    /** Entry point for progressive producers owned by this video binding. */
    updateSubtitleSource(update: SubtitleSourceUpdate, options?: { isNewSource: boolean }): void {
        if (!this.applySubtitleSource(update, options)) return;
        void browser.runtime.sendMessage({
            sender: 'asbplayer-video',
            src: this._registeredVideoSrc,
            message: {
                command: 'subtitleSource',
                update:
                    update.type === 'snapshot'
                        ? { ...update, offset: this.playbackEngine.currentSubtitleOffset }
                        : update,
            } satisfies SubtitleSourceMessage,
        });
    }

    private applySubtitleSource(
        update: SubtitleSourceUpdate,
        { isNewSource }: { isNewSource: boolean } = { isNewSource: update.type === 'start' }
    ): boolean {
        if (!this.subtitleStream.update(update)) return false;
        this._subtitleSource = undefined;
        const snapshot = this.subtitleStream.snapshot();
        const initialized = update.type === 'start' || update.type === 'snapshot';
        if (initialized) void this._selectSubtitleOffset();
        const subtitles = displaySubtitleSnapshot(
            snapshot,
            this.subtitleController.subtitles,
            this.playbackEngine.currentSubtitleOffset
        );
        this.subtitleController.setSourceSubtitles(subtitles, snapshot.tracks);
        const names = subtitleSourceNames(snapshot.tracks);
        this.subtitleController.subtitleFileNames = names;
        if (initialized && isNewSource) this.playbackEngine.dismissPlaybackPosition(); // Cancel the previous resume before new cues can satisfy it, then evaluate the new source's bounds
        this.subtitlesChanged();
        if (initialized) {
            this.playbackEngine.playbackPositionKeysChanged(
                this._playbackPositionKeys(
                    snapshot.tracks.map((track) => track.track),
                    names
                ),
                { isNewSource }
            );
            this.ankiUiSavedState = undefined;
            this._syncedTimestamp = Date.now();
            this._lastSyncedLocation = window.location.href;
        }
        this._synced = true;
        if (update.type === 'failed') {
            asbError('playback/subtitles', 'Progressive subtitle source failed', {
                track: update.track,
                loadId: update.loadId,
                error: update.error,
            });
            this.subtitleController.notification({ locKey: 'info.error', replacements: { message: update.error } });
        }
        void this.mobileVideoOverlayController.updateModel();
        return true;
    }

    private _updateSubtitles(subtitles: IndexedSubtitleModel[], subtitleFileNames: string[]) {
        this.subtitleStream.replace(subtitles, subtitleFileNames);
        const offsetRestore = this._selectSubtitleOffset();
        const offset = this.playbackEngine.currentSubtitleOffset;
        if (this._subtitleSource) this._subtitleSource.offset = offset;
        subtitles = this.subtitleStream.snapshot().subtitles.map((subtitle) => ({
            ...subtitle,
            start: subtitle.originalStart + offset,
            end: subtitle.originalEnd + offset,
        }));
        asbTrace('playback/binding', 'Updating media-owner subtitles', {
            subtitleCount: subtitles.length,
            trackCount: this._nonEmptyTrackIndexes(subtitles).length,
            // Files are unavailable when receiving already-parsed cues from the app.
            fileCount: this._subtitleSource?.tracks.reduce((count, { fileParts }) => count + fileParts.length, 0),
            subtitleFileNames,
            subtitleCountsByTrack: subtitleFileNames.map(
                (_, track) => subtitles.filter((subtitle) => subtitle.track === track).length
            ),
        });
        this.subtitleController.subtitles = subtitles;
        this.subtitleController.subtitleFileNames = subtitleFileNames;
        this.subtitleController.cacheHtml();

        const nonEmptyTrackIndexes = this._nonEmptyTrackIndexes(subtitles);
        this.playbackEngine.playbackPositionKeysChanged(
            this._playbackPositionKeys(nonEmptyTrackIndexes, subtitleFileNames),
            { isNewSource: true }
        );
        this.subtitlesChanged();

        this.subtitleController.showLoadedMessage(nonEmptyTrackIndexes);
        this.ankiUiSavedState = undefined;
        this._synced = true;
        this._syncedTimestamp = Date.now();
        this._lastSyncedLocation = window.location.href;

        if (this.video.paused) {
            this.mobileVideoOverlayController.show();
        }

        void this.mobileVideoOverlayController.updateModel();

        if (!isMobile && subtitles.length > 0) {
            void this.settings
                .get(['streamingDisplaySubtitles', 'keyBindSet'])
                .then(({ streamingDisplaySubtitles, keyBindSet }) => {
                    if (!streamingDisplaySubtitles && keyBindSet.toggleSubtitles.keys) {
                        this.subtitleController.notification({
                            locKey: 'info.toggleSubtitlesShortcut',
                            replacements: {
                                keys: keyBindSet.toggleSubtitles.keys,
                            },
                        });
                    }
                })
                .catch((error) => asbError('video/binding', 'Failed to check subtitle display settings:', error));
        }

        void shouldShowUpdateAlert()
            .then(async (shouldShowUpdateAlert) => {
                if (shouldShowUpdateAlert) {
                    await this.notificationController.updateAlert(browser.runtime.getManifest().version);
                }
            })
            .catch((error) => asbError('video/binding', 'Failed to show the update alert:', error));
        return offsetRestore;
    }

    private _playbackPositionKeys(nonEmptyTrackIndexes: number[], subtitleFileNames: string[]): string[] {
        return nonEmptyTrackIndexes.map((track) => subtitleFileNames[track]).filter((fileName) => fileName);
    }

    private _selectSubtitleOffset() {
        const basename = this.videoDataSyncController.videoBasename;
        const mediaUrl = mediaSourceUrl(this.video);
        // Object URLs rotate between player sessions. Site metadata and the page URL identify those videos.
        const directMediaUrl =
            (!basename || this._videoSrcChangesIndicateNewVideo) && mediaUrl && /^https?:/.test(mediaUrl)
                ? subtitleOffsetPageIdentity(mediaUrl.split('#')[0]) // Media fragments like #t=120 aren't a different video.
                : undefined;
        // Tracks are keyed by name: progressive loads don't know the file size up front.
        // Autoplayed episodes can share URL and track name, so duration tells them apart.
        // Pinned per episode so small duration fluctuations don't move the key.
        this._offsetKeyDuration ??=
            this._durationChangesIndicateNewVideo && Number.isFinite(this.video.duration)
                ? Math.round(this.video.duration)
                : undefined;
        const duration = this._offsetKeyDuration;
        const videoIdentity = JSON.stringify([
            subtitleOffsetPageIdentity(window.location.href),
            directMediaUrl,
            basename ?? (directMediaUrl ? undefined : subtitleOffsetTitleIdentity(document.title)),
            duration,
        ]);
        return this.playbackEngine.subtitleOffsetKeyChanged(
            subtitleOffsetKey(videoIdentity, mainSubtitleOffsetIdentity(this.subtitleStream.sourceStates()))
        );
    }

    private async _pinOffsetKeyDuration() {
        const offset = this.playbackEngine.currentSubtitleOffset;
        await this._selectSubtitleOffset();
        // Nothing saved under the pinned key: keep the offset chosen before the duration was known.
        if (offset !== 0 && this.playbackEngine.currentSubtitleOffset === 0) {
            this.playbackEngine.subtitleOffsetChanged(offset, { notifyPlayer: true });
        }
    }

    private _nonEmptyTrackIndexes(subtitles: IndexedSubtitleModel[]): number[] {
        const nonEmptyTrackIndex: number[] = [];
        for (const subtitle of subtitles) {
            if (!nonEmptyTrackIndex.includes(subtitle.track)) nonEmptyTrackIndex.push(subtitle.track);
        }
        return nonEmptyTrackIndex;
    }

    private _episodeDurationChanged() {
        if (!this._durationChangesIndicateNewVideo) return false;
        const previous = this._lastEpisodeDuration;
        const duration = this.video.duration;
        if (!Number.isFinite(duration) || duration <= 0) return false;
        this._lastEpisodeDuration = duration;
        return Number.isFinite(previous) && Math.abs(duration - previous) > 1;
    }

    private _resetSubtitles() {
        this._advanceMediaGeneration();
        this._cancelCapturePermissionMine();
        this.subtitleStream.replace([], []);
        this._offsetKeyDuration = undefined;
        this._subtitleSource = undefined;
        asbTrace('playback/binding', 'Resetting media-owner subtitles', {
            previousSubtitleCount: this.subtitleController.subtitles.length,
        });
        this.subtitleController.reset();
        void this.playbackEngine.subtitleOffsetKeyChanged(undefined);
        this.playbackEngine.playbackPositionKeysChanged([], { isNewSource: true });
        this.playbackEngine.subtitlesChanged([], { sources: [] });
        this.ankiUiSavedState = undefined;
        this._synced = false;
        this._syncedTimestamp = undefined;
        this._lastSyncedLocation = undefined;
        this.mobileVideoOverlayController.disposeOverlay();
    }

    private _updateRegisteredVideoSrc(src: string) {
        if (src === this._registeredVideoSrc) return;
        this._previewScreenshotOverlay?.restore();
        this._abortMiningCapture(this._screenshotCaptureId);
        this._cancelCapturePermissionMine();
        asbTrace('playback/binding', 'Media source identity changed', {
            hadPreviousSource: this._registeredVideoSrc.length > 0,
            hasNextSource: src.length > 0,
        });
        this._notifyVideoDisappeared(this._registeredVideoSrc);
        this._registeredVideoSrc = src;
        this._advanceMediaGeneration();
    }

    private _notifyVideoDisappeared(src: string | undefined) {
        if (src === undefined) return;
        asbTrace('playback/binding', 'Notifying media source disappearance', {
            hasSource: src.length > 0,
        });
        const command: VideoToExtensionCommand<VideoDisappearedMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'video-disappeared',
            },
            src,
        };
        void browser.runtime.sendMessage(command);
    }

    private _cancelDisneyPlusSeeks(): void {
        for (const [requestId, pending] of this.disneyPlusPendingSeeks) {
            document.dispatchEvent(new CustomEvent('asbplayer-disney-plus-seek-cancelled', { detail: requestId }));
            if (this.disneyPlusPendingSeeks.delete(requestId)) pending.resolve();
        }
    }

    private _captureStream(): Promise<MediaStream> {
        return new Promise((resolve, reject) => {
            const existingStream = this._existingActiveAudioStream();

            if (existingStream !== undefined) {
                resolve(existingStream);
                return;
            }

            try {
                let stream: MediaStream | undefined;

                let usedMozCapture = false;

                if (typeof (this.video as any).captureStream === 'function') {
                    // Introduced in Firefox 149
                    stream = (this.video as any).captureStream();
                } else if (typeof (this.video as any).mozCaptureStreamUntilEnded === 'function') {
                    stream = (this.video as any).mozCaptureStreamUntilEnded();
                    usedMozCapture = true;
                }

                if (stream === undefined) {
                    reject(new Error('Unable to capture stream from audio'));
                    return;
                }

                const audioStream = new MediaStream();

                for (const track of stream.getVideoTracks()) {
                    track.stop();
                }

                for (const track of stream.getAudioTracks()) {
                    if (track.enabled) {
                        audioStream.addTrack(track);
                    }
                }

                let recordingStream = audioStream;

                if (usedMozCapture) {
                    // mozCaptureStreamUntilEnded diverts audio away from speakers,
                    // so route it back via AudioContext to keep audio audible
                    const audioContext = new AudioContext();
                    const source = audioContext.createMediaStreamSource(audioStream);
                    source.connect(audioContext.destination);
                    this.audioContext = audioContext;
                } else {
                    // captureStream() captures at raw volume, independent of video.volume.
                    // Apply video.volume via a GainNode so the recording level matches what the user hears.
                    const audioContext = new AudioContext();
                    const source = audioContext.createMediaStreamSource(audioStream);
                    const gainNode = audioContext.createGain();
                    gainNode.gain.value = this.video.muted ? 0 : this.video.volume;
                    const destination = audioContext.createMediaStreamDestination();
                    source.connect(gainNode);
                    gainNode.connect(destination);

                    const volumeChangeListener = () => {
                        gainNode.gain.value = this.video.muted ? 0 : this.video.volume;
                    };
                    this.video.addEventListener('volumechange', volumeChangeListener);
                    this.audioContext = audioContext;
                    this.audioVolumeChangeListener = volumeChangeListener;
                    recordingStream = destination.stream;
                }

                this.audioStream = recordingStream;
                resolve(recordingStream);
            } catch (e) {
                reject(e);
            }
        });
    }

    private _existingActiveAudioStream() {
        if (this.audioStream === undefined) {
            return undefined;
        }

        return this.audioStream.active ? this.audioStream : undefined;
    }

    // Has the tab-capture stream opened (in the offscreen document) right now, before the mining seek, instead of
    // leaving that to happen afterward (which is slow enough to clip the start of the clip once the seek jumps back
    // to the padding-adjusted mining start). Returns whether the capture was armed - the recorder opens one itself
    // if not.
    private async _armVideoCapture(frameStripFps?: number, captureId?: string): Promise<boolean> {
        try {
            const prepareCommand: VideoToExtensionCommand<PrepareAnimatedWebpRecordingMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'prepare-animated-webp-recording',
                    ...this._imageCaptureParams,
                    frameStripFps,
                    captureId,
                },
                src: this._registeredVideoSrc,
            };
            const response: PrepareAnimatedWebpRecordingResponse = await browser.runtime.sendMessage(prepareCommand);
            return response.armed;
        } catch (e) {
            asbError('recording/prepare-animated-webp', e);
            return false;
        }
    }

    private async _sendAudioBase64(base64: string, requestId: string, encodeAsMp3: boolean) {
        if (encodeAsMp3) {
            const encodeMp3Command: VideoToExtensionCommand<EncodeMp3InServiceWorkerMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'encode-mp3',
                    base64,
                    extension: 'webm',
                },
                src: this._registeredVideoSrc,
            };
            base64 = await browser.runtime.sendMessage(encodeMp3Command);
        }

        const command: VideoToExtensionCommand<AudioBase64Message> = {
            sender: 'asbplayer-video',
            message: {
                command: 'audio-base64',
                base64,
                requestId,
            },
            src: this._registeredVideoSrc,
        };

        void browser.runtime.sendMessage(command);
    }

    private _showCapturePermissionPrompt() {
        if (this._capturePermissionPrompt !== undefined) return;
        const wordMine = this.pendingLivingSubtitleMine;
        if (wordMine !== undefined) {
            this._mineAwaitingCaptureAccess = undefined;
            wordMine.suspendTimeout();
        } else if (this._mineAwaitingCaptureAccess?.stage === 'starting') {
            this._mineAwaitingCaptureAccess.stage = 'permission-requested';
        }

        const requestId = uuidv4();
        const onClose = () => {
            if (this._capturePermissionPrompt?.requestId !== requestId) return;
            this._mineAwaitingCaptureAccess = undefined;
            this._clearCapturePermissionPrompt();
        };
        this.notificationController.onClose = onClose;
        this.subtitleController.clearNotification('activeTabPermissionRequest.prompt');
        const ready = this.notificationController
            .show('activeTabPermissionRequest.title', 'activeTabPermissionRequest.prompt')
            .catch((error) => {
                onClose();
                asbError('permissions', error);
            });
        this._capturePermissionPrompt = { requestId, ready, onClose, wordMine };
        this._notifyRequestingActiveTabPermission(requestId, true);
    }

    private _updateCapturePermissionNotice(needsPermission: boolean) {
        this.livingSubtitleHost?.setNeedsCapturePermission(needsPermission);
        const locKey = 'activeTabPermissionRequest.prompt';
        if (!needsPermission) {
            this.subtitleController.clearNotification(locKey);
        } else if (!this._showedCapturePermissionNotice && !document.hidden) {
            this._showedCapturePermissionNotice = true;
            this.subtitleController.notification({ locKey, autoHideDuration: 7000 });
        }
    }

    private async _finishCapturePermissionPrompt(requestId: string) {
        const prompt = this._capturePermissionPrompt;
        if (prompt?.requestId !== requestId) return;

        await prompt.ready;
        if (this._capturePermissionPrompt !== prompt) return;

        if (this.notificationController.onClose === prompt.onClose) {
            this.notificationController.hide();
        }
        this._clearCapturePermissionPrompt();
        if (this._mineAwaitingCaptureAccess?.stage === 'permission-requested') {
            this._mineAwaitingCaptureAccess.stage = 'permission-granted';
            this._resumeMineAfterCaptureGrant();
        }
    }

    private _cancelCapturePermissionMine() {
        this._mineAwaitingCaptureAccess = undefined;
        if (this._capturePermissionPrompt !== undefined) {
            void this._finishCapturePermissionPrompt(this._capturePermissionPrompt.requestId);
        }
    }

    private _clearCapturePermissionPrompt() {
        const prompt = this._capturePermissionPrompt;
        if (prompt === undefined) return;

        this._capturePermissionPrompt = undefined;
        if (this.notificationController.onClose === prompt.onClose) {
            this.notificationController.onClose = undefined;
        }
        this._notifyRequestingActiveTabPermission(prompt.requestId, false);
        if (prompt.wordMine !== undefined) this._settleLivingSubtitleMine('retry', { request: prompt.wordMine });
    }

    private _notifyRequestingActiveTabPermission(requestId: string, requesting: boolean) {
        const command: VideoToExtensionCommand<RequestingActiveTabPermissionMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'requesting-active-tab-permission',
                requestId,
                requesting,
            },
            src: this._registeredVideoSrc,
        };

        void browser.runtime.sendMessage(command);
    }

    url(start: number, end?: number) {
        if (youtube) {
            const toSeconds = (ms: number) => Math.floor(ms / 1000);
            const videoId = new URLSearchParams(window.location.search).get('v');

            if (videoId !== null) {
                const embedUrl = `https://www.youtube.com/embed/${videoId}?start=${toSeconds(start)}&autoplay=1`;
                return end === undefined ? embedUrl : `${embedUrl}&end=${toSeconds(end)}`;
            }
        }

        return window.location !== window.parent.location ? document.referrer : document.location.href;
    }
}
