import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, jest } from '@jest/globals';
import { ThemeProvider } from '@mui/material/styles';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { CardModel } from '@project/common';
import { MediaFragment } from '@project/common';
import { Anki } from '@project/common/anki';
import type { ExportParams } from '@project/common/anki';
import { AudioClip } from '@project/common/audio-clip';
import { addBlobUrl } from '@project/common/blob-url';
import AnkiDialog from '@project/common/components/AnkiDialog';
import en from '@project/common/locales/en.json';
import { defaultSettings } from '@project/common/settings';
import { createTheme } from '@project/common/theme';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('drops a replacement screenshot and exports it when an Anki image field is mapped', async () => {
    const card: CardModel = {
        subtitle: { text: 'Ik zie een foto.', start: 0, end: 1000, originalStart: 0, originalEnd: 1000, track: 0 },
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: [],
        image: {
            base64: 'UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/u3O3+HKn07O7/5Bjt57ed2AAAA=',
            extension: 'webp',
        },
        mediaTimestamp: 0,
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });
    const render = (imageField: string) =>
        act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open
                            disabled={false}
                            card={card}
                            onProceed={onProceed}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, imageField }}
                            anki={anki}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );

    try {
        await render('');
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
            'Choose an Image Field in Anki settings to save this picture.'
        );
        await render('Picture');
        expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
            'Choose an Image Field in Anki settings to save this picture.'
        );

        const replacement = { name: 'replacement.png', base64: 'AA==', extension: 'png' } as const;
        const decode = jest.spyOn(MediaFragment, 'pngImageFromBlob').mockResolvedValueOnce(replacement);
        const file = new File(['image'], 'replacement.png', { type: 'image/png' });
        const event = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
        const imageField = Array.from(document.querySelectorAll('input')).find((input) =>
            input.value.endsWith('.webp')
        );
        expect(imageField).toBeDefined();
        await act(async () => imageField?.dispatchEvent(event));
        expect(event.defaultPrevented).toBe(true);
        expect(decode).toHaveBeenCalledWith(file);
        expect(imageField?.value).toBe(replacement.name);

        decode.mockRejectedValueOnce(new Error('Invalid image'));
        const invalidDrop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(invalidDrop, 'dataTransfer', { value: { files: [file] } });
        await act(async () => imageField?.dispatchEvent(invalidDrop));
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Could not load that image');
        expect(imageField?.value).toBe(replacement.name);

        const exportButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent === 'Export'
        );
        await act(async () => exportButton?.click());
        const exportedImage = onProceed.mock.calls[0]?.[0].image;
        expect(exportedImage?.name).toBe(replacement.name);
        await expect(exportedImage?.base64()).resolves.toBe(replacement.base64);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        jest.restoreAllMocks();
    }
});

it('scrubs captured frames at their exact timestamps and exports only the last displayed image', async () => {
    const originalBase64 = 'UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/u3O3+HKn07O7/5Bjt57ed2AAAA=';
    const subtitle = { text: 'Dit is', start: 5000, end: 5200, originalStart: 5000, originalEnd: 5200, track: 0 };
    const card: CardModel = {
        subtitle,
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: [],
        image: { base64: originalBase64, extension: 'jpeg' },
        mediaTimestamp: 5110,
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const onCaptureStreamingFrame = jest.fn(async (_sessionId: string, timestampMs: number) => {
        await (timestampMs === 5005 ? first.promise : last.promise);
        return {
            ok: true,
            base64: timestampMs === 5005 ? 'FIRST_FRAME' : 'LAST_FRAME',
            extension: 'jpeg',
            timestampMs: timestampMs === 5110 ? 5111 : timestampMs,
        } as const;
    });

    const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
    class MockImage {
        naturalWidth = 320;
        naturalHeight = 180;
        onload: (() => void) | null = null;
        set src(_value: string) {
            queueMicrotask(() => this.onload?.());
        }
    }
    Object.defineProperty(globalThis, 'Image', { configurable: true, value: MockImage });

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open
                            disabled={false}
                            card={card}
                            onProceed={onProceed}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, imageField: 'Image' }}
                            anki={anki}
                            streamingImagePreview={{
                                sessionId: 'frames',
                                minTimestampMs: 5005,
                                maxTimestampMs: 5220,
                                initialTimestampMs: 5110,
                                frameTimestampsMs: [5005, 5110, 5220],
                            }}
                            onCaptureStreamingFrame={onCaptureStreamingFrame}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );
        await flushAsync();

        const slider = document.querySelector<HTMLInputElement>('input[aria-label="Screenshot frame timestamp"]');
        const exportButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent === 'Export'
        );
        expect(slider?.value).toBe('5110');
        expect(slider?.min).toBe('5005');
        expect(slider?.max).toBe('5220');
        const drag = await startSliderDrag(slider!, 5005);
        await drag.moveTo(5180);
        expect(slider?.value).toBe('5180');
        // The scrubber shows no timestamps; only screen readers get the shown frame's time.
        const visibleSliderText = () => slider!.closest('.MuiBox-root')?.textContent;
        expect(visibleSliderText()).toBe('');
        expect(slider?.getAttribute('aria-valuetext')).toBe('0m5.1s');
        // Frame loads don't disable the dialog's buttons, so they never flicker while scrubbing.
        expect(exportButton?.disabled).toBe(false);
        expect(onCaptureStreamingFrame.mock.calls).toEqual([['frames', 5005]]);

        // Export clicked mid-load waits for the frame the user picked instead of sending the old one.
        await act(async () => exportButton?.click());
        expect(onProceed).not.toHaveBeenCalled();

        await act(async () => first.resolve());
        expect(onCaptureStreamingFrame.mock.calls).toEqual([
            ['frames', 5005],
            ['frames', 5220],
        ]);
        expect(exportButton?.disabled).toBe(false);
        expect(document.querySelector('button[aria-label="Preview/edit"] img')?.getAttribute('src')).toContain(
            originalBase64
        );

        expect(onProceed).not.toHaveBeenCalled();

        await act(async () => last.resolve());
        expect(onProceed).toHaveBeenCalledTimes(1);
        await expect(onProceed.mock.calls[0][0].image?.base64()).resolves.toBe('LAST_FRAME');
        expect(document.querySelector('button[aria-label="Preview/edit"] img')?.getAttribute('src')).toContain(
            'LAST_FRAME'
        );
        expect(slider?.value).toBe('5180');
        expect(slider?.getAttribute('aria-valuetext')).toBe('0m5.2s');
        expect(visibleSliderText()).toBe('');
        await drag.release();
        // The thumb stays where the user let go instead of snapping to the frame's timestamp.
        expect(slider?.value).toBe('5180');

        await act(async () => slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
        expect(onCaptureStreamingFrame).toHaveBeenLastCalledWith('frames', 5110);
        expect(slider?.value).toBe('5220');
        expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not capture that frame');

        await act(async () => exportButton?.click());
        await expect(onProceed.mock.calls.at(-1)?.[0].image?.base64()).resolves.toBe('LAST_FRAME');
    } finally {
        await act(async () => root.unmount());
        container.remove();
        if (originalImage) Object.defineProperty(globalThis, 'Image', originalImage);
        else Reflect.deleteProperty(globalThis, 'Image');
    }
});

it.each([
    { name: 'expands to a neighboring cue', hasNeighbor: true, cueEnd: 2000, selectedEnd: 3000 },
    { name: 'expands an isolated cue', hasNeighbor: false, cueEnd: 2000, selectedEnd: 3000 },
    {
        name: 'retains a recording when resetting an isolated cue clamped to EOF',
        hasNeighbor: false,
        cueEnd: 3500,
        selectedEnd: 3200,
    },
])('$name', async ({ hasNeighbor, cueEnd, selectedEnd }) => {
    const subtitle = { text: 'Dit is', start: 1000, end: cueEnd, originalStart: 1000, originalEnd: cueEnd, track: 0 };
    const card: CardModel = {
        subtitle,
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: hasNeighbor
            ? [subtitle, { text: 'een zin.', start: 2100, end: 3000, originalStart: 2100, originalEnd: 3000, track: 0 }]
            : [subtitle],
        file: { name: 'episode.mp4', blobUrl: 'blob:anki-dialog-local-audio' },
        image: { base64: 'AA==', extension: 'webp' },
        mediaTimestamp: 1000,
    };
    addBlobUrl('blob:anki-dialog-local-audio');
    const originalMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
    Object.defineProperty(globalThis, 'MediaRecorder', {
        configurable: true,
        value: { isTypeSupported: () => true },
    });
    const record = jest.spyOn(AudioClip.prototype, 'blob').mockResolvedValue(new Blob(['audio']));
    jest.spyOn(AudioClip.prototype, 'sourceDurationMs').mockResolvedValue(3200);
    const slice = jest.spyOn(AudioClip.prototype, 'slice');
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });

    try {
        await act(async () => {
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open
                            disabled={false}
                            card={card}
                            onProceed={onProceed}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, preferMp3: false, audioPaddingStart: 100 }}
                            anki={anki}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            );
        });
        const end = document.querySelectorAll<HTMLInputElement>('input[type="range"]')[1];
        expect(end.max).toBe(hasNeighbor ? '3000' : '3200');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(end, String(selectedEnd));
            end.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(end.value).toBe(String(selectedEnd));
        expect(record).not.toHaveBeenCalled();

        const rerecord = document.querySelector<HTMLButtonElement>('button[aria-label="Rerecord"]');
        expect(rerecord).not.toBeNull();
        await act(async () => rerecord!.click());
        expect(record).toHaveBeenCalledTimes(1);
        expect(slice).toHaveBeenLastCalledWith(900, selectedEnd + 500);
        expect(rerecord!.getAttribute('aria-label')).toBe('Rerecord');
        const firstTake = record.mock.contexts[0];
        await act(async () => rerecord!.click());
        expect(record).toHaveBeenCalledTimes(2);
        expect(record.mock.contexts[1]).not.toBe(firstTake);

        record.mockRejectedValueOnce(new Error('Cannot capture audio'));
        await act(async () => rerecord!.click());
        expect(record).toHaveBeenCalledTimes(3);
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Audio capture failed');

        if (cueEnd > selectedEnd) {
            const reset = document.querySelector<HTMLButtonElement>('[aria-label="Reset"] button');
            expect(reset).not.toBeNull();
            await act(async () => reset!.click());
            expect(end.value).toBe(String(selectedEnd));
        }

        expect(document.querySelectorAll('input[type="range"]')).toHaveLength(2);

        const exportButton = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Export');
        await act(async () => exportButton!.click());
        expect(onProceed.mock.calls[0][0].text).toBe(hasNeighbor ? 'Dit is\neen zin.' : 'Dit is');
        expect(onProceed.mock.calls[0][0].audioClip).toBe(record.mock.contexts[1]);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        jest.restoreAllMocks();
        if (originalMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', originalMediaRecorder);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
    }
});

const flushAsync = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

const setRangeInputValue = async (input: HTMLInputElement, value: number) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value));
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

async function startSliderDrag(input: HTMLInputElement, initialTimestamp: number) {
    const slider = input.closest('.MuiSlider-root')!;
    const width = Number(input.max) - Number(input.min);
    jest.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
        ...slider.getBoundingClientRect(),
        left: 0,
        right: width,
        width,
    });
    const mouse = (target: EventTarget, type: string, timestamp: number, buttons: number) =>
        act(async () =>
            target.dispatchEvent(
                new MouseEvent(type, { bubbles: true, clientX: timestamp - Number(input.min), buttons })
            )
        );
    let timestamp = initialTimestamp;
    await mouse(slider, 'mousedown', timestamp, 1);
    return {
        async moveTo(target: number) {
            timestamp = target;
            await mouse(document, 'mousemove', timestamp, 1);
        },
        release: () => mouse(document, 'mouseup', timestamp, 0),
    };
}

it('trims captured streaming audio independently, previews and exports the same trimmed media, resets, and handles close/rerecord', async () => {
    const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
    const originalAudio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    let decodedDurationSec = 2;
    const closeContext = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const decodeAudioData = jest.fn(async () => {
        const sampleRate = 1000;
        const length = Math.round(sampleRate * decodedDurationSec);
        const channel = new Float32Array(length);
        for (let i = 0; i < length; ++i) {
            channel[i] = ((i % 200) - 100) / 100;
        }
        return {
            sampleRate,
            numberOfChannels: 1,
            length,
            duration: decodedDurationSec,
            getChannelData: () => channel,
        };
    });

    Object.defineProperty(globalThis, 'AudioContext', {
        configurable: true,
        value: class FakeAudioContext {
            decodeAudioData = decodeAudioData;
            close = closeContext;
        },
    });

    const previewBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    URL.createObjectURL = jest.fn((blob: Blob) => {
        previewBlobs.push(blob);
        return `blob:preview-${previewBlobs.length}`;
    });
    URL.revokeObjectURL = jest.fn((url: string) => {
        revokedUrls.push(url);
    });

    const pauseMock = jest.fn();
    const playMock = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'Audio', {
        configurable: true,
        value: class FakeAudio {
            src = '';
            preload = '';
            onended: (() => void) | null = null;
            onerror: (() => void) | null = null;
            play = playMock;
            pause = pauseMock;
            load = jest.fn();
            removeAttribute = jest.fn();
        },
    });

    const subtitle = {
        text: 'Ik hoor dit geluid.',
        start: 1000,
        end: 3000,
        originalStart: 1000,
        originalEnd: 3000,
        track: 0,
    };
    const originalImage = {
        base64: 'UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/u3O3+HKn07O7/5Bjt57ed2AAAA=',
        extension: 'webp' as const,
    };
    const makeStreamingCard = (base64: string, end = 3000): CardModel => ({
        subtitle,
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: [subtitle],
        audio: {
            base64,
            extension: 'webm',
            paddingStart: 0,
            paddingEnd: 0,
            start: 1000,
            end,
            playbackRate: 1,
        },
        image: originalImage,
        mediaTimestamp: 1000,
    });

    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const onRerecord = jest.fn();
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });

    const renderDialog = (props: { open: boolean; card: CardModel; timestampInterval?: number[] }) =>
        act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open={props.open}
                            disabled={false}
                            card={props.card}
                            onProceed={onProceed}
                            onRerecord={onRerecord}
                            timestampInterval={props.timestampInterval}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, preferMp3: false }}
                            anki={anki}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );

    try {
        const firstCard = makeStreamingCard('AQIDBA==');
        await renderDialog({ open: true, card: firstCard });
        await flushAsync();

        const startSlider = document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range start"]');
        const endSlider = document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range end"]');
        const findReset = () => document.querySelector<HTMLButtonElement>('button[aria-label="Reset"]');
        const findRerecord = () =>
            document.querySelector<HTMLButtonElement>('button[aria-label="Record selected time range"]');
        const findExport = () =>
            Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Export');

        expect(startSlider?.value).toBe('1000');
        expect(endSlider?.value).toBe('3000');
        expect(findRerecord()).toBeNull();

        await setRangeInputValue(startSlider!, 1400);
        expect(startSlider!.value).toBe('1400');
        expect(endSlider!.value).toBe('3000');
        await setRangeInputValue(endSlider!, 2400);
        expect(startSlider!.value).toBe('1400');
        expect(endSlider!.value).toBe('2400');
        expect(findRerecord()).toBeNull();

        const playButton = document.querySelector<HTMLButtonElement>('button[aria-label="Play audio"]');
        await act(async () => playButton!.click());
        expect(playMock).toHaveBeenCalledTimes(1);
        expect(previewBlobs).toHaveLength(1);
        // 1000ms trimmed at 1000Hz mono 16-bit PCM => 44 + 2000 = 2044 bytes
        expect(previewBlobs[0].size).toBe(2044);
        await act(async () => findExport()!.click());
        const exportedParams = onProceed.mock.calls[0][0];
        expect(exportedParams.text).toBe('Ik hoor dit geluid.');
        await expect(exportedParams.image?.base64()).resolves.toBe(originalImage.base64);
        await expect(exportedParams.audioClip?.blob()).resolves.toBe(previewBlobs[0]);

        await act(async () => findReset()!.click());
        expect(startSlider!.value).toBe('1000');
        expect(endSlider!.value).toBe('3000');
        expect(findRerecord()).toBeNull();
        await act(async () => findExport()!.click());
        await expect(onProceed.mock.calls[1][0].audioClip?.base64()).resolves.toBe('AQIDBA==');

        await setRangeInputValue(endSlider!, 3500);
        expect(findRerecord()).not.toBeNull();
        await setRangeInputValue(endSlider!, 3000);
        expect(findRerecord()).toBeNull();
        await setRangeInputValue(startSlider!, 500);
        expect(findRerecord()).not.toBeNull();
        await act(async () => findRerecord()!.click());
        expect(onRerecord).toHaveBeenCalledTimes(1);
        expect(pauseMock).toHaveBeenCalled();

        // A screenshot retake reopens the same recording with the draft's selection.
        await renderDialog({ open: false, card: firstCard });
        await renderDialog({ open: true, card: firstCard, timestampInterval: [1300, 2400] });
        await flushAsync();
        expect(document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range start"]')?.value).toBe(
            '1300'
        );
        expect(document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range end"]')?.value).toBe('2400');

        await renderDialog({ open: false, card: firstCard });
        decodedDurationSec = 3;
        await renderDialog({ open: true, card: makeStreamingCard('BQYHCA==', 4500) });
        await flushAsync();
        expect(document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range start"]')?.value).toBe(
            '1000'
        );
        const shortEnd = document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range end"]');
        expect(shortEnd?.value).toBe('4000');
        expect(findRerecord()).toBeNull();
        await setRangeInputValue(shortEnd!, 2500);
        await act(async () => findExport()!.click());
        const shortTrim = await onProceed.mock.calls[2][0].audioClip?.blob();
        expect(shortTrim?.size).toBe(44 + 1500 * 2);
        expect(closeContext).toHaveBeenCalled();
        expect(revokedUrls.length).toBeGreaterThan(0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        jest.restoreAllMocks();
        if (originalAudioContext) Object.defineProperty(globalThis, 'AudioContext', originalAudioContext);
        else Reflect.deleteProperty(globalThis, 'AudioContext');
        if (originalAudio) Object.defineProperty(globalThis, 'Audio', originalAudio);
        else Reflect.deleteProperty(globalThis, 'Audio');
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
    }
});

it.each(['AQID', 'invalid!'])('keeps the original clip when decoding %s fails', async (base64) => {
    const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
    Object.defineProperty(globalThis, 'AudioContext', {
        configurable: true,
        value: class FailingAudioContext {
            decodeAudioData = jest.fn(async () => {
                throw new Error('Corrupt audio');
            });
            close = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
        },
    });

    const subtitle = { text: 'Hallo.', start: 0, end: 1000, originalStart: 0, originalEnd: 1000, track: 0 };
    const card: CardModel = {
        subtitle,
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: [subtitle],
        audio: {
            base64,
            extension: 'webm',
            paddingStart: 0,
            paddingEnd: 0,
            start: 0,
            end: 1000,
        },
        mediaTimestamp: 0,
    };

    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open
                            disabled={false}
                            card={card}
                            onProceed={onProceed}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, preferMp3: false }}
                            anki={anki}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );
        await flushAsync();

        const exportButton = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Export');
        const end = document.querySelector<HTMLInputElement>('input[aria-label="Subtitle range end"]');
        await setRangeInputValue(end!, 800);
        expect(exportButton?.disabled).toBe(true);
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Could not trim the audio');
        const reset = document.querySelector<HTMLButtonElement>('button[aria-label="Reset"]');
        await act(async () => reset!.click());
        await act(async () => exportButton!.click());
        await expect(onProceed.mock.calls[0][0].audioClip?.base64()).resolves.toBe(base64);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        jest.restoreAllMocks();
        if (originalAudioContext) Object.defineProperty(globalThis, 'AudioContext', originalAudioContext);
        else Reflect.deleteProperty(globalThis, 'AudioContext');
    }
});

it('applies inline streaming frames as the slider moves, preserves the last frame on failure, and keeps the slider after a drop', async () => {
    const originalBase64 = 'UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/u3O3+HKn07O7/5Bjt57ed2AAAA=';
    const beforeBase64 = 'BEFORE_FRAME_BASE64';
    const afterBase64 = 'AFTER_FRAME_BASE64';
    const subtitle = {
        text: 'Ik heb de trein gemist.',
        start: 5000,
        end: 8000,
        originalStart: 5000,
        originalEnd: 8000,
        track: 0,
    };
    const card: CardModel = {
        subtitle,
        subtitleFileName: 'episode.srt',
        surroundingSubtitles: [subtitle],
        image: {
            base64: originalBase64,
            extension: 'jpeg',
        },
        mediaTimestamp: 6000,
    };
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onProceed = jest.fn<(params: ExportParams) => Promise<void>>().mockResolvedValue(undefined);
    const releaseFirstCapture = Promise.withResolvers<void>();
    const onCaptureStreamingFrame = jest
        .fn<
            (
                sessionId: string,
                timestampMs: number
            ) => Promise<
                | {
                      readonly ok: true;
                      readonly base64: string;
                      readonly extension: 'jpeg';
                      readonly timestampMs: number;
                  }
                | {
                      readonly ok: false;
                      readonly reason: 'stale' | 'busy' | 'unavailable' | 'inactive-tab' | 'capture-failed';
                      readonly message: string;
                  }
            >
        >()
        .mockImplementationOnce(async () => {
            await releaseFirstCapture.promise;
            return { ok: true, base64: beforeBase64, extension: 'jpeg', timestampMs: 5000 };
        })
        .mockResolvedValueOnce({ ok: false, reason: 'inactive-tab', message: 'inactive' })
        .mockResolvedValueOnce({ ok: true, base64: afterBase64, extension: 'jpeg', timestampMs: 7000 });
    const anki = new Anki(defaultSettings, {
        fetch: async (_url, { action }) => ({ result: action === 'version' ? 6 : [], error: null }),
    });

    const originalImage = globalThis.Image;
    class MockImage {
        naturalWidth = 320;
        naturalHeight = 180;
        onload: (() => void) | null = null;
        set src(_value: string) {
            queueMicrotask(() => this.onload?.());
        }
    }
    (globalThis as unknown as { Image: typeof Image }).Image = MockImage as unknown as typeof Image;

    try {
        await act(async () =>
            root.render(
                <I18nextProvider i18n={i18n}>
                    <ThemeProvider theme={createTheme('dark')}>
                        <AnkiDialog
                            open
                            disabled={false}
                            card={card}
                            onProceed={onProceed}
                            onCancel={() => {}}
                            onCopyToClipboard={() => {}}
                            mp3Encoder={async (blob) => blob}
                            settings={{ ...defaultSettings, imageField: 'Image' }}
                            anki={anki}
                            streamingImagePreview={{
                                sessionId: 'session-1',
                                minTimestampMs: 1000,
                                maxTimestampMs: 11000,
                                initialTimestampMs: 6000,
                            }}
                            onCaptureStreamingFrame={onCaptureStreamingFrame}
                        />
                    </ThemeProvider>
                </I18nextProvider>
            )
        );
        await flushAsync();

        const slider = document.querySelector<HTMLInputElement>('input[aria-label="Screenshot frame timestamp"]');
        const findButton = (label: string) =>
            Array.from(document.querySelectorAll('button')).find((button) => button.textContent === label);
        expect(slider?.value).toBe('6000');
        expect(findButton('Confirm')).toBeUndefined();

        await setRangeInputValue(slider!, 5000);
        expect(document.querySelector('[aria-label="Capturing frame…"]')).toBeNull();
        await setRangeInputValue(slider!, 5500);
        await setRangeInputValue(slider!, 6000);
        expect(onCaptureStreamingFrame.mock.calls).toEqual([['session-1', 5000]]);
        await act(async () => releaseFirstCapture.resolve());
        await flushAsync();
        expect(document.body.textContent).toContain('Keep the video tab active to preview another frame.');
        expect(slider?.value).toBe('5000');
        expect(document.querySelector('button[aria-label="Preview/edit"] img')?.getAttribute('src')).toContain(
            beforeBase64
        );

        const drag = await startSliderDrag(slider!, 5000);
        await drag.moveTo(7137);
        await flushAsync();
        expect(onCaptureStreamingFrame.mock.calls).toEqual([
            ['session-1', 5000],
            ['session-1', 6000],
            ['session-1', 7137],
        ]);
        expect(document.querySelector('button[aria-label="Preview/edit"] img')?.getAttribute('src')).toContain(
            afterBase64
        );
        expect(slider?.value).toBe('7137');
        expect(slider?.getAttribute('aria-valuetext')).toBe('0m07s');
        await drag.release();
        expect(slider?.value).toBe('7137');

        await act(async () => findButton('Export')?.click());
        await flushAsync();
        const exported = onProceed.mock.calls[0]?.[0];
        expect(exported?.text).toBe('Ik heb de trein gemist.');
        await expect(exported?.image?.base64()).resolves.toBe(afterBase64);

        const replacement = { name: 'replacement.png', base64: 'AA==', extension: 'png' } as const;
        jest.spyOn(MediaFragment, 'pngImageFromBlob').mockResolvedValueOnce(replacement);
        const imageInputAfterScrubbing = Array.from(document.querySelectorAll('input')).find((input) =>
            input.value.endsWith('.jpeg')
        );
        const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(dropEvent, 'dataTransfer', {
            value: { files: [new File(['img'], 'replacement.png', { type: 'image/png' })] },
        });
        await act(async () => imageInputAfterScrubbing?.dispatchEvent(dropEvent));
        await flushAsync();

        expect(document.querySelector('input[aria-label="Screenshot frame timestamp"]')).not.toBeNull();
        expect(document.querySelector('button[aria-label="Preview/edit"] img')?.getAttribute('src')).toContain(
            replacement.base64
        );
    } finally {
        await act(async () => root.unmount());
        container.remove();
        jest.restoreAllMocks();
        (globalThis as unknown as { Image: typeof Image }).Image = originalImage;
    }
});
