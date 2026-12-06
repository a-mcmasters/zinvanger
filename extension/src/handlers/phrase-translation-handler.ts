import type { Command, Message, PhraseTranslationMessage } from '@project/common';
import { maxHostedTranslationLength } from '@project/common';
import { splitWords } from '@project/common/term-dictionary/lookup';
import { isFirefoxBuild } from '@/services/build-flags';
import { hostedTranslationOptedIn, isHostedTranslationSender } from '@/services/hosted-translation';
import { translateSentence } from '@/services/translate-sentence';
import { getTranslationApiKey, minimumTranslationApiKeyLength } from '@/services/translation-api-key';

export default class PhraseTranslationHandler {
    readonly sender = ['asbplayerv2', 'asbplayer-video-tab'];
    readonly command = 'phrase-translation';

    handle(
        command: Command<Message>,
        sender: Browser.runtime.MessageSender,
        respond: (result?: boolean | string) => void
    ) {
        if (isFirefoxBuild || sender.id !== browser.runtime.id) return false;
        const hosted = command.sender === 'asbplayerv2';
        if (
            hosted
                ? !isHostedTranslationSender(sender)
                : sender.url?.split('?')[0] !== browser.runtime.getURL('/living-subtitle.html')
        ) {
            return false;
        }

        const { request } = command.message as PhraseTranslationMessage;
        if (
            request?.kind !== 'available' &&
            (request?.kind !== 'translate' ||
                typeof request.text !== 'string' ||
                typeof request.context !== 'string' ||
                (hosted && request.context.length > maxHostedTranslationLength) ||
                !request.context.includes(request.text) ||
                splitWords(request.text).length < 2)
        ) {
            return false;
        }

        void (async () => {
            const allowed =
                (!hosted || (await hostedTranslationOptedIn())) &&
                (await getTranslationApiKey()).length >= minimumTranslationApiKeyLength;
            if (request.kind === 'available') return allowed;
            return allowed ? translateSentence(request.text, request.context) : undefined;
        })().then(respond, () => respond(undefined));
        return true;
    }
}
