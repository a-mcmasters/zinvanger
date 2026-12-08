import type {
    Command,
    ExtensionToOffscreenDocumentCommand,
    FrameStripFrameMessage,
    Message,
    ReleaseFrameStripMessage,
} from '@project/common';

type FrameStripMessage = FrameStripFrameMessage | ReleaseFrameStripMessage;

export default class FrameStripHandler {
    readonly sender = 'asbplayer-video';

    constructor(readonly command: FrameStripMessage['command']) {}

    handle(
        command: Command<Message>,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: unknown) => void
    ) {
        const tabId = sender.tab?.id;
        const { message } = command;
        if (tabId === undefined || !('captureId' in message) || typeof message.captureId !== 'string') return false;

        const captureId = message.captureId;
        let frameStripMessage: FrameStripMessage;
        switch (message.command) {
            case 'get-frame-strip-frame':
                if (!('index' in message) || typeof message.index !== 'number' || !Number.isInteger(message.index)) {
                    return false;
                }
                frameStripMessage = { command: message.command, captureId, index: message.index, tabId };
                break;
            case 'claim-frame-strip':
            case 'release-frame-strip':
            case 'discard-frame-strip-arm':
                frameStripMessage = { command: message.command, captureId, tabId };
                break;
            default:
                return false;
        }

        const request: ExtensionToOffscreenDocumentCommand<FrameStripMessage> = {
            sender: 'asbplayer-extension-to-offscreen-document',
            message: frameStripMessage,
        };
        void browser.runtime.sendMessage(request).then(sendResponse, () => sendResponse(undefined));
        return true;
    }
}
