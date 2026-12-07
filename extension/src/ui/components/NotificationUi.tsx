import project from '@project/common/project';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import GraphicEqRounded from '@mui/icons-material/GraphicEqRounded';
import Box from '@mui/material/Box';
import type Bridge from '@project/extension/src/ui/bridge';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Button from '@mui/material/Button';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import CssBaseline from '@mui/material/CssBaseline';
import type { PaletteMode } from '@mui/material/styles';
import { alpha } from '@mui/material/styles';
import type { Message, UpdateStateMessage } from '@project/common';
import useSnackbar from '@project/common/hooks/use-snackbar';
import { createTheme } from '@project/common/theme';
import Snackbar from '@mui/material/Snackbar';
import Alert from '@mui/material/Alert';
import LogoIcon from '@project/common/components/LogoIcon';
import Link from '@mui/material/Link';

interface Props {
    bridge: Bridge;
}

interface SnackbarState {
    readonly messageLocKey: string;
    readonly actionLocKey?: string;
    readonly replacements?: Record<string, string>;
}

interface NotificationState {
    readonly themeType?: PaletteMode;
    readonly titleLocKey?: string;
    readonly messageLocKey?: string;
    readonly snackbar?: SnackbarState;
    readonly newVersion?: string;
}

const NotificationUi = ({ bridge }: Props) => {
    const { t } = useTranslation();
    const handleClose = useCallback(() => {
        setShowAlert(false);
        setNewVersion(undefined);
        setSnackbar(undefined);
        bridge.sendMessageFromServer({
            command: 'close',
        });
    }, [bridge]);
    const [titleLocKey, setTitleLocKey] = useState<string>();
    const [message, setMessage] = useState<string>();
    const [snackbar, setSnackbar] = useState<SnackbarState>();
    const [newVersion, setNewVersion] = useState<string>();
    const [showAlert, setShowAlert] = useState<boolean>(false);
    const resumeSnackbar = useSnackbar({
        open: snackbar !== undefined,
        refreshKey: snackbar,
        onClose: handleClose,
        onTimeout: () => {
            setSnackbar(undefined);
            bridge.sendMessageFromServer({ command: 'timeout' });
        },
    });

    useEffect(() => {
        bridge.addClientMessageListener((message: Message) => {
            if (message.command !== 'updateState') {
                return;
            }

            const state = (message as UpdateStateMessage).state as NotificationState;

            if (state.themeType !== undefined) {
                setThemeType(state.themeType);
            }

            if (state.titleLocKey !== undefined) {
                setSnackbar(undefined);
                setTitleLocKey(state.titleLocKey);
            }

            if (state.messageLocKey !== undefined) {
                setMessage(state.messageLocKey === '' ? '' : (t(state.messageLocKey) ?? ''));
            }

            if (state.snackbar !== undefined) {
                setSnackbar(state.snackbar);
            }

            if (state.newVersion !== undefined) {
                setNewVersion(state.newVersion);
                setShowAlert(true);
            }
        });
    }, [bridge, t]);

    const handleSnackbarAction = useCallback(() => {
        setSnackbar(undefined);
        bridge.sendMessageFromServer({ command: 'action' });
    }, [bridge]);

    useEffect(() => bridge.serverIsReady(), [bridge]);

    const [themeType, setThemeType] = useState<PaletteMode>('dark');
    const theme = useMemo(() => createTheme(themeType), [themeType]);
    const descriptionId = useId();
    const capturePermission = titleLocKey === 'activeTabPermissionRequest.title';

    return (
        <ThemeProvider theme={theme}>
            <CssBaseline />
            {message && titleLocKey && (
                <Dialog
                    open
                    disableEnforceFocus
                    fullWidth
                    maxWidth="sm"
                    onClose={handleClose}
                    aria-describedby={descriptionId}
                    slotProps={
                        capturePermission ? { paper: { sx: { maxWidth: 420, m: { xs: 2, sm: 4 } } } } : undefined
                    }
                >
                    <DialogTitle
                        sx={
                            capturePermission
                                ? {
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 1.25,
                                      px: 2,
                                      pt: 2,
                                      pb: 1,
                                      lineHeight: 1.3,
                                  }
                                : undefined
                        }
                    >
                        {capturePermission && (
                            <Box
                                component="span"
                                sx={(theme) => ({
                                    display: 'grid',
                                    placeItems: 'center',
                                    flex: '0 0 32px',
                                    height: 32,
                                    borderRadius: '50%',
                                    bgcolor: alpha(theme.palette.primary.main, 0.14),
                                    color: 'primary.main',
                                })}
                            >
                                <GraphicEqRounded fontSize="small" />
                            </Box>
                        )}
                        {t(titleLocKey)}
                    </DialogTitle>
                    <DialogContent
                        id={descriptionId}
                        sx={capturePermission ? { px: 2, pb: 1, color: 'text.secondary' } : undefined}
                    >
                        {message}
                    </DialogContent>
                    <DialogActions sx={capturePermission ? { px: 2, pt: 0, pb: 1.5 } : undefined}>
                        <Button
                            variant={capturePermission ? 'outlined' : 'text'}
                            size={capturePermission ? 'small' : 'medium'}
                            onClick={handleClose}
                        >
                            {t(capturePermission ? 'action.close' : 'action.ok')}
                        </Button>
                    </DialogActions>
                </Dialog>
            )}
            {snackbar && (
                <Snackbar
                    open={resumeSnackbar.open}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                    onClose={resumeSnackbar.close}
                    onMouseEnter={resumeSnackbar.onMouseEnter}
                    onMouseLeave={resumeSnackbar.onMouseLeave}
                >
                    <Alert
                        severity="info"
                        onClose={resumeSnackbar.close}
                        icon={<LogoIcon fontSize="small" />}
                        action={
                            snackbar.actionLocKey && (
                                <Button color="inherit" size="small" onClick={handleSnackbarAction}>
                                    {t(snackbar.actionLocKey)}
                                </Button>
                            )
                        }
                    >
                        {t(snackbar.messageLocKey, snackbar.replacements ?? {})}
                    </Alert>
                </Snackbar>
            )}
            {newVersion && (
                <Snackbar
                    open={showAlert}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                    onClose={handleClose}
                >
                    <Alert icon={<LogoIcon />} severity="info" onClose={handleClose}>
                        <Trans
                            i18nKey="update.alert"
                            values={{ version: newVersion }}
                            components={[
                                <Link
                                    key={0}
                                    color="primary"
                                    target="_blank"
                                    rel="noreferrer"
                                    href={`${project.urls.repo}/releases/tag/${encodeURIComponent(project.releases.extension.releaseTag.replaceAll('{{version}}', newVersion))}`}
                                >
                                    release notes
                                </Link>,
                            ]}
                        />
                    </Alert>
                </Snackbar>
            )}
        </ThemeProvider>
    );
};

export default NotificationUi;
