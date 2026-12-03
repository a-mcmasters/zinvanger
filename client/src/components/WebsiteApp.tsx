import type { Fetcher } from '@project/common';
import { useChromeExtension } from '@project/common/app';
import RootApp from '@project/common/app/components/RootApp';
import { useEffect, useMemo } from 'react';
import { AppExtensionDictionaryStorage } from '@project/common/app/services/app-extension-dictionary-storage';
import { AppExtensionSettingsStorage } from '@project/common/app/services/app-extension-settings-storage';
import { AppExtensionGlobalStateProvider } from '@project/common/app/services/app-extension-global-state-provider';
import { SettingsProvider } from '@project/common/settings';
import { configureLogProvider, LogProvider, asbError } from '@project/common/util/log';
import { LocalDictionaryStorage } from '@project/client/src/local-dictionary-storage';
import { LocalSettingsStorage } from '@project/client/src/local-settings-storage';
import { LocalLogStorage } from '@project/client/src/local-log-storage';
import { AppExtensionLogStorage } from '@project/common/app/services/app-extension-log-storage';
import { webAudioTranscodeHost } from '@project/client/src/services/ffmpeg';
import { TermDictionary } from '@project/common/term-dictionary';
import { localTermDictionaryClient } from '@project/common/term-dictionary/client';

interface Props {
    origin: string;
    logoUrl: string;
    fetcher: Fetcher;
}

const WebsiteApp = (props: Props) => {
    const extension = useChromeExtension({ component: 'application' });
    const settingsStorage = useMemo(() => {
        if (extension.supportsAppIntegration) return new AppExtensionSettingsStorage(extension);
        return new LocalSettingsStorage();
    }, [extension]);
    useEffect(() => {
        if (extension.version) window.plausible?.('extension_version', { props: { version: extension.version } });
    }, [extension.version]);
    const settingsProvider = useMemo(() => new SettingsProvider(settingsStorage), [settingsStorage]);
    const logStorage = useMemo(() => {
        if (extension.supportsLogs) return new AppExtensionLogStorage(extension);
        return new LocalLogStorage();
    }, [extension]);
    const logProvider = useMemo(() => new LogProvider(logStorage), [logStorage]);
    useEffect(() => {
        void configureLogProvider(logProvider);
    }, [logProvider]);
    const globalStateProvider = useMemo(() => new AppExtensionGlobalStateProvider(extension), [extension]);
    const termDictionaries = useMemo(() => {
        if (extension.supportsBuiltInDictionaries) return extension.termDictionaries;
        // An older extension owns the settings: a second, app-local store would split them, so offer no Built-in.
        // The store needs Web Locks, which desktop Firefox before 96 lacks.
        if (extension.supportsAppIntegration || !('locks' in navigator)) return undefined;
        const store = new TermDictionary();
        store.recover().catch((error) => asbError('app/term-dictionary', 'Failed to recover dictionaries:', error));
        return localTermDictionaryClient(store, settingsProvider, 'app');
    }, [extension, settingsProvider]);
    const dictionaryStorage = useMemo(() => {
        if (extension.supportsDictionary) return new AppExtensionDictionaryStorage(extension);
        return new LocalDictionaryStorage(settingsProvider, termDictionaries);
    }, [extension, settingsProvider, termDictionaries]);
    return (
        <RootApp
            {...props}
            extension={extension}
            dictionaryStorage={dictionaryStorage}
            termDictionaries={termDictionaries}
            settingsStorage={settingsStorage}
            settingsProvider={settingsProvider}
            globalStateProvider={globalStateProvider}
            logProvider={logProvider}
            audioTranscodeHost={webAudioTranscodeHost}
        />
    );
};

export default WebsiteApp;
