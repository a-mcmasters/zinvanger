import React, { useEffect, useRef, useState } from 'react';
import makeStyles from '@mui/styles/makeStyles';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import FileCopyIcon from '@mui/icons-material/FileCopy';
import { useTranslation } from 'react-i18next';
import type { CaptureStreamingFrameResult, MediaFragment, StreamingImagePreviewCapability } from '@project/common';
import { MediaFragmentErrorCode } from '@project/common';
import type { Theme } from '@mui/material/styles';
import { useImageData } from '@project/common/hooks/use-image-data';
import Tooltip from '@project/common/components/Tooltip';
import ImageIcon from '@mui/icons-material/Image';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Slider from '@mui/material/Slider';
import TimestampSliderLabel from '@project/common/components/TimestampSliderLabel';
import { humanReadableTime } from '@project/common/util';

const useStyles = makeStyles((theme: Theme) => ({
    dropTarget: {
        outline: `2px solid ${theme.palette.primary.main}`,
        outlineOffset: -2,
        borderRadius: theme.shape.borderRadius,
    },
    previewButton: {
        background: 'none',
        border: 0,
        padding: 0,
        width: '100%',
        display: 'block',
        cursor: 'zoom-in',
    },
    imagePreview: {
        display: 'block',
        width: '100%',
        height: 'auto',
        borderRadius: theme.shape.borderRadius,
    },
}));

export type StreamingImagePreviewCandidate = Extract<CaptureStreamingFrameResult, { ok: true }>;

interface StreamingImagePreviewProps {
    readonly capability: StreamingImagePreviewCapability;
    readonly captureFrame: (timestampMs: number, holdPosition?: boolean) => Promise<CaptureStreamingFrameResult>;
    readonly onPending?: (pending: boolean) => void;
    readonly onApply: (candidate: StreamingImagePreviewCandidate) => void;
}

function StreamingImageSlider({
    capability,
    captureFrame,
    onApply,
    onPending,
    disabled,
}: StreamingImagePreviewProps & { disabled: boolean }) {
    const { t } = useTranslation();
    const [value, setValue] = useState(capability.initialTimestampMs);
    const [error, setError] = useState<string>();
    const mounted = useRef(false);
    const inFlight = useRef(false);
    const queuedTarget = useRef<{ timestamp: number; holdPosition: boolean } | undefined>(undefined);
    const dragging = useRef(false);
    const appliedTimestamp = useRef(capability.initialTimestampMs);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            onPending?.(false);
        };
    }, [onPending]);

    function takeQueuedTarget() {
        const target = queuedTarget.current;
        queuedTarget.current = undefined;
        return target;
    }

    async function captureQueuedFrames() {
        if (inFlight.current) return;
        inFlight.current = true;
        try {
            while (mounted.current && queuedTarget.current !== undefined) {
                const target = takeQueuedTarget();
                if (!target) break;
                const { timestamp, holdPosition } = target;
                if (timestamp === appliedTimestamp.current && (!capability.docked || holdPosition)) continue;

                const result = await captureFrame(timestamp, holdPosition).catch(() => undefined);
                if (!mounted.current) return;

                const queued = queuedTarget.current;
                if (result?.ok) {
                    if (capability.docked && queued && !queued.holdPosition && queued.timestamp !== timestamp) continue;
                    appliedTimestamp.current = result.timestampMs;
                    onApply(result);
                } else if (queued === undefined) {
                    setError(
                        t(
                            result?.reason === 'inactive-tab'
                                ? 'ankiDialog.imageFrameCaptureInactiveTab'
                                : 'ankiDialog.imageFrameCaptureFailed'
                        )
                    );
                }
                if (!queued && !dragging.current) setValue(appliedTimestamp.current);
            }
        } finally {
            inFlight.current = false;
            if (mounted.current && !dragging.current && capability.docked) onPending?.(false);
        }
    }

    function requestCapture(timestamp: number, holdPosition = false) {
        setError(undefined);
        dragging.current = holdPosition;
        queuedTarget.current = { timestamp, holdPosition };
        if (capability.docked) onPending?.(true);
        void captureQueuedFrames();
    }

    return (
        <Box sx={{ px: 1 }}>
            <Slider
                aria-label={t('ankiDialog.imageFrameTimestamp')}
                value={value}
                min={capability.minTimestampMs}
                max={capability.maxTimestampMs}
                step={100}
                shiftStep={1000}
                slots={{ valueLabel: TimestampSliderLabel }}
                color="primary"
                disabled={disabled}
                valueLabelDisplay="auto"
                valueLabelFormat={(timestamp) => humanReadableTime(timestamp, true)}
                onChange={(_, timestamp) => {
                    if (typeof timestamp !== 'number') return;
                    setValue(timestamp);
                    if (!capability.captureOnRelease) requestCapture(timestamp, Boolean(capability.docked));
                }}
                onPointerCancel={() => {
                    if (dragging.current) requestCapture(value);
                }}
                onChangeCommitted={(_, timestamp) => {
                    if ((capability.captureOnRelease || capability.docked) && typeof timestamp === 'number') {
                        requestCapture(timestamp);
                    }
                }}
            />
            {error && <Alert severity="error">{error}</Alert>}
        </Box>
    );
}

function RecordedImageSlider({
    timestamps,
    initialTimestamp,
    captureFrame,
    onApply,
    onPending,
    disabled,
}: Omit<StreamingImagePreviewProps, 'capability'> & {
    timestamps: readonly number[];
    initialTimestamp: number;
    disabled: boolean;
}) {
    const { t } = useTranslation();
    const [value, setValue] = useState(() =>
        timestamps.reduce(
            (nearest, timestamp, index) =>
                Math.abs(timestamp - initialTimestamp) < Math.abs(timestamps[nearest] - initialTimestamp)
                    ? index
                    : nearest,
            0
        )
    );
    const appliedIndex = useRef(value);
    const [error, setError] = useState(false);
    const nextIndex = useRef<number | undefined>(undefined);
    const active = useRef(false);
    const inFlight = useRef(false);

    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
            onPending?.(false);
        };
    }, [onPending]);

    async function requestFrame(index: number) {
        nextIndex.current = index;
        if (inFlight.current) return;

        inFlight.current = true;
        onPending?.(true);
        try {
            while (active.current && nextIndex.current !== undefined) {
                const requestedIndex = nextIndex.current;
                nextIndex.current = undefined;
                if (requestedIndex === appliedIndex.current) continue;

                const timestamp = timestamps[requestedIndex];
                const result = await captureFrame(timestamp).catch(() => undefined);
                if (!active.current) return;
                if (nextIndex.current !== undefined && nextIndex.current !== requestedIndex) continue;

                if (result?.ok && result.timestampMs === timestamp) {
                    appliedIndex.current = requestedIndex;
                    onApply(result);
                } else {
                    setValue(appliedIndex.current);
                    setError(true);
                }
            }
        } finally {
            inFlight.current = false;
            if (active.current) onPending?.(false);
        }
    }

    function formatTimestamp(index: number) {
        return humanReadableTime(timestamps[index], true);
    }

    return (
        <Box sx={{ px: 1 }}>
            <Slider
                aria-label={t('ankiDialog.imageFrameTimestamp')}
                getAriaValueText={formatTimestamp}
                value={value}
                min={0}
                max={timestamps.length - 1}
                step={1}
                shiftStep={5}
                slots={{ valueLabel: TimestampSliderLabel }}
                color="primary"
                disabled={disabled}
                valueLabelDisplay="auto"
                valueLabelFormat={formatTimestamp}
                onChange={(_, index) => {
                    if (typeof index !== 'number') return;
                    setValue(index);
                    setError(false);
                    void requestFrame(index);
                }}
            />
            <Box
                aria-hidden="true"
                sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    typography: 'caption',
                    color: 'text.secondary',
                }}
            >
                <span>{formatTimestamp(0)}</span>
                <strong>{formatTimestamp(value)}</strong>
                <span>{formatTimestamp(timestamps.length - 1)}</span>
            </Box>
            {error && <Alert severity="error">{t('ankiDialog.imageFrameCaptureFailed')}</Alert>}
        </Box>
    );
}

interface Props {
    onViewImage: (e: React.MouseEvent<HTMLElement>) => void;
    onCopyImageToClipboard: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
    onDropImage: (data: DataTransfer) => void;
    image?: MediaFragment;
    copyEnabled: boolean;
    disabled: boolean;
    dropping: boolean;
    dropFailed: boolean;
    replacementImageDataUrl?: string;
    streamingPreview?: StreamingImagePreviewProps;
}

export default function ImageField({
    image,
    onViewImage,
    onCopyImageToClipboard,
    onDropImage,
    copyEnabled,
    disabled,
    dropping,
    dropFailed,
    replacementImageDataUrl,
    streamingPreview,
}: Props) {
    const { t } = useTranslation();
    const { dataUrl: loadedDataUrl } = useImageData({ image, smoothTransition: false });
    const dataUrl = replacementImageDataUrl ?? loadedDataUrl;
    const classes = useStyles();
    const [dragOver, setDragOver] = useState(false);
    const imageAvailable = image !== undefined && image.error === undefined;
    let helperText = t('ankiDialog.imageDropHint');
    if (image?.error === MediaFragmentErrorCode.fileLinkLost) {
        helperText = t('ankiDialog.imageFileLinkLost');
    } else if (image?.error === MediaFragmentErrorCode.captureFailed) {
        helperText = t('ankiDialog.imageCaptureFailed');
    }
    if (dropping) {
        helperText = t('ankiDialog.imageDropLoading');
    } else if (dropFailed) {
        helperText = t('ankiDialog.imageDropFailed');
    }
    const copyAllowed = copyEnabled && imageAvailable && !image.animated;

    return (
        <div
            className={dragOver ? classes.dropTarget : undefined}
            onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
                setDragOver(!disabled);
            }}
            onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
                    setDragOver(false);
                }
            }}
            onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragOver(false);
                if (!disabled) {
                    onDropImage(event.dataTransfer);
                }
            }}
        >
            <TextField
                variant="filled"
                color="primary"
                fullWidth
                value={image?.name ?? ''}
                label={t('ankiDialog.image')}
                onClick={imageAvailable ? onViewImage : undefined}
                helperText={helperText}
                error={dropFailed}
                disabled={disabled}
                slotProps={{
                    input: {
                        readOnly: true,
                        endAdornment: (
                            <InputAdornment position="end">
                                <>
                                    <Tooltip disabled={!imageAvailable} title={t('ankiDialog.imagePreview')}>
                                        <span>
                                            <IconButton disabled={!imageAvailable} onClick={onViewImage} edge="end">
                                                <ImageIcon />
                                            </IconButton>
                                        </span>
                                    </Tooltip>
                                    {copyAllowed && (
                                        <Tooltip disabled={!imageAvailable} title={t('ankiDialog.copyToClipboard')}>
                                            <span>
                                                <IconButton
                                                    disabled={!imageAvailable}
                                                    onClick={onCopyImageToClipboard}
                                                    edge="end"
                                                >
                                                    <FileCopyIcon />
                                                </IconButton>
                                            </span>
                                        </Tooltip>
                                    )}
                                </>
                            </InputAdornment>
                        ),
                    },
                }}
            />
            {imageAvailable && dataUrl && (
                <button
                    type="button"
                    className={classes.previewButton}
                    aria-label={t('ankiDialog.imagePreview')}
                    onClick={onViewImage}
                >
                    {image?.extension === 'webm' ? (
                        <video src={dataUrl} className={classes.imagePreview} autoPlay loop muted playsInline />
                    ) : (
                        <img src={dataUrl} className={classes.imagePreview} alt="" />
                    )}
                </button>
            )}
            {streamingPreview &&
                !dropping &&
                (streamingPreview.capability.frameTimestampsMs === undefined ? (
                    <StreamingImageSlider
                        key={streamingPreview.capability.sessionId}
                        {...streamingPreview}
                        disabled={disabled}
                    />
                ) : (
                    streamingPreview.capability.frameTimestampsMs.length > 1 && (
                        <RecordedImageSlider
                            key={streamingPreview.capability.sessionId}
                            timestamps={streamingPreview.capability.frameTimestampsMs}
                            initialTimestamp={streamingPreview.capability.initialTimestampMs}
                            captureFrame={streamingPreview.captureFrame}
                            onApply={streamingPreview.onApply}
                            onPending={streamingPreview.onPending}
                            disabled={disabled}
                        />
                    )
                ))}
        </div>
    );
}
