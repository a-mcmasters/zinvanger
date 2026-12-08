import { mediaFullscreenElement, videoOverlayParent } from '@project/extension/src/services/video-overlay-parent';
import project from '@project/common/project';
import { asbError } from '@project/common/util/log';
import { sourceString } from '@project/common/util';
import { v4 as uuidv4 } from 'uuid';
import type {
    ActiveProfileMessage,
    AnkiDialogSettings,
    AnkiDialogSettingsMessage,
    AnkiUiBridgeCaptureStreamingFrameMessage,
    AnkiUiBridgeCaptureStreamingFrameResponse,
    AnkiUiBridgeDisplayedMessage,
    AnkiUiBridgeExportedMessage,
    AnkiUiBridgeRerecordMessage,
    AnkiUiBridgeResumeMessage,
    AnkiUiBridgeRewindMessage,
    AnkiUiInitialState,
    AnkiUiResumeState,
    AnkiUiSavedState,
    AnkiUiState,
    CardExportedDialogMessage,
    CardUpdatedDialogMessage,
    CopyToClipboardMessage,
    EncodeMp3InServiceWorkerMessage,
    EncodeMp3Message,
    ImageModel,
    FrameStripFrameMessage,
    RecordedFrameStrip,
    ReleaseFrameStripMessage,
    OpenAsbplayerSettingsMessage,
    SettingsUpdatedMessage,
    ShowAnkiUiMessage,
    ShowCardSelectUiMessage,
    StreamingImagePreviewCapability,
    StopPreviewTabCaptureMessage,
    SubtitleModel,
    VideoToExtensionCommand,
} from '@project/common';
import { PostMinePlayback } from '@project/common';
import type { SettingsProvider } from '@project/common/settings';
import type Binding from '@project/extension/src/services/binding';
import { fetchLocalization } from '@project/extension/src/services/localization-fetcher';
import UiFrame, { uiFrameForHtml } from '@project/extension/src/services/ui-frame';
import type FrameBridgeClient from '@project/extension/src/services/frame-bridge-client';
import { ExtensionGlobalStateProvider } from '@project/extension/src/services/extension-global-state-provider';
import { isOnTutorialPage } from '@/services/tutorial';
import { frameColorScheme, frameColorSchemeStyleBlock } from '@/services/frame-color-scheme';
import { isFirefoxBuild } from '@/services/build-flags';
import { getTranslationApiKey, minimumTranslationApiKeyLength } from '@/services/translation-api-key';

// We need to write the HTML into the iframe manually so that the iframe keeps it's about:blank URL.
// Otherwise, Chrome won't insert content scripts into the iframe (e.g. Yomichan won't work).
async function html(language: string) {
    return `<!DOCTYPE html>
                <html lang="${encodeURIComponent(language)}">
                <head>
                    <meta charset="utf-8" />
                    <meta name="viewport" content="width=device-width, initial-scale=1" />
                    <title>${project.names.short} - Anki</title>
                    <style>
                        @import url(${browser.runtime.getURL('/fonts/fonts.css')});
                        ${frameColorSchemeStyleBlock()}
                    </style>
                </head>
                <body>
                    <div id="root" style="width:100%;height:100dvh;"></div>
                    <script type="application/json" id="loc">${JSON.stringify(
                        await fetchLocalization(language)
                    )}</script>
                    <script type="module" src="${browser.runtime.getURL('/anki-ui.js')}"></script>
                </body>
            </html>`;
}

const globalStateProvider = new ExtensionGlobalStateProvider();

export default class AnkiUiController {
    private frame: UiFrame;
    private useLocalLookup = false;

    private fullscreenElement?: Element;
    private activeElement?: Element;
    private focusInListener?: (event: FocusEvent) => void;
    private _settings?: AnkiDialogSettings;
    private _inTutorial: boolean;
    // Opens still loading; a failed open restores the player only once none is left and no dialog is shown.
    private _opening = 0;
    private _pagePrepared = false;
    // Whether that restore plays: the video played when the first of these opens paused it, and no close chose since.
    private _playAfterFailedOpen = false;
    private readonly _cardsInFrame = new Map<
        string,
        {
            readonly displayId: string;
            readonly client: FrameBridgeClient;
            readonly videoSrc: string;
            readonly mediaGeneration: number;
            readonly state: AnkiUiState;
            preview?: StreamingImagePreviewCapability;
        }
    >();

    private get _currentCard() {
        const firstCard = this._cardsInFrame.values().next().value;
        return firstCard?.client === this.frame.clientIfLoaded ? firstCard : undefined;
    }

    private _previewCaptureInFlight?: Promise<void>;
    private _dockedPreview?: { sessionId: string; restore: () => void };

    constructor() {
        this.frame = uiFrameForHtml(html);
        this._inTutorial = isOnTutorialPage();
    }

    get settings() {
        return this._settings;
    }

    updateSettings(settings: AnkiDialogSettings, settingsProvider: SettingsProvider) {
        this._settings = settings;

        if (this.frame?.bound) {
            void this.frame
                .client()
                .then(async (client) => {
                    const profilesPromise = settingsProvider.profiles();
                    const activeProfilePromise = settingsProvider.activeProfile();
                    const message: AnkiDialogSettingsMessage = {
                        command: 'settings',
                        settings,
                        profiles: await profilesPromise,
                        activeProfile: (await activeProfilePromise)?.name,
                    };
                    client.sendMessage(message);
                })
                .catch((error) => asbError('anki/ui', 'Failed to update Anki dialog settings:', error));
        }
    }

    get showing() {
        return !this.frame.hidden;
    }

    async show(
        context: Binding,
        {
            subtitle,
            surroundingSubtitles,
            image,
            audio,
            text,
            definition,
            word,
            customFieldValues,
            mediaTimestamp,
            frameStrip,
        }: ShowAnkiUiMessage
    ) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI because settings are missing.');
        }

        const mediaSnapshot = this._prepareShow(context);
        try {
            const url = context.url(subtitle.start, subtitle.end);
            const source = sourceString(context.subtitleFileName(), subtitle.start);
            const client = await this._client(context);
            const dialogRequestedTimestamp = mediaSnapshot.timestampMs;
            const state: AnkiUiInitialState = {
                type: 'initial',
                open: true,
                canRerecord: true,
                settings: this._settings,
                source,
                url,
                subtitle: subtitle,
                surroundingSubtitles: surroundingSubtitles,
                image: image,
                audio: audio,
                dialogRequestedTimestamp,
                streamingImagePreview:
                    (frameStrip && (await this._recordedFramePreview(frameStrip, mediaTimestamp))) ??
                    this._createStreamingImagePreview(context, subtitle, image, mediaTimestamp),
                text,
                word,
                definition,
                customFieldValues,
                inTutorial: this._inTutorial,
                ...(await this._additionalUiState(context)),
            };
            this._showCard(context, client, state, mediaSnapshot);
        } catch (error) {
            if (frameStrip) this._releaseRecordedFrames(frameStrip.captureId);
            this._openFailed(context);
            throw error;
        } finally {
            this._opening--;
        }
    }

    async showCardSelect(
        context: Binding,
        {
            subtitle,
            surroundingSubtitles,
            image,
            audio,
            text,
            definition,
            word,
            customFieldValues,
            mediaTimestamp,
            frameStrip,
        }: ShowCardSelectUiMessage
    ) {
        if (!this._settings) {
            throw new Error('Unable to show card select UI because settings are missing.');
        }

        const mediaSnapshot = this._prepareShow(context);
        try {
            const url = context.url(subtitle.start, subtitle.end);
            const source = sourceString(context.subtitleFileName(), subtitle.start);
            const client = await this._client(context);
            const dialogRequestedTimestamp = mediaSnapshot.timestampMs;
            const state: AnkiUiInitialState = {
                type: 'initial',
                open: true,
                cardSelectOpen: true,
                canRerecord: true,
                settings: this._settings,
                source,
                url,
                subtitle,
                surroundingSubtitles,
                image,
                audio,
                dialogRequestedTimestamp,
                streamingImagePreview:
                    (frameStrip && (await this._recordedFramePreview(frameStrip, mediaTimestamp))) ??
                    this._createStreamingImagePreview(context, subtitle, image, mediaTimestamp),
                text,
                word,
                definition,
                customFieldValues,
                inTutorial: this._inTutorial,
                ...(await this._additionalUiState(context)),
            };
            this._showCard(context, client, state, mediaSnapshot);
        } catch (error) {
            if (frameStrip) this._releaseRecordedFrames(frameStrip.captureId);
            this._openFailed(context);
            throw error;
        } finally {
            this._opening--;
        }
    }

    async showAfterRerecord(context: Binding, uiState: AnkiUiSavedState) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI after rerecording because anki settings are undefined');
        }

        const mediaSnapshot = this._prepareShow(context);
        try {
            const client = await this._client(context);
            const dialogRequestedTimestamp = mediaSnapshot.timestampMs;
            const state: AnkiUiResumeState = {
                ...uiState,
                type: 'resume',
                open: true,
                canRerecord: true,
                settings: this._settings,
                dialogRequestedTimestamp,
                streamingImagePreview: this._createStreamingImagePreview(
                    context,
                    uiState.subtitle,
                    uiState.image,
                    uiState.image?.extension === 'png' ? undefined : uiState.image?.timestampMs
                ),
                inTutorial: this._inTutorial,
                ...(await this._additionalUiState(context)),
            };
            this._showCard(context, client, state, mediaSnapshot);
        } catch (error) {
            this._openFailed(context);
            throw error;
        } finally {
            this._opening--;
        }
    }

    async showAfterRetakingScreenshot(context: Binding, uiState: AnkiUiSavedState) {
        if (!this._settings) {
            throw new Error('Unable to show Anki UI after retaking screenshot because anki settings are undefined');
        }

        const mediaSnapshot = this._prepareShow(context);
        try {
            const client = await this._client(context);
            const state: AnkiUiResumeState = {
                ...uiState,
                type: 'resume',
                open: true,
                canRerecord: true,
                settings: this._settings,
                streamingImagePreview: this._createStreamingImagePreview(
                    context,
                    uiState.subtitle,
                    uiState.image,
                    uiState.image?.extension === 'png'
                        ? mediaSnapshot.timestampMs
                        : (uiState.image?.timestampMs ?? mediaSnapshot.timestampMs)
                ),
                inTutorial: this._inTutorial,
                ...(await this._additionalUiState(context)),
            };
            this._showCard(context, client, state, mediaSnapshot);
        } catch (error) {
            this._openFailed(context);
            throw error;
        } finally {
            this._opening--;
        }
    }

    async requestRewind(context: Binding) {
        const client = await this._client(context);
        client.sendMessage({ command: 'rewind' });
    }

    private _prepareShow(context: Binding) {
        const mediaSnapshot = {
            videoSrc: context.registeredVideoSrc,
            mediaGeneration: context.mediaGeneration,
            timestampMs: context.currentTimeMs,
        };
        if (this._opening++ === 0 && this.frame.hidden) this._playAfterFailedOpen = !context.video.paused;
        this._preparePage(context);
        return mediaSnapshot;
    }

    private _preparePage(context: Binding) {
        this._pagePrepared = true;
        context.pause();

        if (document.activeElement) {
            this.activeElement = document.activeElement;
        }

        const fullscreen = mediaFullscreenElement(context.video);
        if (fullscreen instanceof HTMLMediaElement) {
            this.fullscreenElement = fullscreen;
            void document.exitFullscreen();
        }

        context.keyBindings.unbind();
        context.subtitleController.forceHideSubtitles = true;
        context.mobileVideoOverlayController.forceHide = true;
    }

    private _recordedDialogObserver?: MutationObserver;

    private _watchRecordedDialog(context: Binding) {
        if (this._recordedDialogObserver || !this.frame.frame) return;
        const frame = this.frame;
        const observer = new MutationObserver(() => {
            if (!frame.lost) return;
            this._clearCards();
            this._openFailed(context, 0);
            frame.unbind();
        });
        this._recordedDialogObserver = observer;
        observer.observe(this.frame.frame.ownerDocument, { childList: true, subtree: true });
        for (let root = this.frame.frame.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
            observer.observe(root, { childList: true, subtree: true });
        }
    }

    private _showCard(
        context: Binding,
        client: FrameBridgeClient,
        state: AnkiUiInitialState | AnkiUiResumeState,
        mediaSnapshot: { readonly videoSrc: string; readonly mediaGeneration: number }
    ) {
        const displayId = uuidv4();
        const card =
            context.registeredVideoSrc === mediaSnapshot.videoSrc &&
            context.mediaGeneration === mediaSnapshot.mediaGeneration
                ? { ...state, displayId }
                : { ...state, displayId, streamingImagePreview: undefined, canRerecord: false };
        const previous = this._currentCard;
        if (!previous) this._clearDockedPreview();
        if (card.streamingImagePreview?.captureOnRelease && this.frame.clientIfLoaded === client && !this.frame.lost) {
            const dock = context.dockStreamingImagePreview?.();
            if (dock) {
                if (previous) {
                    dock.restore();
                } else {
                    this._mountDockedPreview(
                        context,
                        dock,
                        card.streamingImagePreview.sessionId,
                        mediaSnapshot.videoSrc
                    );
                }
                card.streamingImagePreview = {
                    ...card.streamingImagePreview,
                    captureOnRelease: false,
                    docked: true,
                };
            }
        }
        client.updateState(card, () => this._cardUndelivered(context, displayId));
        // Only now, and only if no other open replaced the frame meanwhile: a shown frame with no dialog in it
        // blocks every click on the page.
        if (this.frame.clientIfLoaded !== client) {
            if (state.streamingImagePreview?.frameTimestampsMs) {
                this._releaseRecordedFrames(state.streamingImagePreview.sessionId);
            }
            return;
        }
        if (this.frame.lost) {
            if (state.streamingImagePreview?.frameTimestampsMs) {
                this._releaseRecordedFrames(state.streamingImagePreview.sessionId);
            }
            this.frame.unbind(); // the next open builds a new frame
            throw new Error('Anki dialog not opened: the page removed its frame.');
        }
        if (this._cardsInFrame.values().next().value?.client !== client) this._clearCards();
        if (state.streamingImagePreview?.frameTimestampsMs && !card.streamingImagePreview) {
            this._releaseRecordedFrames(state.streamingImagePreview.sessionId);
        }
        this._cardsInFrame.set(displayId, {
            displayId,
            client,
            ...mediaSnapshot,
            state: card,
            preview: card.streamingImagePreview,
        });
        if (!this._pagePrepared) {
            this._playAfterFailedOpen = !context.video.paused;
            this._preparePage(context);
        }
        if (card.streamingImagePreview?.frameTimestampsMs) this._watchRecordedDialog(context);
        if (this.frame.hidden) this.frame.show();
    }

    private async _recordedFramePreview(
        { captureId, timestampsMs, initialIndex }: RecordedFrameStrip,
        anchorTimestampMs: number
    ): Promise<StreamingImagePreviewCapability | undefined> {
        const first = timestampsMs[0];
        const last = timestampsMs[timestampsMs.length - 1];
        if (timestampsMs.length < 2) {
            this._releaseRecordedFrames(captureId);
            return undefined;
        }
        const command: VideoToExtensionCommand<ReleaseFrameStripMessage> = {
            sender: 'asbplayer-video',
            message: { command: 'claim-frame-strip', captureId },
            src: '',
        };
        if ((await browser.runtime.sendMessage(command).catch(() => false)) !== true) return undefined;

        const initialTimestampMs =
            (initialIndex === undefined ? undefined : timestampsMs[initialIndex]) ??
            timestampsMs.reduce((closest, timestamp) =>
                Math.abs(timestamp - anchorTimestampMs) < Math.abs(closest - anchorTimestampMs) ? timestamp : closest
            );
        return {
            sessionId: captureId,
            minTimestampMs: first,
            maxTimestampMs: last,
            initialTimestampMs,
            frameTimestampsMs: timestampsMs,
        };
    }

    private _releaseRecordedFrames(captureId: string) {
        const command: VideoToExtensionCommand<ReleaseFrameStripMessage> = {
            sender: 'asbplayer-video',
            message: { command: 'release-frame-strip', captureId },
            src: '',
        };
        void browser.runtime.sendMessage(command).catch(() => undefined);
    }

    private _removeCard(displayId: string) {
        const preview = this._cardsInFrame.get(displayId)?.preview;
        if (preview?.frameTimestampsMs) this._releaseRecordedFrames(preview.sessionId);
        const removed = this._cardsInFrame.delete(displayId);
        if (
            this._recordedDialogObserver &&
            !Array.from(this._cardsInFrame.values()).some((card) => card.preview?.frameTimestampsMs)
        ) {
            this._recordedDialogObserver.disconnect();
            this._recordedDialogObserver = undefined;
        }
        return removed;
    }

    private _clearCards() {
        for (const id of this._cardsInFrame.keys()) this._removeCard(id);
    }

    private _createStreamingImagePreview(
        context: Binding,
        subtitle: SubtitleModel,
        image: ImageModel | undefined,
        anchorTimestampMs: number | undefined
    ): StreamingImagePreviewCapability | undefined {
        if (!image || image.error !== undefined || image.animated === true || image.extension === 'webm') {
            return undefined;
        }

        const bounds = context.streamingImagePreviewBounds?.(subtitle, anchorTimestampMs);
        if (!bounds) {
            return undefined;
        }

        return {
            sessionId: uuidv4(),
            ...bounds,
            ...(context.canCapturePreviewWhileDragging?.() === false ? { captureOnRelease: true } : {}),
        };
    }

    // A lookup frame that received none of its cards is an empty frame over the page.
    private _cardUndelivered(context: Binding, displayId: string) {
        if (!this._removeCard(displayId) || this._cardsInFrame.size > 0) return;
        this.frame.hide();
        this._openFailed(context, 0);
    }

    // Undoes _prepareShow unless something else owns the player: an open still loading (a failing open counts
    // itself until it settles) or a dialog on screen.
    private _openFailed(context: Binding, loading = 1) {
        if (this._opening > loading || (!this.frame.hidden && !this.frame.lost) || !context.subscribed) return;
        this._restorePage(context);
        if (this._playAfterFailedOpen) void context.play();
    }

    private _mountDockedPreview(
        context: Binding,
        dock: { width: number; restore: () => void },
        sessionId: string,
        videoSrc: string
    ) {
        this._dockedPreview = {
            sessionId,
            restore: () => {
                dock.restore();
                void context.restoreDockedPreviewPosition(sessionId);
                const command: VideoToExtensionCommand<StopPreviewTabCaptureMessage> = {
                    sender: 'asbplayer-video',
                    message: { command: 'stop-preview-tab-capture', sessionId },
                    src: videoSrc,
                };
                void browser.runtime.sendMessage(command).catch(() => undefined);
            },
        };
        this.frame.setDockWidth(dock.width);
    }

    private _clearDockedPreview() {
        if (!this._dockedPreview) return;
        this._dockedPreview.restore();
        this._dockedPreview = undefined;
        this.frame.setDockWidth();
    }

    private _restorePage(context: Binding) {
        this._clearDockedPreview();
        this._pagePrepared = false;
        context.keyBindings.bind(context);
        context.subtitleController.forceHideSubtitles = false;
        context.mobileVideoOverlayController.forceHide = false;
        this.frame?.hide();

        if (this.fullscreenElement) {
            void this.fullscreenElement.requestFullscreen();
            this.fullscreenElement = undefined;
        }

        if (this.activeElement) {
            const activeHtmlElement = this.activeElement as HTMLElement;

            if (typeof activeHtmlElement.focus === 'function') {
                activeHtmlElement.focus();
            }

            this.activeElement = undefined;
        } else {
            window.focus();
        }
    }

    private async _client(context: Binding) {
        const useLocalLookup =
            !this._inTutorial &&
            !isFirefoxBuild &&
            (await getTranslationApiKey()).length >= minimumTranslationApiKeyLength;
        // The video can be unbound (e.g. YouTube swapped it) while we waited; don't build a frame for a dead binding.
        if (!context.subscribed) throw new Error('Anki dialog not opened: its video was unbound.');
        if (useLocalLookup !== this.useLocalLookup) {
            this.unbind();
            this.useLocalLookup = useLocalLookup;
            this.frame = useLocalLookup
                ? new UiFrame(
                      async (frame, lang) => {
                          const params = new URLSearchParams({ lang, colorScheme: frameColorScheme() });
                          frame.src = `${browser.runtime.getURL('/anki-lookup.html')}?${params}`;
                      },
                      browser.runtime.getURL('/').slice(0, -1),
                      true
                  )
                : uiFrameForHtml(html);
        }
        const parent = videoOverlayParent(context.video);
        if (this.frame.frame?.parentNode && this.frame.frame.parentNode !== parent) this.unbind();
        this.frame.parent = () => parent;
        this.frame.fetchOptions = {
            videoSrc: context.registeredVideoSrc,
            allowedFetchUrl: this._settings!.ankiConnectUrl,
        };
        this.frame.language = await context.settings.getSingle('language');
        if (!context.subscribed) throw new Error('Anki dialog not opened: its video was unbound.');
        const isNewClient = await this.frame.bind();
        const client = await this.frame.client();

        if (isNewClient) {
            if (this.focusInListener) window.removeEventListener('focusin', this.focusInListener);
            this.focusInListener = () => {
                if (this.frame === undefined || this.frame.hidden) {
                    return;
                }

                // Refocus Anki UI to workaround sites like Netflix that automatically
                // take focus away when hiding video controls
                client.sendMessage({ command: 'focus' });
            };
            window.addEventListener('focusin', this.focusInListener);

            client.onMessage((message) => {
                void (async () => {
                    switch (message.command) {
                        case 'card-displayed': {
                            const { displayId } = message as AnkiUiBridgeDisplayedMessage;
                            const card = this._cardsInFrame.get(displayId);
                            if (this.frame.clientIfLoaded !== client || card?.client !== client) return;

                            for (const id of this._cardsInFrame.keys()) {
                                if (id === displayId) break;
                                this._removeCard(id);
                            }
                            if (this._dockedPreview?.sessionId !== card.preview?.sessionId) {
                                this._clearDockedPreview();
                                if (card.preview?.docked) {
                                    const dock = context.dockStreamingImagePreview?.();
                                    if (dock) {
                                        this._mountDockedPreview(context, dock, card.preview.sessionId, card.videoSrc);
                                    } else {
                                        card.preview = { ...card.preview, docked: false, captureOnRelease: true };
                                        client.updateState({ ...card.state, streamingImagePreview: card.preview });
                                    }
                                }
                            }
                            if (!this._pagePrepared) {
                                this._playAfterFailedOpen = !context.video.paused;
                                this._preparePage(context);
                            }
                            if (this.frame.hidden) this.frame.show();
                            return;
                        }
                        case 'openSettings': {
                            const openSettingsCommand: VideoToExtensionCommand<OpenAsbplayerSettingsMessage> = {
                                sender: 'asbplayer-video',
                                message: {
                                    command: 'open-asbplayer-settings',
                                    tutorial: this._inTutorial,
                                },
                                src: context.registeredVideoSrc,
                            };
                            void browser.runtime.sendMessage(openSettingsCommand);
                            return;
                        }
                        case 'copy-to-clipboard': {
                            const copyToClipboardMessage = message as CopyToClipboardMessage;
                            const copyToClipboardCommand: VideoToExtensionCommand<CopyToClipboardMessage> = {
                                sender: 'asbplayer-video',
                                message: {
                                    command: 'copy-to-clipboard',
                                    dataUrl: copyToClipboardMessage.dataUrl,
                                },
                                src: context.registeredVideoSrc,
                            };
                            void browser.runtime.sendMessage(copyToClipboardCommand);
                            return;
                        }
                        case 'encode-mp3': {
                            const { base64, messageId, extension } = message as EncodeMp3Message;
                            const encodeMp3Command: VideoToExtensionCommand<EncodeMp3InServiceWorkerMessage> = {
                                sender: 'asbplayer-video',
                                message: {
                                    command: 'encode-mp3',
                                    base64,
                                    extension,
                                },
                                src: context.registeredVideoSrc,
                            };
                            const encodedBase64 = await browser.runtime.sendMessage(encodeMp3Command);
                            client.sendMessage({
                                messageId,
                                base64: encodedBase64,
                            });
                            return;
                        }
                        case 'activeProfile': {
                            const activeProfileMessage = message as ActiveProfileMessage;
                            void context.settings
                                .setActiveProfile(activeProfileMessage.profile)
                                .then(async () => {
                                    const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                                        sender: 'asbplayer-video',
                                        message: {
                                            command: 'settings-updated',
                                        },
                                        src: context.registeredVideoSrc,
                                    };
                                    await browser.runtime.sendMessage(settingsUpdatedCommand);
                                })
                                .catch((error) => asbError('anki/ui', 'Failed to set the active profile:', error));
                            return;
                        }
                        case 'dismissedQuickSelectFtue':
                            globalStateProvider
                                .set({ ftueHasSeenAnkiDialogQuickSelectV2: true })
                                .catch((error) => asbError('anki/ui', error));
                            return;
                        case 'exported': {
                            const exportedMessage = message as AnkiUiBridgeExportedMessage;
                            void context.settings
                                .set({ lastSelectedAnkiExportMode: exportedMessage.mode })
                                .then(async () => {
                                    const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                                        sender: 'asbplayer-video',
                                        message: {
                                            command: 'settings-updated',
                                        },
                                        src: context.registeredVideoSrc,
                                    };
                                    await browser.runtime.sendMessage(settingsUpdatedCommand);
                                })
                                .catch((error) => asbError('anki/ui', 'Failed to save Anki export settings:', error));
                            return;
                        }
                        case 'card-updated-dialog': {
                            const cardUpdatedDialogCommand: VideoToExtensionCommand<CardUpdatedDialogMessage> = {
                                sender: 'asbplayer-video',
                                message: message as CardUpdatedDialogMessage,
                                src: context.registeredVideoSrc,
                            };
                            void browser.runtime.sendMessage(cardUpdatedDialogCommand);
                            return;
                        }
                        case 'card-exported-dialog': {
                            const cardExportedDialogCommand: VideoToExtensionCommand<CardExportedDialogMessage> = {
                                sender: 'asbplayer-video',
                                message: message as CardExportedDialogMessage,
                                src: context.registeredVideoSrc,
                            };
                            void browser.runtime.sendMessage(cardExportedDialogCommand);
                            return;
                        }
                        case 'capture-streaming-frame': {
                            const { messageId, sessionId, timestampMs, holdPosition } =
                                message as AnkiUiBridgeCaptureStreamingFrameMessage;
                            const reply = (result: AnkiUiBridgeCaptureStreamingFrameResponse['result']) => {
                                if (this.frame.clientIfLoaded !== client) {
                                    return;
                                }
                                const response: AnkiUiBridgeCaptureStreamingFrameResponse = {
                                    command: 'capture-streaming-frame-response',
                                    messageId,
                                    result,
                                };
                                client.sendMessage(response);
                            };

                            const card = this._currentCard;
                            const session = card?.preview;
                            if (
                                !this.showing ||
                                card?.client !== client ||
                                !session ||
                                session.sessionId !== sessionId ||
                                card.videoSrc !== context.registeredVideoSrc ||
                                card.mediaGeneration !== context.mediaGeneration
                            ) {
                                reply({
                                    ok: false,
                                    reason: 'stale',
                                    message: 'Preview session is no longer active.',
                                });
                                return;
                            }

                            if (
                                !Number.isFinite(timestampMs) ||
                                timestampMs < session.minTimestampMs ||
                                timestampMs > session.maxTimestampMs
                            ) {
                                reply({
                                    ok: false,
                                    reason: 'unavailable',
                                    message: 'The requested frame is outside the preview range.',
                                });
                                return;
                            }

                            if (session.frameTimestampsMs) {
                                const index = session.frameTimestampsMs.indexOf(timestampMs);
                                const command: VideoToExtensionCommand<FrameStripFrameMessage> = {
                                    sender: 'asbplayer-video',
                                    message: { command: 'get-frame-strip-frame', captureId: sessionId, index },
                                    src: card.videoSrc,
                                };
                                const frame: { base64: string; timestampMs: number } | undefined =
                                    index < 0
                                        ? undefined
                                        : await browser.runtime.sendMessage(command).catch(() => undefined);
                                if (this._currentCard !== card || card.preview !== session) return;
                                reply(
                                    frame && frame.timestampMs === timestampMs
                                        ? { ok: true, base64: frame.base64, extension: 'jpeg', timestampMs }
                                        : {
                                              ok: false,
                                              reason: 'unavailable',
                                              message: 'The recorded frame is unavailable.',
                                          }
                                );
                                return;
                            }

                            if (this._previewCaptureInFlight !== undefined) {
                                reply({
                                    ok: false,
                                    reason: 'busy',
                                    message: 'A frame preview capture is already in progress.',
                                });
                                return;
                            }

                            const capturePromise = context.captureStreamingPreviewFrame({
                                timestampMs,
                                expectedVideoSrc: card.videoSrc,
                                expectedMediaGeneration: card.mediaGeneration,
                                minTimestampMs: session.minTimestampMs,
                                maxTimestampMs: session.maxTimestampMs,
                                isStillValid: () =>
                                    this._currentCard === card &&
                                    card.preview === session &&
                                    this.showing &&
                                    context.subscribed &&
                                    context.mediaGeneration === card.mediaGeneration &&
                                    (!session.docked ||
                                        (this.frame.frame !== undefined &&
                                            context.video.getBoundingClientRect().right <=
                                                this.frame.frame.getBoundingClientRect().left + 1)),
                                suppressOverlay: (hidden) => this.frame.setCaptureHidden(hidden),
                                dockedSessionId: session.docked ? session.sessionId : undefined,
                                holdPosition: session.docked && holdPosition,
                            });
                            const inFlight = capturePromise.then(
                                () => undefined,
                                () => undefined
                            );
                            this._previewCaptureInFlight = inFlight;
                            try {
                                const result = await capturePromise;
                                if (session.docked && !holdPosition) {
                                    await context.restoreDockedPreviewPosition(sessionId);
                                }
                                reply(result);
                            } finally {
                                if (this._previewCaptureInFlight === inFlight) {
                                    this._previewCaptureInFlight = undefined;
                                }
                            }
                            return;
                        }
                    }

                    const closingCard = this._currentCard;
                    const closeMessage = message as
                        | AnkiUiBridgeResumeMessage
                        | AnkiUiBridgeRewindMessage
                        | AnkiUiBridgeRerecordMessage;
                    const closingDisplayId = closeMessage.uiState?.displayId;
                    if (
                        closingCard?.client !== client ||
                        (closingDisplayId !== undefined && closingDisplayId !== closingCard.displayId)
                    ) {
                        return;
                    }
                    const closingPreview = closingCard.preview;
                    if (closingPreview?.frameTimestampsMs) this._releaseRecordedFrames(closingPreview.sessionId);
                    closingCard.preview = undefined;
                    const pendingCapture = this._previewCaptureInFlight;
                    if (pendingCapture) {
                        await pendingCapture;
                    }
                    if (closingPreview?.docked) await context.restoreDockedPreviewPosition(closingPreview.sessionId);
                    if (
                        this._currentCard !== closingCard ||
                        this.frame.clientIfLoaded !== client ||
                        this.frame.hidden
                    ) {
                        return;
                    }
                    this._cardsInFrame.delete(closingCard.displayId);
                    if (!context.subscribed) this._clearCards();
                    if ((pendingCapture && this._opening > 0) || !context.subscribed) {
                        this.frame.hide();
                        return;
                    }

                    this._playAfterFailedOpen = false; // a close decides playback
                    this._restorePage(context);

                    if (
                        context.registeredVideoSrc !== closingCard.videoSrc ||
                        context.mediaGeneration !== closingCard.mediaGeneration
                    ) {
                        return;
                    }

                    switch (message.command) {
                        case 'resume': {
                            const resumeMessage = message as AnkiUiBridgeResumeMessage;
                            context.ankiUiSavedState = resumeMessage.uiState;

                            if (resumeMessage.cardExported && resumeMessage.uiState.dialogRequestedTimestamp !== 0) {
                                const seekTo = resumeMessage.uiState.dialogRequestedTimestamp;

                                if (context.currentTimeMs !== seekTo) {
                                    void context.seek(seekTo);
                                }
                            }

                            switch (context.postMinePlayback) {
                                case PostMinePlayback.remember:
                                    if (context.wasPlayingBeforeRecordingMedia) {
                                        void context.play();
                                    }
                                    break;
                                case PostMinePlayback.play:
                                    void context.play();
                                    break;
                                case PostMinePlayback.pause:
                                    // already paused, don't need to do anything
                                    break;
                            }
                            break;
                        }
                        case 'rewind': {
                            const rewindMessage = message as AnkiUiBridgeRewindMessage;
                            context.ankiUiSavedState = rewindMessage.uiState;
                            context.pause();
                            void context.seek(rewindMessage.uiState.subtitle.start);
                            break;
                        }
                        case 'rerecord': {
                            const rerecordMessage = message as AnkiUiBridgeRerecordMessage;
                            void context.rerecord(
                                rerecordMessage.recordStart,
                                rerecordMessage.recordEnd,
                                rerecordMessage.uiState
                            );
                            break;
                        }
                        default:
                            asbError('anki/ui', 'Unknown message received from bridge: ' + message.command);
                    }
                })().catch((error) => asbError('anki/ui', error));
            });
        }

        return client;
    }

    private async _additionalUiState(context: Binding) {
        const profilesPromise = context.settings.profiles();
        const activeProfilePromise = context.settings.activeProfile();
        const globalStatePromise = globalStateProvider.getAll();
        return {
            profiles: await profilesPromise,
            activeProfile: (await activeProfilePromise)?.name,
            ftueHasSeenAnkiDialogQuickSelect: (await globalStatePromise).ftueHasSeenAnkiDialogQuickSelectV2,
        };
    }

    unbind() {
        this._clearDockedPreview();
        this._clearCards();
        this.frame.unbind();

        if (this.focusInListener) {
            window.removeEventListener('focusin', this.focusInListener);
            this.focusInListener = undefined;
        }
    }
}
