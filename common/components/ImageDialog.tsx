import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import makeStyles from '@mui/styles/makeStyles';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardMedia from '@mui/material/CardMedia';
import LinearProgress from '@mui/material/LinearProgress';
import Modal from '@mui/material/Modal';
import Paper from '@mui/material/Paper';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useTranslation } from 'react-i18next';
import type { CaptureStreamingFrameResult, MediaFragment, StreamingImagePreviewCapability } from '@project/common';
import { useImageData } from '@project/common/hooks/use-image-data';
import { humanReadableTime } from '@project/common/util';
import Tooltip from '@project/common/components/Tooltip';

interface ImageDimensions {
    width: number;
    height: number;
}

const useStyles = makeStyles(() => ({
    image: ({ width, height }: ImageDimensions) => ({
        width: width,
        height: height,
        backgroundSize: 'contain',
    }),
}));

// https://stackoverflow.com/questions/19014250/rerender-view-on-browser-resize-with-react
function useWindowSize() {
    const [size, setSize] = useState([0, 0]);

    useLayoutEffect(() => {
        function updateSize() {
            setSize([window.innerWidth, window.innerHeight]);
        }

        window.addEventListener('resize', updateSize);
        updateSize();

        return () => window.removeEventListener('resize', updateSize);
    }, []);

    return size;
}

export interface StreamingImagePreviewCandidate {
    readonly base64: string;
    readonly extension: 'jpeg';
    readonly timestampMs: number;
}

export interface StreamingImagePreviewProps {
    readonly capability: StreamingImagePreviewCapability;
    readonly captureFrame: (timestampMs: number) => Promise<CaptureStreamingFrameResult>;
    readonly onConfirm: (candidate: StreamingImagePreviewCandidate) => void;
}

type StreamingPreviewStatus =
    | { readonly kind: 'idle' }
    | { readonly kind: 'capturing'; readonly requestId: number; readonly targetTimestampMs: number }
    | { readonly kind: 'error'; readonly message: string };

interface StreamingPreviewState {
    readonly sessionId: string;
    readonly selectedTimestampMs: number;
    readonly candidate?: StreamingImagePreviewCandidate & { readonly dataUrl: string };
    readonly status: StreamingPreviewStatus;
}

interface Props {
    open: boolean;
    image?: MediaFragment;
    interval?: number[];
    timestampInterval?: number[];
    onClose: () => void;
    onTimestampChange: (timestamp: number) => void;
    onTimestampIntervalChange?: (timestampInterval: number[]) => void;
    streamingPreview?: StreamingImagePreviewProps;
}

interface ValueLabelComponentProps {
    children: React.ReactElement;
    open: boolean;
    value: number;
}

const ValueLabelComponent = ({ children, open, value }: ValueLabelComponentProps) => {
    return (
        <Tooltip open={open} enterTouchDelay={0} placement="bottom" title={value}>
            {children}
        </Tooltip>
    );
};

const clampTimestamp = (timestampMs: number, capability: StreamingImagePreviewCapability) =>
    Math.min(capability.maxTimestampMs, Math.max(capability.minTimestampMs, Math.round(timestampMs)));

const stepButtons = [
    { deltaMs: -1000, label: '-1s' },
    { deltaMs: -250, label: '-0.25s' },
    { deltaMs: 250, label: '+0.25s' },
    { deltaMs: 1000, label: '+1s' },
] as const;

export default function ImageDialog({
    open,
    image,
    interval,
    timestampInterval,
    onClose,
    onTimestampChange,
    onTimestampIntervalChange,
    streamingPreview,
}: Props) {
    const { t } = useTranslation();
    const { width, height, dataUrl } = useImageData({ image, smoothTransition: true });
    const [windowWidth, windowHeight] = useWindowSize();
    const requestSeqRef = useRef(0);
    const [streamingState, setStreamingState] = useState<StreamingPreviewState>();

    const streamingCapability = streamingPreview?.capability;
    const streamingSessionId = streamingCapability?.sessionId;
    const streamingInitialTimestampMs = streamingCapability?.initialTimestampMs;
    const streamingMinTimestampMs = streamingCapability?.minTimestampMs;
    const streamingMaxTimestampMs = streamingCapability?.maxTimestampMs;

    useEffect(() => {
        requestSeqRef.current += 1;
        if (!open || streamingSessionId === undefined || streamingInitialTimestampMs === undefined) {
            setStreamingState(undefined);
            return;
        }

        const clampedInitial = Math.min(
            streamingMaxTimestampMs ?? streamingInitialTimestampMs,
            Math.max(streamingMinTimestampMs ?? streamingInitialTimestampMs, Math.round(streamingInitialTimestampMs))
        );
        setStreamingState({
            sessionId: streamingSessionId,
            selectedTimestampMs: clampedInitial,
            candidate: undefined,
            status: { kind: 'idle' },
        });
    }, [open, streamingSessionId, streamingInitialTimestampMs, streamingMinTimestampMs, streamingMaxTimestampMs]);

    const handleClose = useCallback(() => {
        requestSeqRef.current += 1;
        setStreamingState(undefined);
        onClose();
    }, [onClose]);

    const requestStreamingCapture = useCallback(
        (timestampMs: number) => {
            if (!streamingPreview) {
                return;
            }

            const { capability, captureFrame } = streamingPreview;
            const targetTimestampMs = clampTimestamp(timestampMs, capability);
            const requestId = ++requestSeqRef.current;

            setStreamingState((current) => ({
                sessionId: capability.sessionId,
                selectedTimestampMs: targetTimestampMs,
                candidate: current?.sessionId === capability.sessionId ? current.candidate : undefined,
                status: { kind: 'capturing', requestId, targetTimestampMs },
            }));

            void captureFrame(targetTimestampMs).then((result) => {
                if (requestSeqRef.current !== requestId) {
                    return;
                }

                if (result.ok) {
                    setStreamingState((current) => {
                        if (!current || current.sessionId !== capability.sessionId) {
                            return current;
                        }
                        return {
                            ...current,
                            selectedTimestampMs: result.timestampMs,
                            candidate: {
                                base64: result.base64,
                                extension: result.extension,
                                timestampMs: result.timestampMs,
                                dataUrl: `data:image/${result.extension};base64,${result.base64}`,
                            },
                            status: { kind: 'idle' },
                        };
                    });
                    return;
                }

                const message =
                    result.reason === 'inactive-tab'
                        ? t('ankiDialog.imageFrameCaptureInactiveTab')
                        : t('ankiDialog.imageFrameCaptureFailed');
                setStreamingState((current) => {
                    if (!current || current.sessionId !== capability.sessionId) {
                        return current;
                    }
                    return {
                        ...current,
                        candidate: undefined,
                        selectedTimestampMs: capability.initialTimestampMs,
                        status: { kind: 'error', message },
                    };
                });
            });
        },
        [streamingPreview, t]
    );

    const handleConfirmStreaming = useCallback(() => {
        if (!streamingPreview || !streamingState?.candidate || streamingState.status.kind !== 'idle') {
            return;
        }

        const { base64, extension, timestampMs } = streamingState.candidate;
        requestSeqRef.current += 1;
        streamingPreview.onConfirm({ base64, extension, timestampMs });
        setStreamingState(undefined);
        onClose();
    }, [streamingPreview, streamingState, onClose]);

    let resizeRatio;

    if (width > 0 && height > 0) {
        resizeRatio = Math.min(1, Math.min(windowWidth / (2 * width), windowHeight / (2 * height)));
    } else {
        resizeRatio = 1;
    }

    const displayWidth = width * resizeRatio;
    const displayHeight = height * resizeRatio;
    const classes = useStyles({ width: displayWidth, height: displayHeight });

    if (!image || !dataUrl || !open) {
        return null;
    }

    const webm = image.extension === 'webm';
    const animated = image.animated;
    const activeStreamingPreview =
        !webm && !animated && streamingPreview && streamingState?.sessionId === streamingPreview.capability.sessionId
            ? streamingPreview
            : undefined;
    const displayedDataUrl =
        activeStreamingPreview && streamingState?.candidate ? streamingState.candidate.dataUrl : dataUrl;
    const isCapturing = activeStreamingPreview !== undefined && streamingState?.status.kind === 'capturing';
    const captureError =
        activeStreamingPreview !== undefined && streamingState?.status.kind === 'error'
            ? streamingState.status.message
            : undefined;

    return (
        <div>
            <Modal disableRestoreFocus style={{ width: '100vw', height: '100dvh' }} open={open} onClose={handleClose}>
                <div
                    style={{
                        position: 'absolute',
                        width: activeStreamingPreview ? Math.max(displayWidth, 340) : displayWidth,
                        height: activeStreamingPreview ? 'auto' : displayHeight,
                        maxWidth: '90vw',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                    }}
                >
                    <Card>
                        {webm ? (
                            <video
                                className={classes.image}
                                src={displayedDataUrl}
                                title={image.name}
                                controls
                                autoPlay
                                loop
                                muted
                            />
                        ) : (
                            <CardMedia
                                className={classes.image}
                                image={displayedDataUrl}
                                title={image.name}
                                style={activeStreamingPreview ? { margin: '0 auto' } : {}}
                            />
                        )}
                    </Card>
                    {!activeStreamingPreview && interval && image.canChangeTimestamp && !animated && (
                        <Slider
                            slots={{ valueLabel: ValueLabelComponent }}
                            color="primary"
                            value={image.timestamp}
                            min={interval[0]}
                            max={interval[1]}
                            onChange={(_: unknown, newValue: number | number[]) =>
                                onTimestampChange(newValue as number)
                            }
                            valueLabelFormat={(v) => humanReadableTime(v, true)}
                            valueLabelDisplay="on"
                            track={false}
                        />
                    )}
                    {webm && interval && timestampInterval && onTimestampIntervalChange && (
                        <Slider
                            slots={{ valueLabel: ValueLabelComponent }}
                            color="primary"
                            value={timestampInterval}
                            min={interval[0]}
                            max={interval[1]}
                            onChange={(_: unknown, newValue: number | number[]) =>
                                onTimestampIntervalChange(newValue as number[])
                            }
                            valueLabelFormat={(v) => humanReadableTime(v, true)}
                            valueLabelDisplay="on"
                        />
                    )}
                    {activeStreamingPreview && streamingState && (
                        <Paper elevation={4} sx={{ mt: 1, p: 1.5 }}>
                            <Stack spacing={1}>
                                <Box sx={{ px: 1 }}>
                                    <Slider
                                        aria-label={t('ankiDialog.imageFrameTimestamp')}
                                        slots={{ valueLabel: ValueLabelComponent }}
                                        color="primary"
                                        value={streamingState.selectedTimestampMs}
                                        min={activeStreamingPreview.capability.minTimestampMs}
                                        max={activeStreamingPreview.capability.maxTimestampMs}
                                        step={100}
                                        disabled={isCapturing}
                                        onChange={(_: unknown, newValue: number | number[]) => {
                                            if (typeof newValue !== 'number') return;
                                            setStreamingState((current) =>
                                                current ? { ...current, selectedTimestampMs: newValue } : current
                                            );
                                        }}
                                        onChangeCommitted={(_: unknown, newValue: number | number[]) => {
                                            if (typeof newValue !== 'number') return;
                                            requestStreamingCapture(newValue);
                                        }}
                                        valueLabelFormat={(v) => humanReadableTime(v, true)}
                                        valueLabelDisplay="auto"
                                        track={false}
                                    />
                                </Box>
                                <Stack direction="row" spacing={1} justifyContent="center" alignItems="center">
                                    {stepButtons.map(({ deltaMs, label }) => {
                                        const target = clampTimestamp(
                                            streamingState.selectedTimestampMs + deltaMs,
                                            activeStreamingPreview.capability
                                        );
                                        const atBound = target === streamingState.selectedTimestampMs;
                                        return (
                                            <Button
                                                key={label}
                                                size="small"
                                                variant="outlined"
                                                disabled={isCapturing || atBound}
                                                onClick={() => requestStreamingCapture(target)}
                                            >
                                                {label}
                                            </Button>
                                        );
                                    })}
                                </Stack>
                                {isCapturing && (
                                    <Stack spacing={0.5}>
                                        <LinearProgress />
                                        <Typography variant="caption" color="text.secondary" align="center">
                                            {t('ankiDialog.imageFrameCaptureLoading')}
                                        </Typography>
                                    </Stack>
                                )}
                                {captureError && <Alert severity="error">{captureError}</Alert>}
                                <Stack direction="row" spacing={1} justifyContent="flex-end">
                                    <Button size="small" onClick={handleClose}>
                                        {t('action.cancel')}
                                    </Button>
                                    <Button
                                        size="small"
                                        variant="contained"
                                        disabled={
                                            streamingState.status.kind !== 'idle' ||
                                            streamingState.candidate === undefined
                                        }
                                        onClick={handleConfirmStreaming}
                                    >
                                        {t('action.confirm')}
                                    </Button>
                                </Stack>
                            </Stack>
                        </Paper>
                    )}
                </div>
            </Modal>
        </div>
    );
}
