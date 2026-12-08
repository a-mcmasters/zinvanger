import { describe, expect, it, jest } from '@jest/globals';
import {
    armAnimatedWebpCapture,
    armingTabCapture,
    cancelFrameStripArm,
    cropDimensions,
    takeArmedAnimatedWebpCapture,
} from '@project/extension/src/services/animated-webp-capture';

const viewport = { width: 1000, height: 500, devicePixelRatio: 2 };

describe('cropDimensions', () => {
    it('maps the CSS pixel rect onto the captured frame using the viewport size', () => {
        const rect = { left: 100, top: 50, width: 400, height: 200 };

        expect(cropDimensions(2000, 1000, viewport, rect, 0, 0)).toEqual({
            sx: 200,
            sy: 100,
            sw: 800,
            sh: 400,
            dw: 800,
            dh: 400,
        });
    });

    it('scales the crop down to the max width and height', () => {
        const rect = { left: 0, top: 0, width: 1000, height: 500 };

        expect(cropDimensions(2000, 1000, viewport, rect, 500, 0)).toMatchObject({
            sw: 2000,
            sh: 1000,
            dw: 500,
            dh: 250,
        });
    });

    it('uses the whole frame when the rect is empty', () => {
        const rect = { left: 0, top: 0, width: 0, height: 0 };

        expect(cropDimensions(2000, 1000, viewport, rect, 0, 0)).toMatchObject({ sw: 2000, sh: 1000 });
    });
});

it('stops a stream that resolves after its frame-strip owner cancels', async () => {
    const stop = jest.fn();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    let complete = () => {};
    const media = new Promise((resolve) => {
        complete = () => resolve({ getTracks: () => [{ stop }] });
    });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: () => media },
    });
    try {
        const arm = armAnimatedWebpCapture('stream', 10, 0.9, true, viewport, 7, 10, 'mine');
        expect(armingTabCapture()).toBe(true);
        cancelFrameStripArm(7, 'mine');
        complete();
        await expect(arm).rejects.toThrow('cancelled');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(takeArmedAnimatedWebpCapture(7, true, 'mine')).toBeUndefined();
        expect(armingTabCapture()).toBe(false);
    } finally {
        if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
        else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
});
