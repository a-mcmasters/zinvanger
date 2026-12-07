import type { Command, Message, VideoHeartbeatMessage, VideoToExtensionCommand } from '@project/common';
import type TabRegistry from '@project/extension/src/services/tab-registry';
import { tabNeedsCapturePermission } from '@project/extension/src/services/active-tab-permission-request';

export default class VideoHeartbeatHandler {
    private readonly tabRegistry: TabRegistry;

    constructor(tabRegistry: TabRegistry) {
        this.tabRegistry = tabRegistry;
    }

    get sender() {
        return 'asbplayer-video';
    }

    get command() {
        return 'heartbeat';
    }

    handle(
        command: Command<Message>,
        sender: Browser.runtime.MessageSender,
        respond: (needsPermission: boolean) => void
    ): boolean {
        const videoToExtensionCommand = command as VideoToExtensionCommand<VideoHeartbeatMessage>;

        if (sender.tab) {
            void this.tabRegistry.onVideoElementHeartbeat(
                sender.tab,
                videoToExtensionCommand.src,
                videoToExtensionCommand.message
            );
            if (videoToExtensionCommand.message.recordAudio) {
                void tabNeedsCapturePermission(sender.tab).then(respond, () => respond(false));
                return true;
            }
        }

        return false;
    }
}
