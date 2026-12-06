import project from '@project/common/project';
import { isFirefoxBuild, isPersonalHostedTranslationBuild } from '@/services/build-flags';
import { webSentenceTranslationKey } from '@/services/translation-api-key';

const appUrl = new URL(project.urls.app);

const isAppPage = (url: string | undefined) => {
    if (!url) return false;
    const page = new URL(url);
    return page.origin === appUrl.origin && page.pathname === appUrl.pathname;
};

/** The hosted app's relay accepts window messages. Trust only browser-supplied sender metadata. */
export const isHostedTranslationSender = (sender: Browser.runtime.MessageSender) =>
    isPersonalHostedTranslationBuild &&
    !isFirefoxBuild &&
    sender.id === browser.runtime.id &&
    sender.origin === appUrl.origin &&
    isAppPage(sender.url) &&
    isAppPage(sender.tab?.url);

export const hostedTranslationOptedIn = async () =>
    (await browser.storage.local.get({ [webSentenceTranslationKey]: false }))[webSentenceTranslationKey] === true;
