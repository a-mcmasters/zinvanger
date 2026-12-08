import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ImageCaptureParams } from '@project/common';
import { OffscreenAudioRecorder } from '@project/extension/src/services/audio-recorder-delegate';
import type { SettingsProvider } from '@project/common/settings';
import { StartRecordingErrorCode } from '@project/common';

jest.mock('@project/extension/src/services/build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('@project/extension/src/services/animated-webp-media', () => ({
    animatedWebpSettings: jest.fn(async () => ({ fps: 10, quality: 0.85 })),
}));
jest.mock('@project/extension/src/services/video-capturer', () => ({
    resolveCaptureArea: jest.fn(async () => ({
        rect: { left: 10, top: 20, width: 100, height: 100 },
        viewport: { width: 1000, height: 500, devicePixelRatio: 2 },
    })),
}));
jest.mock('@project/extension/src/services/offscreen-document', () => ({
    ensureOffscreenAudioServiceDocument: jest.fn(async () => undefined),
}));

const requester = { tabId: 1, src: 'blob:video' };
const captureParams: ImageCaptureParams = {
    maxWidth: 0,
    maxHeight: 0,
    rect: { left: 0, top: 0, width: 100, height: 100 },
    trimBlackBars: false,
};
const image = { captureParams, armed: false };

describe('OffscreenAudioRecorder', () => {
    let sendMessage: jest.Mock<(command: any) => Promise<unknown>>;
    let recorder: OffscreenAudioRecorder;
    const animatedWebp = {
        rect: { left: 10, top: 20, width: 100, height: 100 },
        viewport: { width: 1000, height: 500, devicePixelRatio: 2 },
        maxWidth: 0,
        maxHeight: 0,
        fps: 10,
        quality: 0.85,
    };
    const sentMessages = () => sendMessage.mock.calls.map(([command]) => command.message);

    beforeEach(() => {
        sendMessage = jest.fn(async () => ({ started: true }));
        (globalThis as any).browser = {
            runtime: { sendMessage },
            tabCapture: { getMediaStreamId: (_: unknown, callback: (id: string) => void) => callback('stream') },
        };
        recorder = new OffscreenAudioRecorder({} as SettingsProvider);
    });

    afterEach(() => {
        delete (globalThis as any).browser;
    });

    it('records audio only with a new stream when no image is requested', async () => {
        await recorder.startWithTimeout(1000, true, 'id', requester);

        expect(sentMessages()).toEqual([
            {
                command: 'start-recording-audio-with-timeout',
                timeout: 1000,
                encodeAsMp3: true,
                streamId: 'stream',
                requestId: 'id',
                tabId: requester.tabId,
                image: undefined,
            },
        ]);
    });

    it('asks for an animated WebP of the resolved capture area', async () => {
        await recorder.start('id', requester, image);

        expect(sentMessages()).toEqual([
            {
                command: 'start-recording-audio',
                streamId: 'stream',
                requestId: 'id',
                tabId: requester.tabId,
                image: animatedWebp,
            },
        ]);
    });

    it('uses the armed capture instead of a new stream', async () => {
        await recorder.startWithTimeout(1000, false, 'id', requester, { captureParams, armed: true });

        expect(sentMessages()).toHaveLength(1);
        expect(sentMessages()[0]).toMatchObject({ streamId: undefined, image: animatedWebp });
    });

    it('asks again with a new stream when the armed capture is gone', async () => {
        sendMessage.mockResolvedValueOnce({ started: false, armedCaptureMissing: true });

        await expect(
            recorder.startWithTimeout(1000, false, 'id', requester, { captureParams, armed: true })
        ).resolves.toEqual({ started: true });
        expect(sentMessages().map((message) => message.streamId)).toEqual([undefined, 'stream']);
    });

    it('sends an armed frame strip with the recording clock, owner, and screenshot settings', async () => {
        const frames = {
            captureId: 'strip',
            fps: 10,
            cropScreenshot: false,
            playbackClock: { mediaTimestampMs: 2000, clockTimestampMs: 0 },
            captureEndMs: 3000,
            playbackRate: 1.5,
        };
        await recorder.startWithTimeout(1000, false, 'id', requester, { captureParams, armed: true, frames });

        expect(sentMessages()).toHaveLength(1);
        expect(sentMessages()[0]).toMatchObject({
            streamId: undefined,
            tabId: requester.tabId,
            image: { kind: 'frames', trimBlackBars: false, ...frames, rect: animatedWebp.rect },
        });
    });

    it('retries audio alone when the frame strip arm is gone', async () => {
        const frames = {
            captureId: 'strip',
            fps: 10,
            cropScreenshot: true,
            playbackClock: { mediaTimestampMs: 0, clockTimestampMs: 0 },
            captureEndMs: 1000,
            playbackRate: 1,
        };
        sendMessage.mockResolvedValueOnce({ started: false, armedCaptureMissing: true });

        await expect(
            recorder.startWithTimeout(1000, false, 'id', requester, { captureParams, armed: true, frames })
        ).resolves.toEqual({ started: true });
        expect(sentMessages()).toEqual([
            expect.objectContaining({ streamId: undefined, image: expect.objectContaining({ kind: 'frames' }) }),
            { command: 'discard-frame-strip-arm', tabId: requester.tabId, captureId: 'strip' },
            expect.objectContaining({ streamId: 'stream', image: undefined }),
        ]);
    });

    it.each([
        {
            name: 'missing activeTab permission',
            message: 'Extension has not been invoked for the current page (see activeTab permission).',
            expectedCode: StartRecordingErrorCode.noActiveTabPermission,
        },
        {
            name: 'another capture error',
            message: 'Capture failed',
            expectedCode: StartRecordingErrorCode.other,
        },
    ])('reports $name without starting WebP recording', async ({ message, expectedCode }) => {
        const browserMock = (globalThis as any).browser;

        browserMock.tabCapture.getMediaStreamId = (_: unknown, callback: (id: string | undefined) => void) => {
            browserMock.runtime.lastError = { message };

            try {
                callback(undefined);
            } finally {
                delete browserMock.runtime.lastError;
            }
        };

        const response = await recorder.startWithTimeout(1000, false, 'id', requester, image);

        expect(response).toEqual({
            started: false,
            error: {
                code: expectedCode,
                message,
            },
        });
        expect(sendMessage).not.toHaveBeenCalled();
    });
});
