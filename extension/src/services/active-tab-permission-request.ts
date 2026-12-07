import { asbError } from '@project/common/util/log';
import type TabRegistry from '@project/extension/src/services/tab-registry';
import { isFirefoxBuild } from '@project/extension/src/services/build-flags';

const keyPrefix = 'activeTabPermissionRequest:';
const keyFor = (tabId: number) => `${keyPrefix}${tabId}`;

const grantPrefix = 'activeTabCaptureGrant:';
const grantKeyFor = (tabId: number) => grantPrefix + tabId;
const originOf = (url: string | undefined) => (url ? new URL(url).origin : undefined);

export const rememberTabCaptureGrant = (tab: Browser.tabs.Tab | undefined) => {
    if (isFirefoxBuild || tab?.id === undefined) return;
    const tabId = tab.id;
    const origin = originOf(tab.url);
    if (origin === undefined || origin === 'null') return;

    return updateTabRequest(tabId, () => browser.storage.session.set({ [grantKeyFor(tabId)]: origin }));
};

export async function tabNeedsCapturePermission(tab: Browser.tabs.Tab): Promise<boolean> {
    if (isFirefoxBuild || tab.id === undefined) return false;
    const key = grantKeyFor(tab.id);
    const stored = await browser.storage.session.get(key);
    return originOf(tab.url) !== stored[key];
}

interface SavedRequest {
    requestId: string;
    url: string;
    src: string;
}

const savedRequest = async (tabId: number): Promise<SavedRequest | undefined> => {
    const key = keyFor(tabId);
    const result = await browser.storage.session.get(key);
    const request = result[key];
    if (
        typeof request === 'object' &&
        request !== null &&
        'requestId' in request &&
        typeof request.requestId === 'string' &&
        'url' in request &&
        typeof request.url === 'string' &&
        'src' in request &&
        typeof request.src === 'string'
    ) {
        return { requestId: request.requestId, url: request.url, src: request.src };
    }
};

export const acknowledgeCaptureGrantFromPopup = async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return undefined;

    await rememberTabCaptureGrant(tab);
    const request = await savedRequest(tab.id);
    if (request === undefined || request.url !== tab.url) return undefined;

    return { tabId: tab.id, src: request.src, requestId: request.requestId };
};

export const setRequestingActiveTabPermission = (tabId: number, src: string, requestId: string, requesting: boolean) =>
    updateTabRequest(tabId, async () => {
        if (requesting) {
            const tab = await browser.tabs.get(tabId).catch(() => undefined);
            if (tab?.url !== undefined) {
                await browser.storage.session.remove(grantKeyFor(tabId));
                await browser.storage.session.set({ [keyFor(tabId)]: { requestId, src, url: tab.url } });
            }
        } else if ((await savedRequest(tabId))?.requestId === requestId) {
            await browser.storage.session.remove(keyFor(tabId));
        }
    });

const reportError = (error: unknown) => asbError('permissions', error);
const tabUpdates = new Map<number, Promise<void>>();

// Keep a dismissal or navigation from racing a newer request for the same tab.
const updateTabRequest = (tabId: number, write: () => Promise<void>) => {
    const update = (tabUpdates.get(tabId) ?? Promise.resolve()).then(write).catch(reportError);
    tabUpdates.set(tabId, update);
    return update.finally(() => {
        if (tabUpdates.get(tabId) === update) tabUpdates.delete(tabId);
    });
};

export const observeActiveTabPermissionRequests = (tabRegistry: TabRegistry, onChanged: (tabIds: number[]) => void) => {
    let revision = 0;
    const refresh = () => {
        const currentRevision = ++revision;
        void Promise.all([browser.storage.session.get(null), tabRegistry.recordingTabs()])
            .then(([items, recordingTabs]) => {
                if (currentRevision !== revision) return;
                const tabIds = Object.keys(items)
                    .filter((key) => key.startsWith(keyPrefix))
                    .map((key) => Number(key.slice(keyPrefix.length)));
                for (const { id, url } of recordingTabs) {
                    if (originOf(url) !== items[grantKeyFor(id)]) tabIds.push(id);
                }
                onChanged([...new Set(tabIds)]);
            })
            .catch(reportError);
    };
    browser.storage.session.onChanged.addListener((changes) => {
        if (Object.keys(changes).some((key) => key.startsWith(keyPrefix) || key.startsWith(grantPrefix))) refresh();
    });
    browser.tabs.onUpdated.addListener((tabId, change) => {
        if (change.url !== undefined || change.status === 'loading') {
            void updateTabRequest(tabId, async () => {
                const grantKey = grantKeyFor(tabId);
                const keys = [keyFor(tabId)];
                if (change.url !== undefined) {
                    const stored = await browser.storage.session.get(grantKey);
                    if (stored[grantKey] !== originOf(change.url)) keys.push(grantKey);
                }
                await browser.storage.session.remove(keys);
            });
        }
    });
    const clear = (tabId: number) =>
        void updateTabRequest(tabId, () => browser.storage.session.remove([keyFor(tabId), grantKeyFor(tabId)]));
    browser.tabs.onRemoved.addListener(clear);
    browser.tabs.onReplaced.addListener((_addedTabId, removedTabId) => clear(removedTabId));
    tabRegistry.onRecordingTabsChanged(refresh);
    refresh();
};
