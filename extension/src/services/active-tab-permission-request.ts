import { asbError } from '@project/common/util/log';

const keyPrefix = 'activeTabPermissionRequest:';
const keyFor = (tabId: number) => `${keyPrefix}${tabId}`;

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

export const getTabRequestingActiveTabPermission = async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return undefined;

    const request = await savedRequest(tab.id);
    if (request === undefined || request.url !== tab.url) return undefined;

    return { tabId: tab.id, src: request.src, requestId: request.requestId };
};

export const setRequestingActiveTabPermission = (tabId: number, src: string, requestId: string, requesting: boolean) =>
    updateTabRequest(tabId, async () => {
        if (requesting) {
            const tab = await browser.tabs.get(tabId).catch(() => undefined);
            if (tab?.url !== undefined) {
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

export const observeActiveTabPermissionRequests = (onChanged: (tabIds: number[]) => void) => {
    let revision = 0;
    const refresh = () => {
        const currentRevision = ++revision;
        void browser.storage.session
            .get(null)
            .then((items) => {
                if (currentRevision !== revision) return;
                const tabIds = Object.keys(items)
                    .filter((key) => key.startsWith(keyPrefix))
                    .map((key) => Number(key.slice(keyPrefix.length)));
                onChanged(tabIds);
            })
            .catch(reportError);
    };
    const clear = (tabId: number) => {
        void updateTabRequest(tabId, () => browser.storage.session.remove(keyFor(tabId)));
    };

    browser.storage.session.onChanged.addListener((changes) => {
        if (Object.keys(changes).some((key) => key.startsWith(keyPrefix))) refresh();
    });
    browser.tabs.onUpdated.addListener((tabId, change) => {
        if (change.url !== undefined || change.status === 'loading') clear(tabId);
    });
    browser.tabs.onRemoved.addListener(clear);
    refresh();
};
