import { asbError } from '@project/common/util/log';
import type { MediaFragment } from '@project/common';
import { CancelledMediaFragmentDataRenderingError } from '@project/common';
import { useEffect, useState } from 'react';

const mediaFragmentDimensionsLoader = (
    image: MediaFragment,
    dataUrl: string,
    onLoad: (width: number, height: number) => void
) => {
    if (image.extension === 'webm') {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => {
            onLoad(video.videoWidth, video.videoHeight);
        };
        video.src = dataUrl;

        return () => {
            video.onloadedmetadata = null;
            video.removeAttribute('src');
            video.load();
        };
    }

    const img = new Image();
    img.onload = () => {
        onLoad(img.width, img.height);
    };
    img.src = dataUrl;

    return () => {
        img.onload = null;
        img.src = '';
    };
};

export const useImageData = ({ image, smoothTransition }: { image?: MediaFragment; smoothTransition: boolean }) => {
    const [loaded, setLoaded] = useState<{ image: MediaFragment; dataUrl: string; width: number; height: number }>();

    useEffect(() => {
        if (!image || image.error !== undefined) {
            return;
        }

        let cancelled = false;
        let cleanupLoadedMedia: (() => void) | undefined;

        image
            .dataUrl()
            .then((nextDataUrl) => {
                if (cancelled) {
                    return;
                }

                cleanupLoadedMedia = mediaFragmentDimensionsLoader(image, nextDataUrl, (nextWidth, nextHeight) => {
                    if (cancelled) {
                        return;
                    }

                    setLoaded({ image, dataUrl: nextDataUrl, width: nextWidth, height: nextHeight });
                });
            })
            .catch((e) => {
                if (!(e instanceof CancelledMediaFragmentDataRenderingError)) {
                    asbError('image', e);
                }
            });

        return () => {
            cancelled = true;
            cleanupLoadedMedia?.();
        };
    }, [image]);

    if (loaded && (smoothTransition || loaded.image === image)) {
        const { dataUrl, width, height } = loaded;
        return { dataUrl, width, height };
    }
    return { dataUrl: '', width: 0, height: 0 };
};
