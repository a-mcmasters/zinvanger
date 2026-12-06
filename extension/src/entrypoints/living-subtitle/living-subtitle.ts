import FrameBridgeServer from '@/services/frame-bridge-server';
import { fetchLocalization } from '@/services/localization-fetcher';
import { renderLivingSubtitleUi } from '@/ui/living-subtitle';
import { isFirefoxBuild } from '@/services/build-flags';
import { notifyPhraseTranslationSettingsChanges } from '@/services/translation-api-key';

void (async () => {
    const params = new URLSearchParams(location.search);
    const loc = await fetchLocalization(params.get('lang') ?? document.documentElement.lang);
    document.documentElement.lang = loc.lang;
    const bridge = renderLivingSubtitleUi(document.getElementById('root')!, loc.lang, loc.strings);
    const listener = new FrameBridgeServer(bridge);
    listener.bind({ useRuntimeMessages: true });
    const stopWatching = isFirefoxBuild ? undefined : notifyPhraseTranslationSettingsChanges();
    window.addEventListener('unload', () => {
        stopWatching?.();
        listener.unbind();
    });
})();
