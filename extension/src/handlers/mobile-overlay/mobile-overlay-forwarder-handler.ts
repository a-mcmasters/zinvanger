import type { Command, Message } from '@project/common';
import { tabNeedsCapturePermission } from '@/services/active-tab-permission-request';

export default class MobileOverlayForwarderHandler {
    get sender() {
        return 'asbplayer-mobile-overlay-to-video';
    }

    get command() {
        return null;
    }

    handle(command: Command<Message>, sender: Browser.runtime.MessageSender) {
        if (sender.tab?.id === undefined) {
            return;
        }

        const tabId = sender.tab.id;
        browser.tabs
            .get(tabId)
            .then(async (tab) => {
                if (tab.url?.startsWith(browser.runtime.getURL(''))) {
                    // runtime.sendMessage already goes directly to extension page content scripts
                    return;
                }

                const message = command.message;
                if (message.command === 'mine-from-video-overlay') {
                    const needsPermission = await tabNeedsCapturePermission(tab).catch(() => undefined);
                    return browser.tabs.sendMessage(tabId, {
                        ...command,
                        message: { ...message, tabNeedsCapturePermission: needsPermission },
                    });
                }
                return browser.tabs.sendMessage(tabId, command);
            })
            .catch(() => {
                // Tab may have been closed
            });
        return false;
    }
}
