import { asbError } from '@project/common/util/log';
import { configureExtensionLogProvider } from '@/services/extension-log-provider';
import type {
    StartRecordingAudioWithTimeoutMessage,
    StopRecordingAudioMessage,
    AudioBase64Message,
    StartRecordingAudioMessage,
    OffscreenDocumentToExtensionCommand,
    StartRecordingResponse,
    StopRecordingResponse,
    EncodeMp3InServiceWorkerMessage,
    AnimatedWebpCaptureRequest,
    ArmAnimatedWebpCaptureMessage,
    ArmAnimatedWebpCaptureResponse,
    FrameStripCaptureRequest,
    FrameStripFrameMessage,
    RecordedFrameStrip,
    ReleaseFrameStripMessage,
    StartPreviewTabCaptureMessage,
    StopPreviewTabCaptureMessage,
} from '@project/common';
import { AudioErrorCode, StartRecordingErrorCode, StopRecordingErrorCode } from '@project/common';
import AudioRecorder, { TimedRecordingInProgressError, NoRecordingInProgressError } from '@/services/audio-recorder';
import type { AnimatedWebpResult } from '@/services/animated-webp-capture';
import {
    activeAnimatedWebpCapture,
    armAnimatedWebpCapture,
    armingTabCapture,
    cancelFrameStripArm,
    releaseAnimatedWebpCapture,
    startAnimatedWebpCapture,
    takeArmedAnimatedWebpCapture,
} from '@/services/animated-webp-capture';
import { Mp3Encoder } from '@project/common/audio-clip';
import { base64ToBlob, bufferToBase64 } from '@project/common/base64';
import { mp3WorkerFactory } from '@/services/mp3-worker-factory';
import { PreviewTabCapture } from '@/services/preview-tab-capture';
import {
    claimFrameStrip,
    getFrameStripFrame,
    releaseFrameStrip,
    releaseTabFrameStrips,
    startFrameStripCapture,
} from '@/services/frame-strip-capture';

configureExtensionLogProvider();

const audioRecorder = new AudioRecorder();

const _encodeMp3 = async (base64: string) => {
    const blob = await (await fetch('data:audio/webm;base64,' + base64)).blob();
    const mp3Blob = await Mp3Encoder.encode(blob, mp3WorkerFactory);
    return bufferToBase64(await mp3Blob.arrayBuffer());
};

const _sendAudioBase64 = async (
    base64: string,
    requestId: string,
    encodeAsMp3: boolean,
    frameStrip?: RecordedFrameStrip
) => {
    if (base64 && encodeAsMp3) {
        try {
            base64 = await _encodeMp3(base64);
        } catch (error) {
            asbError('recording/encoding', error);
            base64 = '';
        }
    }

    const command: OffscreenDocumentToExtensionCommand<AudioBase64Message> = {
        sender: 'asbplayer-offscreen-document',
        message: {
            command: 'audio-base64',
            base64,
            requestId,
            frameStrip: base64 ? frameStrip : undefined,
            audioError: base64 ? undefined : AudioErrorCode.captureFailed,
        },
    };

    void browser.runtime.sendMessage(command);
    return Boolean(base64);
};

const _stream: (streamId: string) => Promise<MediaStream> = async (streamId: string) => {
    return navigator.mediaDevices.getUserMedia({
        audio: {
            // @ts-expect-error: The ts declaration is missing mandatory
            mandatory: {
                chromeMediaSource: 'tab',
                chromeMediaSourceId: streamId,
            },
        },
    });
};

let currentRequestId: string | undefined;

// An audio/video recording holds the tab capture for its whole duration.
let audioVideoBusy = false;
let timedFrameStrip:
    | {
          requestId: string;
          tabId: number;
          captureId: string;
          discarded: boolean;
          capture: Awaited<ReturnType<typeof startFrameStripCapture>>;
      }
    | undefined;

let previewCapture:
    | {
          id: string;
          capture: Promise<PreviewTabCapture>;
          timer?: ReturnType<typeof setTimeout>;
          busy: boolean;
      }
    | undefined;

async function stopPreviewCapture(sessionId: string) {
    const session = previewCapture;
    if (!session || session.id !== sessionId) return;
    previewCapture = undefined;
    clearTimeout(session.timer);
    await session.capture.then(
        (capture) => capture.stop(),
        () => undefined
    );
}

async function warmPreviewCapture(message: StartPreviewTabCaptureMessage) {
    if (previewCapture) return previewCapture.id === message.sessionId;
    if (!_canStart(true)) return false;
    const session = { id: message.sessionId, capture: PreviewTabCapture.start(message), busy: false };
    previewCapture = session;
    try {
        await session.capture;
        if (previewCapture !== session) return false;
        previewCapture.timer = setTimeout(() => void stopPreviewCapture(session.id), 1500);
        return true;
    } catch {
        await stopPreviewCapture(session.id);
        return false;
    }
}

async function capturePreviewFrame(message: StartPreviewTabCaptureMessage) {
    const { sessionId, streamId } = message;
    let session = previewCapture;
    if (!session && streamId === undefined) return { missing: true };
    if (session?.busy || (session && session.id !== sessionId) || !_canStart(true)) return { failed: true };
    if (!session) {
        session = { id: sessionId, capture: PreviewTabCapture.start(message), busy: false };
        previewCapture = session;
    }
    session.busy = true;
    clearTimeout(session.timer);
    try {
        const capture = await session.capture;
        if (previewCapture !== session) return { failed: true };
        const base64 = await capture.capture(message);
        if (previewCapture !== session) return { failed: true };
        session.timer = setTimeout(() => void stopPreviewCapture(sessionId), 1500);
        return { base64 };
    } catch {
        await stopPreviewCapture(sessionId);
        return { failed: true };
    } finally {
        session.busy = false;
    }
}

const recordingInProgressResponse: StartRecordingResponse = {
    started: false,
    error: { code: StartRecordingErrorCode.recordingInProgress, message: 'Another recording is already in progress' },
};

const armedCaptureMissingResponse: StartRecordingResponse = {
    started: false,
    armedCaptureMissing: true,
    error: { code: StartRecordingErrorCode.other, message: 'The armed tab capture is gone' },
};

// Audio-only recordings replace each other, but a recording that captures an image can't replace another one or be
// replaced, since it holds the tab capture until it's done.
const _canStart = (image: boolean) =>
    !audioVideoBusy &&
    !armingTabCapture() &&
    activeAnimatedWebpCapture() === undefined &&
    !(image && audioRecorder.isRecording);

// Uses the capture armed ahead of the mining seek, or arms one from streamId. Resolves to undefined when there's
// neither, so the sender can ask again with a stream id.
const _startAnimatedWebpCapture = async (
    image: AnimatedWebpCaptureRequest,
    streamId: string | undefined,
    tabId?: number,
    durationMs?: number
) => {
    let capture = streamId === undefined ? takeArmedAnimatedWebpCapture(tabId) : undefined;

    if (capture === undefined) {
        if (streamId === undefined) {
            return undefined;
        }

        await armAnimatedWebpCapture(streamId, image.fps, image.quality, true, image.viewport, tabId);
        capture = takeArmedAnimatedWebpCapture(tabId);
        if (!capture) return undefined;
    }

    const { viewport, rect, maxWidth, maxHeight } = image;
    return startAnimatedWebpCapture(capture, { durationMs, viewport, rect, maxWidth, maxHeight, playAudio: true });
};

const _startTimedFrameStrip = async (
    image: FrameStripCaptureRequest,
    { requestId, timeout, encodeAsMp3, tabId }: StartRecordingAudioWithTimeoutMessage,
    sendResponse: (response: StartRecordingResponse) => void
) => {
    const armed = tabId === undefined ? undefined : takeArmedAnimatedWebpCapture(tabId, true, image.captureId);
    if (!armed || tabId === undefined) {
        sendResponse(armedCaptureMissingResponse);
        return;
    }

    try {
        const capture = await startFrameStripCapture(armed, image, {
            durationMs: timeout,
            captureId: image.captureId,
            tabId,
        });
        timedFrameStrip = { requestId, tabId, captureId: image.captureId, discarded: false, capture };
    } catch (error) {
        asbError('recording/frame-strip', error);
        sendResponse(errorResponseForError(error));
        return;
    }

    sendResponse({ started: true });
    const { audioBase64, frameStrip } = await timedFrameStrip.capture.result.catch((error) => {
        asbError('recording/audio', error);
        return { audioBase64: '', frameStrip: undefined };
    });
    const discarded = timedFrameStrip.discarded;
    if (discarded && frameStrip) releaseFrameStrip(frameStrip.captureId, tabId);
    const sentAudio = await _sendAudioBase64(audioBase64, requestId, encodeAsMp3, discarded ? undefined : frameStrip);
    if (!sentAudio && frameStrip && !discarded) releaseFrameStrip(frameStrip.captureId, tabId);
};

const failedAnimatedWebp: AnimatedWebpResult = { base64: '' };

const _sendAnimatedWebp = async (recording: Promise<AnimatedWebpResult>, requestId: string, encodeAsMp3: boolean) => {
    const { base64, audioBase64, imageError } = await recording.catch((e) => {
        asbError('recording/animated-webp', e);
        return failedAnimatedWebp;
    });

    if (imageError) {
        asbError('recording/animated-webp', imageError);
    }

    let audio = audioBase64 ?? '';

    if (audio && encodeAsMp3) {
        try {
            audio = await _encodeMp3(audio);
        } catch (e) {
            asbError('recording/encoding', e);
            audio = '';
        }
    }

    const command: OffscreenDocumentToExtensionCommand<AudioBase64Message> = {
        sender: 'asbplayer-offscreen-document',
        message: {
            command: 'audio-base64',
            base64: audio,
            requestId,
            image: { base64 },
            audioError: audio ? undefined : AudioErrorCode.captureFailed,
        },
    };

    void browser.runtime.sendMessage(command);
};

const errorResponseForError = (e: any) => {
    let errorCode: StartRecordingErrorCode;

    if (e instanceof DOMException && e.name === 'AbortError') {
        errorCode = StartRecordingErrorCode.noActiveTabPermission;
    } else {
        errorCode = StartRecordingErrorCode.other;
    }

    return {
        started: false,
        error: { code: errorCode, message: e.message },
    };
};

window.onload = async () => {
    const listener = (request: any, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) => {
        if (request.sender === 'asbplayer-extension-to-offscreen-document') {
            switch (request.message.command) {
                case 'warm-preview-tab-capture': {
                    void warmPreviewCapture(request.message as StartPreviewTabCaptureMessage).then(sendResponse);
                    return true;
                }
                case 'capture-preview-tab-frame': {
                    void capturePreviewFrame(request.message as StartPreviewTabCaptureMessage).then(sendResponse);
                    return true;
                }
                case 'stop-preview-tab-capture': {
                    void stopPreviewCapture((request.message as StopPreviewTabCaptureMessage).sessionId).then(
                        sendResponse
                    );
                    return true;
                }
                case 'get-frame-strip-frame': {
                    const { captureId, index, tabId } = request.message as FrameStripFrameMessage;
                    void getFrameStripFrame(captureId, index, tabId).then(sendResponse, () => sendResponse());
                    return true;
                }
                case 'claim-frame-strip': {
                    const { captureId, tabId } = request.message as ReleaseFrameStripMessage;
                    sendResponse(claimFrameStrip(captureId, tabId));
                    return true;
                }
                case 'release-frame-strip': {
                    const { captureId, tabId } = request.message as ReleaseFrameStripMessage;
                    releaseFrameStrip(captureId, tabId);
                    sendResponse();
                    return true;
                }
                case 'release-tab-frame-strips': {
                    const { tabId } = request.message;
                    if (typeof tabId === 'number') {
                        if (timedFrameStrip?.tabId === tabId) {
                            timedFrameStrip.discarded = true;
                            timedFrameStrip.capture.stop();
                        }
                        releaseTabFrameStrips(tabId);
                    }
                    sendResponse();
                    return true;
                }
                case 'discard-frame-strip-arm': {
                    const { tabId, captureId } = request.message as ReleaseFrameStripMessage;
                    cancelFrameStripArm(tabId, captureId);
                    if (timedFrameStrip?.tabId === tabId && timedFrameStrip?.captureId === captureId) {
                        timedFrameStrip.discarded = true;
                        timedFrameStrip.capture.stop();
                    }
                    sendResponse();
                    return true;
                }
                case 'arm-animated-webp-capture': {
                    const armMessage = request.message as ArmAnimatedWebpCaptureMessage;

                    if (!_canStart(true)) {
                        const response: ArmAnimatedWebpCaptureResponse = {
                            armed: false,
                            error: 'Recording in progress',
                        };
                        sendResponse(response);
                        return true;
                    }

                    armAnimatedWebpCapture(
                        armMessage.streamId,
                        armMessage.fps,
                        armMessage.quality,
                        true,
                        armMessage.viewport,
                        armMessage.tabId,
                        armMessage.frameStripFps,
                        armMessage.captureId
                    ).then(
                        () => sendResponse({ armed: true }),
                        (e) => {
                            asbError('recording/animated-webp', e);
                            sendResponse({ armed: false, error: String(e?.message ?? e) });
                        }
                    );
                    return true;
                }
                case 'start-recording-audio-with-timeout': {
                    const startRecordingAudioWithTimeoutMessage =
                        request.message as StartRecordingAudioWithTimeoutMessage;
                    const { image, streamId, requestId, encodeAsMp3, timeout, tabId } =
                        startRecordingAudioWithTimeoutMessage;

                    if (!_canStart(image !== undefined)) {
                        sendResponse(recordingInProgressResponse);
                        return true;
                    }

                    if (image !== undefined && 'kind' in image) {
                        audioVideoBusy = true;
                        void _startTimedFrameStrip(image, startRecordingAudioWithTimeoutMessage, sendResponse).finally(
                            () => {
                                timedFrameStrip = undefined;
                                audioVideoBusy = false;
                            }
                        );
                        return true;
                    }

                    if (image !== undefined) {
                        audioVideoBusy = true;
                        _startAnimatedWebpCapture(image, streamId, tabId, timeout)
                            .then((capture) => {
                                if (capture === undefined) {
                                    sendResponse(armedCaptureMissingResponse);
                                    return;
                                }

                                sendResponse({ started: true });
                                return _sendAnimatedWebp(capture.result, requestId, encodeAsMp3);
                            })
                            .catch((e) => {
                                asbError('recording/animated-webp', e);
                                sendResponse(errorResponseForError(e));
                            })
                            .finally(() => {
                                audioVideoBusy = false;
                            });
                        return true;
                    }

                    _stream(streamId!)
                        .then((stream) => {
                            return audioRecorder.stopSafely().then(() =>
                                audioRecorder.startWithTimeout(
                                    stream,
                                    startRecordingAudioWithTimeoutMessage.timeout,
                                    () => {
                                        const successResponse: StartRecordingResponse = { started: true };
                                        sendResponse(successResponse);
                                    }
                                )
                            );
                        })
                        .then((audioBase64) =>
                            _sendAudioBase64(
                                audioBase64,
                                startRecordingAudioWithTimeoutMessage.requestId,
                                startRecordingAudioWithTimeoutMessage.encodeAsMp3
                            )
                        )
                        .catch((e) => {
                            asbError('recording/audio', e);
                            sendResponse(errorResponseForError(e));
                        });
                    return true;
                }
                case 'start-recording-audio': {
                    const startRecordingAudioMessage = request.message as StartRecordingAudioMessage;
                    const { image, streamId, tabId } = startRecordingAudioMessage;

                    if (!_canStart(image !== undefined)) {
                        sendResponse(recordingInProgressResponse);
                        return true;
                    }

                    currentRequestId = startRecordingAudioMessage.requestId;

                    if (image !== undefined && 'kind' in image) {
                        sendResponse({
                            started: false,
                            error: {
                                code: StartRecordingErrorCode.other,
                                message: 'A frame strip requires a timed recording',
                            },
                        });
                        return true;
                    }

                    if (image !== undefined) {
                        // Collected and released on stop
                        audioVideoBusy = true;
                        _startAnimatedWebpCapture(image, streamId, tabId)
                            .then((capture) => {
                                if (capture === undefined) {
                                    audioVideoBusy = false;
                                    sendResponse(armedCaptureMissingResponse);
                                    return;
                                }

                                sendResponse({ started: true });
                            })
                            .catch((e) => {
                                audioVideoBusy = false;
                                asbError('recording/animated-webp', e);
                                sendResponse(errorResponseForError(e));
                            });
                        return true;
                    }

                    _stream(streamId!)
                        .then((stream) => audioRecorder.stopSafely().then(() => audioRecorder.start(stream)))
                        .then(() => sendResponse({ started: true }))
                        .catch((e) => {
                            asbError('recording/audio', e);
                            sendResponse(errorResponseForError(e));
                        });
                    return true;
                }
                case 'stop-recording-audio': {
                    const stopRecordingAudioMessage = request.message as StopRecordingAudioMessage;
                    if (timedFrameStrip !== undefined) {
                        if (timedFrameStrip.requestId === stopRecordingAudioMessage.requestId) {
                            timedFrameStrip.capture.stop();
                        }
                        const response: StopRecordingResponse = {
                            stopped: false,
                            error: {
                                code: StopRecordingErrorCode.timedAudioRecordingInProgress,
                                message: 'Timed recording in progress',
                            },
                        };
                        sendResponse(response);
                        return true;
                    }

                    const animatedWebpCapture = activeAnimatedWebpCapture();

                    if (animatedWebpCapture !== undefined) {
                        animatedWebpCapture.stop();

                        if (animatedWebpCapture.timed) {
                            // Cut short. The timed recording still sends its own result.
                            const response: StopRecordingResponse = {
                                stopped: false,
                                error: {
                                    code: StopRecordingErrorCode.timedAudioRecordingInProgress,
                                    message: 'Timed recording in progress',
                                },
                            };
                            sendResponse(response);
                            return true;
                        }

                        sendResponse({ stopped: true });
                        void _sendAnimatedWebp(
                            animatedWebpCapture.result,
                            currentRequestId!,
                            stopRecordingAudioMessage.encodeAsMp3
                        ).finally(() => {
                            releaseAnimatedWebpCapture(animatedWebpCapture);
                            audioVideoBusy = false;
                        });
                        return true;
                    }

                    audioRecorder
                        .stop()
                        .then((audioBase64) => {
                            const successResponse: StopRecordingResponse = {
                                stopped: true,
                            };

                            sendResponse(successResponse);
                            void _sendAudioBase64(
                                audioBase64,
                                currentRequestId!,
                                stopRecordingAudioMessage.encodeAsMp3
                            );
                        })
                        .catch((e) => {
                            let errorCode: StopRecordingErrorCode;

                            if (e instanceof TimedRecordingInProgressError) {
                                errorCode = StopRecordingErrorCode.timedAudioRecordingInProgress;
                            } else if (e instanceof NoRecordingInProgressError) {
                                // Just no-op if nothing is recording--this can happen in bulk export.
                                errorCode = StopRecordingErrorCode.other;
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
                case 'encode-mp3': {
                    const encodeMp3Message = request.message as EncodeMp3InServiceWorkerMessage;
                    const { base64, extension } = encodeMp3Message;

                    Mp3Encoder.encode(base64ToBlob(base64, `audio/${extension}`), mp3WorkerFactory)
                        .then((blob) => blob.arrayBuffer())
                        .then((buffer) => sendResponse(bufferToBase64(buffer)))
                        .catch((error) => asbError('recording/encoding', error));
                    return true;
                }
            }
        }
    };
    browser.runtime.onMessage.addListener(listener);

    window.addEventListener('beforeunload', () => {
        browser.runtime.onMessage.removeListener(listener);
    });
};
