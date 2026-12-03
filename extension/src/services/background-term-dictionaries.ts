import type {
    TermDictionaryAnalyzeMessage,
    TermDictionaryCommand,
    TermDictionaryListMessage,
    TermDictionaryLookupMessage,
} from '@project/common';
import { unwrapResponse } from '@project/common/term-dictionary/client';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';

const request = async <T>(
    message: TermDictionaryListMessage | TermDictionaryLookupMessage | TermDictionaryAnalyzeMessage
): Promise<T> => {
    const command: TermDictionaryCommand<typeof message> = { sender: 'asbplayer-term-dictionary', message };
    return unwrapResponse<T>(await browser.runtime.sendMessage(command).catch(() => undefined));
};

/**
 * The background's dictionary store, for content scripts: a streaming site's origin must not open one, and they must
 * not bundle Dexie.
 */
export const backgroundTermDictionaries: TermDictionaryClient = {
    location: 'extension',
    list: () => request({ command: 'term-dictionary-list' }),
    lookup: ({ cue, span, language }) => request({ command: 'term-dictionary-lookup', cue, span, language }),
    analyze: ({ words, language }) => request({ command: 'term-dictionary-analyze', words, language }),
};
