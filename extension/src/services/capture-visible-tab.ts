export const captureVisibleWindow = (windowId: number): Promise<string> => {
    return browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 100 });
};

export const captureVisibleTab = async (
    tabId: number,
    captureWindow: (windowId: number) => Promise<string> = captureVisibleWindow
): Promise<string> => {
    const tab = await browser.tabs.get(tabId);
    if (!tab.active || tab.windowId === undefined) throw new Error('The screenshot tab is no longer active');

    const windowId = tab.windowId;
    let activatedAnotherTab = false;
    const onActivated = (activeInfo: { tabId: number; windowId: number }) => {
        if (activeInfo.windowId === windowId && activeInfo.tabId !== tabId) activatedAnotherTab = true;
    };
    browser.tabs.onActivated.addListener(onActivated);
    try {
        const dataUrl = await captureWindow(windowId);
        const currentTab = await browser.tabs.get(tabId);
        if (activatedAnotherTab || !currentTab.active || currentTab.windowId !== windowId) {
            throw new Error('The screenshot tab is no longer active');
        }
        return dataUrl;
    } finally {
        browser.tabs.onActivated.removeListener(onActivated);
    }
};
