import React, { useState } from 'react';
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

interface StyleProps {
    dataUrl: string;
}

const useStyles = makeStyles<Theme, StyleProps>((theme) => ({
    root: {
        cursor: 'pointer',
        '& input': {
            cursor: 'pointer',
        },
    },
    dropTarget: {
        outline: `2px solid ${theme.palette.primary.main}`,
        outlineOffset: -2,
        borderRadius: theme.shape.borderRadius,
    },
    imagePreview: ({ dataUrl }) => {
        if (dataUrl) {
            return {
                position: 'relative',
                top: 8,
                borderRadius: 2,
                marginRight: 8,
            };
        }

        return {};
    },
}));

interface Props {
    onViewImage: (e: React.MouseEvent<HTMLDivElement>) => void;
    onCopyImageToClipboard: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
    onDropImage: (data: DataTransfer) => void;
    image?: MediaFragment;
    copyEnabled: boolean;
    disabled: boolean;
    dropping: boolean;
    dropFailed: boolean;
    canPreviewEdit?: boolean;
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
    canPreviewEdit,
}: Props) {
    const { t } = useTranslation();
    const { dataUrl, width, height } = useImageData({ image, smoothTransition: false });
    const classes = useStyles({ dataUrl });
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
    const resizeRatio = height === 0 ? 0 : 20 / height;
    const copyAllowed = copyEnabled && imageAvailable && !image.animated;

    return (
        <div
            className={dragOver ? `${classes.root} ${classes.dropTarget}` : classes.root}
            onClick={imageAvailable ? onViewImage : undefined}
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
                helperText={helperText}
                error={dropFailed}
                disabled={disabled}
                slotProps={{
                    input: {
                        readOnly: true,
                        startAdornment:
                            dataUrl &&
                            width > 0 &&
                            height > 0 &&
                            (image?.extension === 'webm' ? (
                                <video
                                    src={dataUrl}
                                    width={width * resizeRatio}
                                    height={height * resizeRatio}
                                    className={classes.imagePreview}
                                    autoPlay
                                    loop
                                    muted
                                    playsInline
                                />
                            ) : (
                                <img
                                    src={dataUrl}
                                    width={width * resizeRatio}
                                    height={height * resizeRatio}
                                    className={classes.imagePreview}
                                />
                            )),
                        endAdornment: (
                            <InputAdornment position="end">
                                <>
                                    <Tooltip
                                        disabled={!(canPreviewEdit || image?.canChangeTimestamp) || !imageAvailable}
                                        title={t('ankiDialog.imagePreview')}
                                    >
                                        <span>
                                            <IconButton disabled={!imageAvailable} onClick={() => {}} edge="end">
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
        </div>
    );
}
