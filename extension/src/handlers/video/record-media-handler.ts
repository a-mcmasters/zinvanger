import { asbError } from '@project/common/util/log';
import type ImageCapturer from '@project/extension/src/services/image-capturer';
import type {
    AudioModel,
    Command,
    ImageModel,
    ExtensionToOffscreenDocumentCommand,
    FrameStripFrameMessage,
    RecordedFrameStrip,
    ReleaseFrameStripMessage,
    Message,
    RecordMediaAndForwardSubtitleMessage,
    PrepareMiningScreenshotMessage,
    VideoToExtensionCommand,
    ExtensionToVideoCommand,
    ScreenshotTakenMessage,
    CardModel,
} from '@project/common';
import { AudioErrorCode, ImageErrorCode, PostMineAction } from '@project/common';
import type { SettingsProvider } from '@project/common/settings';
import type { CardPublisher } from '@project/extension/src/services/card-publisher';
import type AudioRecorderService from '@project/extension/src/services/audio-recorder-service';
import { DrmProtectedStreamError } from '@project/extension/src/services/audio-recorder-service';
import type { ImageRecordingRequest, RecordedMedia } from '@project/extension/src/services/audio-recorder-delegate';
import { shouldUseAnimatedWebp } from '@project/extension/src/services/animated-webp-media';

export default class RecordMediaHandler {
    private readonly _audioRecorder: AudioRecorderService;
    private readonly _imageCapturer: ImageCapturer;
    private readonly _cardPublisher: CardPublisher;
    private readonly _settingsProvider: SettingsProvider;

    constructor(
        audioRecorder: AudioRecorderService,
        imageCapturer: ImageCapturer,
        cardPublisher: CardPublisher,
        settingsProvider: SettingsProvider
    ) {
        this._audioRecorder = audioRecorder;
        this._imageCapturer = imageCapturer;
        this._cardPublisher = cardPublisher;
        this._settingsProvider = settingsProvider;
    }

    get sender() {
        return 'asbplayer-video';
    }

    get command() {
        return 'record-media-and-forward-subtitle';
    }

    async handle(command: Command<Message>, sender: Browser.runtime.MessageSender) {
        const recordMediaCommand = command as VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage>;
        const tabId = sender.tab?.id;
        if (tabId === undefined) return;
        const retakes =
            recordMediaCommand.message.record && recordMediaCommand.message.screenshot
                ? this._imageCapturer.trackMiningRetakes(tabId, recordMediaCommand.src)
                : undefined;
        try {
            await this._recordAndForward(recordMediaCommand, sender, retakes?.latest);
        } catch (error) {
            if (recordMediaCommand.message.frameStripRecording) {
                this._notifyScreenshotTaken(
                    recordMediaCommand.src,
                    tabId,
                    recordMediaCommand.message.frameStripRecording.captureId
                );
            }
            asbError('recording/mine', error);
        } finally {
            retakes?.release();
        }
    }

    private async _recordAndForward(
        recordMediaCommand: VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage>,
        sender: Browser.runtime.MessageSender,
        latestRetake?: () => Promise<string | undefined> | undefined
    ) {
        const message = recordMediaCommand.message;
        const { isBulkExport, noteId, frameStripRecording: frames, ...messageWithoutBulkFlag } = message;
        const subtitle = message.subtitle;
        let mediaPromise: Promise<RecordedMedia> | undefined = undefined;
        let imagePromise = undefined;
        let imageModel: ImageModel | undefined = undefined;
        let audioModel: AudioModel | undefined = undefined;
        let encodeAsMp3 = false;
        let frameStrip: RecordedFrameStrip | undefined;

        const tabId = sender.tab?.id;
        if (tabId === undefined) throw new Error('Cannot record media without a valid tab ID');

        // An animated WebP is recorded together with the audio, so it's requested from the recorder and takes
        // the place of the screenshot.
        const { maxWidth, maxHeight, rect, frameId, trimBlackBars } = message;
        const captureParams = { maxWidth, maxHeight, rect, frameId, trimBlackBars };
        const captureStartMs = Math.max(0, subtitle.start - message.audioPaddingStart);
        const useAnimatedWebp = await shouldUseAnimatedWebp(this._settingsProvider, message);
        const imageRecordingRequest: ImageRecordingRequest | undefined = useAnimatedWebp
            ? { captureParams, armed: Boolean(message.animatedWebpArmed) }
            : frames
              ? {
                    captureParams,
                    armed: true,
                    frames: {
                        ...frames,
                        captureEndMs: subtitle.end + message.audioPaddingEnd,
                        playbackRate: message.playbackRate,
                    },
                }
              : undefined;

        if (message.record) {
            const time = (subtitle.end + message.audioPaddingEnd - captureStartMs) / message.playbackRate;

            if (message.postMineAction !== PostMineAction.showAnkiDialog) {
                encodeAsMp3 = await this._settingsProvider.getSingle('preferMp3');
            }

            mediaPromise = this._audioRecorder.startWithTimeout(
                time,
                encodeAsMp3,
                {
                    src: recordMediaCommand.src,
                    tabId,
                },
                imageRecordingRequest
            );
        }

        if (message.screenshot && !useAnimatedWebp) {
            const screenshotDelay = Math.max(
                0,
                message.record
                    ? message.mediaTimestamp - subtitle.start + message.audioPaddingStart
                    : message.imageDelay
            );
            const prepare = message.deferScreenshotPreparation
                ? async () => {
                      const command: ExtensionToVideoCommand<PrepareMiningScreenshotMessage> = {
                          sender: 'asbplayer-extension-to-video',
                          src: recordMediaCommand.src,
                          message: { command: 'prepare-mining-screenshot' },
                      };
                      const response: { base64?: string } | undefined = await browser.tabs.sendMessage(tabId, command, {
                          frameId: sender.frameId,
                      });
                      return response?.base64;
                  }
                : undefined;
            imagePromise = this._imageCapturer.capture(
                tabId,
                recordMediaCommand.src,
                screenshotDelay,
                { maxWidth, maxHeight, rect, frameId, trimBlackBars },
                prepare
            );
            if (!frames) {
                const restore = () => this._notifyScreenshotTaken(recordMediaCommand.src, tabId);
                void imagePromise.then(restore, restore);
            } else {
                // Keep overlays out of every sampled frame while the audio records.
                void imagePromise.catch(() => undefined);
            }
        }

        if (mediaPromise) {
            const { audioPaddingStart: paddingStart, audioPaddingEnd: paddingEnd, playbackRate } = message;
            const baseAudioModel: AudioModel = {
                base64: '',
                extension: encodeAsMp3 ? 'mp3' : 'webm',
                paddingStart,
                paddingEnd,
                playbackRate,
            };

            try {
                const media = await mediaPromise;
                audioModel = {
                    ...baseAudioModel,
                    base64: media.audioBase64,
                    error: media.audioError,
                };

                frameStrip = media.frameStrip;
                if (media.image) {
                    imageModel = {
                        ...media.image,
                        error: media.image.base64 ? undefined : ImageErrorCode.captureFailed,
                    };
                }
            } catch (e) {
                if (!(e instanceof DrmProtectedStreamError)) {
                    throw e;
                }

                audioModel = {
                    ...baseAudioModel,
                    error: AudioErrorCode.drmProtected,
                };
            } finally {
                if (imageRecordingRequest) {
                    if (frames && imagePromise) await imagePromise.catch(() => undefined);
                    // Restore the subtitles/controls that were hidden for a clean capture
                    this._notifyScreenshotTaken(recordMediaCommand.src, tabId, frames?.captureId);
                }
            }
        }

        if (imagePromise) {
            try {
                const capturedImage = await imagePromise;
                imageModel = {
                    base64: capturedImage,
                    extension: 'jpeg',
                };
            } catch (e) {
                asbError('recording/screenshot', e);
                imageModel = {
                    base64: '',
                    extension: 'jpeg',
                    error: ImageErrorCode.captureFailed,
                };
            }
        }

        const retake = await latestRetake?.();
        if (retake) {
            imageModel = { base64: retake, extension: 'jpeg' };
            if (frameStrip) {
                this._releaseFrameStrip(frameStrip.captureId, tabId);
                frameStrip = undefined;
            }
        }

        if (frameStrip) {
            const { timestampsMs } = frameStrip;
            const index = timestampsMs.reduce(
                (best, timestamp, candidate) =>
                    Math.abs(timestamp - message.mediaTimestamp) < Math.abs(timestampsMs[best] - message.mediaTimestamp)
                        ? candidate
                        : best,
                0
            );
            const request: ExtensionToOffscreenDocumentCommand<FrameStripFrameMessage> = {
                sender: 'asbplayer-extension-to-offscreen-document',
                message: { command: 'get-frame-strip-frame', captureId: frameStrip.captureId, index, tabId },
            };
            const sampledFrame: { base64: string; timestampMs: number } | undefined = await browser.runtime
                .sendMessage(request)
                .catch(() => undefined);
            if (sampledFrame?.base64) {
                imageModel = { ...sampledFrame, extension: 'jpeg' };
                frameStrip = { ...frameStrip, initialIndex: index };
            } else {
                this._releaseFrameStrip(frameStrip.captureId, tabId);
                frameStrip = undefined;
            }
        }

        const card: CardModel = {
            image: imageModel,
            audio: audioModel,
            ...messageWithoutBulkFlag,
        };

        if (isBulkExport) {
            void this._cardPublisher.publishBulk(card, tabId, recordMediaCommand.src);
        } else {
            void this._cardPublisher.publish(
                card,
                message.postMineAction,
                tabId,
                recordMediaCommand.src,
                noteId,
                frameStrip
            );
        }
    }

    private _releaseFrameStrip(captureId: string, tabId: number) {
        const release: ExtensionToOffscreenDocumentCommand<ReleaseFrameStripMessage> = {
            sender: 'asbplayer-extension-to-offscreen-document',
            message: { command: 'release-frame-strip', captureId, tabId },
        };
        void browser.runtime.sendMessage(release).catch(() => undefined);
    }

    private _notifyScreenshotTaken(src: string, tabId: number, captureId?: string) {
        const command: ExtensionToVideoCommand<ScreenshotTakenMessage> = {
            sender: 'asbplayer-extension-to-video',
            message: { command: 'screenshot-taken', captureId },
            src,
        };
        void browser.tabs.sendMessage(tabId, command).catch(() => undefined);
    }
}
