export const captureVisibleWindow = (windowId: number): Promise<string> => {
    return browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 100 });
};

export const captureVisibleTab = async (tabId: number): Promise<string> => {
    const tab = await browser.tabs.get(tabId);
    return captureVisibleWindow(tab.windowId);
};
