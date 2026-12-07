import React, { useState, useEffect } from 'react';
import makeStyles from '@mui/styles/makeStyles';
import type { Theme } from '@mui/material/styles';
import Button from '@mui/material/Button';
import Slider from '@mui/material/Slider';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import InputAdornment from '@mui/material/InputAdornment';
import Tooltip from '@project/common/components/Tooltip';
import IconButton from '@mui/material/IconButton';
import CircularProgress from '@mui/material/CircularProgress';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PauseIcon from '@mui/icons-material/Pause';
import DownloadIcon from '@mui/icons-material/Download';
import type { AudioClip } from '@project/common/audio-clip';
import type { AudioTrimState } from '@project/common/hooks/use-anki-dialog-audio';
import { useTranslation } from 'react-i18next';
import Badge from '@mui/material/Badge';
import { asbInfo } from '@project/common/util/log';

const useStyles = makeStyles<Theme>((theme) => ({
    root: {
        cursor: 'pointer',
        '& input': {
            cursor: 'pointer',
        },
    },
    trimContainer: {
        marginTop: theme.spacing(-0.5),
        marginBottom: theme.spacing(1),
        paddingLeft: theme.spacing(1.5),
        paddingRight: theme.spacing(1.5),
    },
    trimHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.spacing(1),
    },
}));

const formatTrimSeconds = (ms: number) => `${(ms / 1000).toFixed(2)}s`;

interface Props {
    audioClip: AudioClip;
    timestampIntervalSelectionNotApplied: boolean;
    onPlayAudio: (e: React.MouseEvent<HTMLDivElement>) => void;
    onRerecord?: () => void;
    recording?: boolean;
    recordingFailed?: boolean;
    disabled?: boolean;
    trim?: AudioTrimState;
}

const useAudioHelperText = (audioClip?: AudioClip, onRerecord?: () => void, hasTrim?: boolean) => {
    const { t } = useTranslation();
    const [audioHelperText, setAudioHelperText] = useState<string>();
    const [audioClipPlayable, setAudioClipPlayable] = useState<boolean>();

    useEffect(() => {
        const update = () => {
            if (!audioClip) return;
            const playable = audioClip.error === undefined;
            setAudioClipPlayable(playable);

            if (playable) {
                if (onRerecord === undefined && !audioClip.isSliceable() && !hasTrim) {
                    setAudioHelperText(t('ankiDialog.cannotUpdateAudio'));
                } else {
                    setAudioHelperText(undefined);
                }
            } else {
                setAudioHelperText(t(audioClip.errorLocKey!));
            }
        };
        update();
        return audioClip?.onEvent('error', update);
    }, [audioClip, onRerecord, hasTrim, t]);

    return { audioHelperText, audioClipPlayable };
};

export default function AudioField({
    audioClip,
    timestampIntervalSelectionNotApplied,
    onPlayAudio,
    onRerecord,
    recording,
    recordingFailed,
    disabled,
    trim,
}: Props) {
    const classes = useStyles();
    const { t } = useTranslation();
    const [playing, setPlaying] = useState<boolean>(false);
    const audioActionsDisabled = disabled || recording || audioClip.error !== undefined;
    let audioActionElement: React.JSX.Element | undefined = undefined;
    const rerecordLabel = t(
        timestampIntervalSelectionNotApplied ? 'ankiDialog.rerecordAndApplySelection' : 'ankiDialog.rerecord'
    );

    useEffect(() => setPlaying(audioClip.playing), [audioClip]);
    useEffect(() => audioClip.onEvent('play', () => setPlaying(true)), [audioClip]);
    useEffect(() => audioClip.onEvent('pause', () => setPlaying(false)), [audioClip]);

    audioActionElement = (
        <>
            <Tooltip title={t('action.downloadAudio')}>
                <span>
                    <IconButton
                        disabled={audioActionsDisabled}
                        onClick={(e) => {
                            e.stopPropagation();
                            void audioClip.download().catch((error) => asbInfo('anki/ui', error));
                        }}
                        edge="end"
                    >
                        <DownloadIcon />
                    </IconButton>
                </span>
            </Tooltip>
            <IconButton
                aria-label={playing ? t('ankiDialog.pauseAudio') : t('ankiDialog.playAudio')}
                disabled={audioActionsDisabled}
                onClick={() => {}}
                edge="end"
            >
                {playing && <PauseIcon />}
                {!playing && <PlayArrowIcon />}
            </IconButton>
            {onRerecord !== undefined && (
                <Tooltip title={rerecordLabel}>
                    <span>
                        <Badge invisible={!timestampIntervalSelectionNotApplied} badgeContent="!" color="error">
                            <IconButton
                                aria-label={rerecordLabel}
                                aria-busy={recording}
                                disabled={audioActionsDisabled}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onRerecord?.();
                                }}
                                edge="end"
                            >
                                {recording ? <CircularProgress size={24} /> : <FiberManualRecordIcon />}
                            </IconButton>
                        </Badge>
                    </span>
                </Tooltip>
            )}
        </>
    );

    const { audioHelperText, audioClipPlayable } = useAudioHelperText(audioClip, onRerecord, trim !== undefined);

    const handleTrimSliderChange = (_: Event, newValue: number | number[], activeThumb: number) => {
        if (!trim || !Array.isArray(newValue) || newValue.length < 2) {
            return;
        }
        trim.onChange(activeThumb === 0 ? 'start' : 'end', newValue[activeThumb]);
    };

    return (
        <div>
            <div className={classes.root} onClick={audioActionsDisabled ? undefined : onPlayAudio}>
                <TextField
                    variant="filled"
                    color="primary"
                    fullWidth
                    value={audioClip.name}
                    label={t('ankiDialog.audio')}
                    helperText={recordingFailed ? t('ankiDialog.audioCaptureFailed') : audioHelperText}
                    disabled={disabled || !audioClipPlayable}
                    slotProps={{
                        input: {
                            endAdornment: audioActionElement && (
                                <InputAdornment position="end">{audioActionElement}</InputAdornment>
                            ),
                        },
                    }}
                />
            </div>
            {trim && audioClipPlayable && (
                <div className={classes.trimContainer} role="group" aria-label={t('ankiDialog.trimAudio')}>
                    <div className={classes.trimHeader}>
                        <Typography variant="caption" color="textSecondary">
                            {`${t('ankiDialog.trimAudio')}: ${formatTrimSeconds(trim.startMs)} – ${formatTrimSeconds(trim.endMs)} (${formatTrimSeconds(trim.endMs - trim.startMs)})`}
                        </Typography>
                        <Button size="small" disabled={disabled || recording || !trim.isTrimmed} onClick={trim.onReset}>
                            {t('ankiDialog.resetAudioTrim')}
                        </Button>
                    </div>
                    <Slider
                        size="small"
                        value={[trim.startMs, trim.endMs]}
                        min={0}
                        max={trim.durationMs}
                        step={1}
                        shiftStep={100}
                        disableSwap
                        disabled={disabled || recording}
                        getAriaLabel={(index) =>
                            index === 0 ? t('ankiDialog.trimAudioStart') : t('ankiDialog.trimAudioEnd')
                        }
                        getAriaValueText={formatTrimSeconds}
                        valueLabelFormat={formatTrimSeconds}
                        valueLabelDisplay="auto"
                        onChange={handleTrimSliderChange}
                    />
                </div>
            )}
        </div>
    );
}
