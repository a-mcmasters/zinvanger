import type { Command, Message, TranslateAppSentenceMessage } from '@project/common';
import { maxHostedTranslationLength } from '@project/common';
import { isHostedTranslationSender, hostedTranslationOptedIn } from '@/services/hosted-translation';
import { translateSentence } from '@/services/translate-sentence';

export default class TranslateAppSentenceHandler {
    readonly sender = 'asbplayerv2';
    readonly command = 'translate-app-sentence';

    handle(
        command: Command<Message>,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: string) => void
    ) {
        if (!isHostedTranslationSender(sender)) return false;

        const { sentence } = command.message as TranslateAppSentenceMessage;
        if (typeof sentence !== 'string' || !sentence.trim() || sentence.length > maxHostedTranslationLength) {
            return false;
        }

        hostedTranslationOptedIn()
            .then((allowed) => (allowed ? translateSentence(sentence) : undefined))
            .then(sendResponse, () => sendResponse(undefined));
        return true;
    }
}
