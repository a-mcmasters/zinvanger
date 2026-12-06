import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Autocomplete from '@mui/material/Autocomplete';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteIcon from '@mui/icons-material/Delete';
import UploadIcon from '@mui/icons-material/Upload';
import SettingsSection from '@project/common/components/SettingsSection';
import SettingsTextField from '@project/common/components/SettingsTextField';
import type { AsbplayerSettings, DictionaryTrack, TermDictionarySetting } from '@project/common/settings';
import { MissingLanguageError } from '@project/common/term-dictionary';
import type { DictionaryEntry } from '@project/common/term-dictionary';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { placeDictionaries, withImported, withMoved } from '@project/common/term-dictionary/selection';

interface ImportJob {
    readonly id: number;
    readonly file: File;
    readonly done: number;
    readonly total: number;
    readonly error?: string;
    /** The archive names no language: the learner supplies one and imports again. */
    readonly missingLanguage?: string;
}

interface Props {
    /** Undefined where Built-in is unavailable. */
    readonly client?: TermDictionaryClient;
    readonly settings: Pick<
        AsbplayerSettings,
        'dictionaryTracks' | 'termDictionaries' | 'showDictionaryDetails' | 'includeDutchArticleInAnkiWord'
    >;
    readonly onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
}

let nextJobId = 0;

/**
 * Word lookup for the main subtitle track (the clickable one): its provider and language, and the imported Yomitan
 * dictionaries to import, order, switch on or off, replace and remove.
 */
export default function TermDictionariesSettings({ client, settings: allSettings, onSettingsChanged }: Props) {
    const { dictionaryTracks, termDictionaries: settings } = allSettings;
    const { t } = useTranslation();
    const [entries, setEntries] = useState<readonly DictionaryEntry[]>();
    const [listError, setListError] = useState<string>();
    const [jobs, setJobs] = useState<readonly ImportJob[]>([]);
    const store = client?.store;
    const importQueue = useRef(Promise.resolve());
    // Imports finish after later renders: read and write the newest list, not the one an import started with.
    const latest = useRef({ settings, entries });
    latest.current = { settings, entries };
    const change = (next: TermDictionarySetting[]) => {
        latest.current = { ...latest.current, settings: next };
        onSettingsChanged({ termDictionaries: next });
    };
    const track = dictionaryTracks[0];
    const builtIn = track.dictionaryProvider === 'builtIn';
    const changeTrack = (changes: Partial<DictionaryTrack>) =>
        onSettingsChanged({
            dictionaryTracks: dictionaryTracks.map((dt, index) => (index === 0 ? { ...dt, ...changes } : dt)),
        });

    const refresh = useCallback(async () => {
        if (!client) return;
        try {
            const listed = await client.list();
            setEntries(listed);
            latest.current = { ...latest.current, entries: listed };
            setListError(undefined);
        } catch (error) {
            setListError(error instanceof Error ? error.message : String(error));
        }
    }, [client]);

    useEffect(() => void refresh(), [refresh]);

    const placed = entries && placeDictionaries(settings, entries);
    const update = (job: ImportJob, changes: Partial<ImportJob>) =>
        setJobs((all) => all.map((j) => (j.id === job.id ? { ...j, ...changes } : j)));

    const importFile = async (job: ImportJob, language?: string) => {
        if (!store) return;
        update(job, { error: undefined, missingLanguage: undefined, done: 0 });
        try {
            const bytes = new Uint8Array(await job.file.arrayBuffer());
            const imported = await store.import(bytes, {
                language,
                onProgress: (done, total) => update(job, { done, total }),
            });
            setJobs((all) => all.filter((j) => j.id !== job.id));
            const { settings: current, entries: known = [] } = latest.current;
            change(placeDictionaries(withImported(current, imported.title), [...known, imported]));
        } catch (error) {
            if (error instanceof MissingLanguageError) update(job, { missingLanguage: error.title });
            else update(job, { error: error instanceof Error ? error.message : String(error) });
        }
        await refresh();
    };

    const enqueueImport = (job: ImportJob, language?: string) => {
        update(job, { missingLanguage: undefined });
        importQueue.current = importQueue.current.then(() => importFile(job, language));
    };

    const importFiles = (files: FileList | null) => {
        const added = [...(files ?? [])].map((file) => ({ id: nextJobId++, file, done: 0, total: 0 }));
        setJobs((all) => [...all, ...added]);
        // Queue across picker selections and retries, before reading ZIPs into memory.
        added.forEach((job) => enqueueImport(job));
    };

    const remove = async (title: string) => {
        if (!store || !placed) return;
        change(placed.filter((s) => s.title !== title));
        try {
            await store.remove(title);
        } catch (error) {
            setListError(error instanceof Error ? error.message : String(error));
        }
        await refresh();
    };

    const lookupFields = (
        <>
            <SettingsSection>{t('settings.wordLookup')}</SettingsSection>
            <SettingsTextField
                select
                fullWidth
                label={t('settings.dictionaryProvider')}
                value={track.dictionaryProvider}
                color="primary"
                onChange={(e) =>
                    changeTrack({ dictionaryProvider: e.target.value as DictionaryTrack['dictionaryProvider'] })
                }
            >
                <MenuItem value="yomitan">{t('settings.dictionaryProviderYomitan')}</MenuItem>
                {/* Hidden where unavailable, unless a profile already chose it */}
                {(client || builtIn) && <MenuItem value="builtIn">{t('settings.dictionaryProviderBuiltIn')}</MenuItem>}
            </SettingsTextField>
            {builtIn && (
                <Autocomplete
                    freeSolo
                    options={[...new Set(entries?.map((e) => e.sourceLanguage))]}
                    inputValue={track.dictionaryLanguage}
                    onInputChange={(_, value) => changeTrack({ dictionaryLanguage: value.trim() })}
                    renderInput={(params) => (
                        <SettingsTextField
                            {...params}
                            label={t('settings.dictionaryLanguage')}
                            helperText={t('settings.dictionaryLanguageHelperText')}
                            color="primary"
                        />
                    )}
                />
            )}
        </>
    );

    if (!client) {
        return (
            <>
                {lookupFields}
                <Alert severity="info">
                    {t(
                        'locks' in navigator
                            ? 'settings.termDictionariesUpdateExtension'
                            : 'settings.termDictionariesUnsupportedBrowser'
                    )}
                </Alert>
            </>
        );
    }

    const fileInput = (onFiles: (files: FileList | null) => void, multiple: boolean) => (
        <input
            hidden
            type="file"
            accept=".zip,application/zip"
            multiple={multiple}
            onChange={(e) => {
                onFiles(e.target.files);
                e.target.value = ''; // the same file can be chosen again
            }}
        />
    );

    return (
        <>
            {lookupFields}
            {builtIn && client.supportsDictionaryDetails !== false && (
                <FormControlLabel
                    label={t('settings.showDictionaryDetails')}
                    control={
                        <Switch
                            checked={allSettings.showDictionaryDetails}
                            onChange={(_, checked) => onSettingsChanged({ showDictionaryDetails: checked })}
                        />
                    }
                />
            )}
            {builtIn && track.dictionaryLanguage === 'nl' && client.supportsDutchNounArticles !== false && (
                <FormControlLabel
                    label={t('settings.includeDutchArticleInAnkiWord')}
                    control={
                        <Switch
                            checked={allSettings.includeDutchArticleInAnkiWord}
                            onChange={(_, checked) => onSettingsChanged({ includeDutchArticleInAnkiWord: checked })}
                        />
                    }
                />
            )}
            <Typography variant="subtitle1" sx={{ fontWeight: 'bold', pt: 1 }}>
                {t('settings.termDictionaries')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
                {t(
                    client.location === 'app'
                        ? 'settings.termDictionariesStoredInApp'
                        : store
                          ? 'settings.termDictionariesStoredInExtension'
                          : 'settings.termDictionariesImportInExtension'
                )}
            </Typography>
            {listError && <Alert severity="error">{listError}</Alert>}
            {store && (
                <Box>
                    <Button variant="outlined" component="label" startIcon={<UploadIcon />}>
                        {t('settings.termDictionaryImport')}
                        {fileInput(importFiles, true)}
                    </Button>
                </Box>
            )}
            {jobs.map((job) => (
                <Stack key={job.id} spacing={0.5}>
                    {job.missingLanguage !== undefined ? (
                        <LanguagePrompt
                            title={job.missingLanguage}
                            onSubmit={(language) => enqueueImport(job, language)}
                        />
                    ) : job.error ? (
                        <Alert severity="error" onClose={() => setJobs((all) => all.filter((j) => j.id !== job.id))}>
                            {t('settings.termDictionaryImportFailed', { name: job.file.name, message: job.error })}
                        </Alert>
                    ) : (
                        <>
                            <Typography variant="body2">
                                {t('settings.termDictionaryImporting', {
                                    name: job.file.name,
                                    done: job.done,
                                    total: job.total || '…',
                                })}
                            </Typography>
                            <LinearProgress
                                variant={job.total ? 'determinate' : 'indeterminate'}
                                value={job.total ? (100 * job.done) / job.total : undefined}
                            />
                        </>
                    )}
                </Stack>
            ))}
            {placed && placed.length === 0 && jobs.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                    {t('settings.termDictionaryNone')}
                </Typography>
            )}
            {placed?.map((setting, index) => {
                const entry = entries!.find((e) => e.title === setting.title)!;
                const languages = [entry.sourceLanguage, entry.targetLanguage].filter(Boolean).join(' → ');
                return (
                    <Stack key={setting.title} direction="row" alignItems="center" spacing={0.5}>
                        <Switch
                            checked={setting.enabled}
                            disabled={entry.status !== 'ready'}
                            slotProps={{
                                input: { 'aria-label': t('settings.termDictionaryEnable', { title: entry.title }) },
                            }}
                            onChange={(e) =>
                                change(
                                    placed.map((s) =>
                                        s.title === setting.title ? { ...s, enabled: e.target.checked } : s
                                    )
                                )
                            }
                        />
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                            <Typography variant="body2" noWrap>
                                {entry.title}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                                {[
                                    entry.revision,
                                    languages,
                                    entry.status !== 'ready' && t(`settings.termDictionaryStatus.${entry.status}`),
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </Typography>
                        </Box>
                        <IconButton
                            size="small"
                            disabled={index === 0}
                            aria-label={t('settings.termDictionaryMoveUp', { title: entry.title })}
                            onClick={() => change(withMoved(placed, setting.title, -1))}
                        >
                            <ArrowUpwardIcon fontSize="small" />
                        </IconButton>
                        <IconButton
                            size="small"
                            disabled={index === placed.length - 1}
                            aria-label={t('settings.termDictionaryMoveDown', { title: entry.title })}
                            onClick={() => change(withMoved(placed, setting.title, 1))}
                        >
                            <ArrowDownwardIcon fontSize="small" />
                        </IconButton>
                        {store && (
                            <>
                                <Button size="small" component="label">
                                    {t('settings.termDictionaryReplace')}
                                    {fileInput(importFiles, false)}
                                </Button>
                                <IconButton
                                    size="small"
                                    aria-label={t('settings.termDictionaryRemove', { title: entry.title })}
                                    onClick={() => void remove(setting.title)}
                                >
                                    <DeleteIcon fontSize="small" />
                                </IconButton>
                            </>
                        )}
                    </Stack>
                );
            })}
        </>
    );
}

function LanguagePrompt({ title, onSubmit }: { title: string; onSubmit: (language: string) => void }) {
    const { t } = useTranslation();
    const [language, setLanguage] = useState('');
    return (
        <Alert severity="warning">
            <Stack spacing={1}>
                <div>{t('settings.termDictionaryLanguagePrompt', { title })}</div>
                <Stack direction="row" spacing={1}>
                    <TextField
                        size="small"
                        label={t('settings.termDictionaryLanguage')}
                        value={language}
                        onChange={(e) => setLanguage(e.target.value.trim())}
                    />
                    <Button variant="contained" disabled={!language} onClick={() => onSubmit(language)}>
                        {t('settings.termDictionaryImportWithLanguage')}
                    </Button>
                </Stack>
            </Stack>
        </Alert>
    );
}
