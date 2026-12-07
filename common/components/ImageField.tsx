import React, { useEffect, useRef, useState } from 'react';
import makeStyles from '@mui/styles/makeStyles';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import FileCopyIcon from '@mui/icons-material/FileCopy';
import { useTranslation } from 'react-i18next';
import type { MediaFragment } from '@project/common';
import { MediaFragmentErrorCode } from '@project/common';
import type { Theme } from '@mui/material/styles';
import { useImageData } from '@project/common/hooks/use-image-data';
import Tooltip from '@project/common/components/Tooltip';
import ImageIcon from '@mui/icons-material/Image';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import LinearProgress from '@mui/material/LinearProgress';
import Slider from '@mui/material/Slider';
import TimestampSliderLabel from '@project/common/components/TimestampSliderLabel';
import type { CaptureStreamingFrameResult, StreamingImagePreviewCapability } from '@project/common';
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
    readonly captureFrame: (timestampMs: number) => Promise<CaptureStreamingFrameResult>;
    readonly onApply: (candidate: StreamingImagePreviewCandidate) => void;
}

function StreamingImageSlider({
    capability,
    captureFrame,
    onApply,
    disabled,
}: StreamingImagePreviewProps & { disabled: boolean }) {
    const { t } = useTranslation();
    const [value, setValue] = useState(capability.initialTimestampMs);
    const [capturing, setCapturing] = useState(false);
    const [error, setError] = useState<string>();
    const mounted = useRef(false);
    const inFlight = useRef(false);
    const queuedTimestamp = useRef<number | undefined>(undefined);
    const appliedTimestamp = useRef(capability.initialTimestampMs);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    async function captureQueuedFrames() {
        if (inFlight.current) return;
        inFlight.current = true;
        setCapturing(true);
        try {
            while (mounted.current && queuedTimestamp.current !== undefined) {
                const timestamp = queuedTimestamp.current;
                queuedTimestamp.current = undefined;
                if (timestamp === appliedTimestamp.current) continue;

                const result = await captureFrame(timestamp).catch(() => undefined);
                if (!mounted.current) return;

                if (result?.ok) {
                    appliedTimestamp.current = result.timestampMs;
                    onApply(result);
                } else if (queuedTimestamp.current === undefined) {
                    setError(
                        t(
                            result?.reason === 'inactive-tab'
                                ? 'ankiDialog.imageFrameCaptureInactiveTab'
                                : 'ankiDialog.imageFrameCaptureFailed'
                        )
                    );
                }
                if (queuedTimestamp.current === undefined) setValue(appliedTimestamp.current);
            }
        } finally {
            inFlight.current = false;
            if (mounted.current) setCapturing(false);
        }
    }

    return (
        <Box sx={{ px: 1, position: 'relative' }}>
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
                    setError(undefined);
                    queuedTimestamp.current = timestamp;
                    void captureQueuedFrames();
                }}
            />
            {capturing && (
                <LinearProgress
                    aria-label={t('ankiDialog.imageFrameCaptureLoading')}
                    sx={{ position: 'absolute', insetInline: 8, bottom: 0 }}
                />
            )}
            {error && <Alert severity="error">{error}</Alert>}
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
    const { dataUrl: loadedDataUrl } = useImageData({ image, smoothTransition: true });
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
            {streamingPreview && !dropping && (
                <StreamingImageSlider
                    key={streamingPreview.capability.sessionId}
                    {...streamingPreview}
                    disabled={disabled}
                />
            )}
        </div>
    );
}
