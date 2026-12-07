import React, { useState, useEffect } from 'react';
import makeStyles from '@mui/styles/makeStyles';
import TextField from '@mui/material/TextField';
import InputAdornment from '@mui/material/InputAdornment';
import Tooltip from '@project/common/components/Tooltip';
import IconButton from '@mui/material/IconButton';
import CircularProgress from '@mui/material/CircularProgress';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PauseIcon from '@mui/icons-material/Pause';
import DownloadIcon from '@mui/icons-material/Download';
import type { AudioClip } from '@project/common/audio-clip';
import { useTranslation } from 'react-i18next';
import Badge from '@mui/material/Badge';
import { asbInfo } from '@project/common/util/log';

const useStyles = makeStyles(() => ({
    root: {
        cursor: 'pointer',
        '& input': {
            cursor: 'pointer',
        },
    },
}));

interface Props {
    audioClip: AudioClip;
    timestampIntervalSelectionNotApplied: boolean;
    onPlayAudio: (e: React.MouseEvent<HTMLDivElement>) => void;
    onRerecord?: () => void;
    recording?: boolean;
    recordingFailed?: boolean;
    disabled?: boolean;
    canTrim?: boolean;
    playbackUnavailable?: boolean;
    trimFailed?: boolean;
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
    canTrim,
    playbackUnavailable,
    trimFailed,
}: Props) {
    const classes = useStyles();
    const { t } = useTranslation();
    const [playing, setPlaying] = useState<boolean>(false);
    const audioActionsDisabled = disabled || recording || playbackUnavailable || audioClip.error !== undefined;
    const reserveRerecordSpace = canTrim && onRerecord !== undefined;
    const hideRerecord = reserveRerecordSpace && !timestampIntervalSelectionNotApplied;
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
                        aria-label={t('action.downloadAudio')}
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
                <Tooltip title={hideRerecord ? '' : rerecordLabel}>
                    <span
                        aria-hidden={hideRerecord || undefined}
                        style={{ visibility: hideRerecord ? 'hidden' : undefined }}
                    >
                        <Badge
                            invisible={reserveRerecordSpace || !timestampIntervalSelectionNotApplied}
                            badgeContent={reserveRerecordSpace ? null : '!'}
                            color="error"
                        >
                            <IconButton
                                aria-label={rerecordLabel}
                                aria-busy={recording}
                                color={reserveRerecordSpace ? 'warning' : 'default'}
                                disabled={
                                    hideRerecord || disabled || recording || (audioClip.error !== undefined && !canTrim)
                                }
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

    const { audioHelperText, audioClipPlayable } = useAudioHelperText(audioClip, onRerecord, canTrim);
    const helperText = trimFailed
        ? t('ankiDialog.audioTrimFailed')
        : recordingFailed
          ? t('ankiDialog.audioCaptureFailed')
          : (audioHelperText ??
            (reserveRerecordSpace ? (hideRerecord ? ' ' : t('ankiDialog.rerecordFullRange')) : undefined));

    return (
        <div className={classes.root} onClick={audioActionsDisabled ? undefined : onPlayAudio}>
            <TextField
                variant="filled"
                color="primary"
                fullWidth
                value={audioClip.name}
                label={t('ankiDialog.audio')}
                helperText={helperText}
                disabled={disabled || !audioClipPlayable}
                slotProps={{
                    formHelperText: { role: 'status' },
                    input: {
                        endAdornment: audioActionElement && (
                            <InputAdornment position="end">{audioActionElement}</InputAdornment>
                        ),
                    },
                }}
            />
        </div>
    );
}
