import type {
    TermDictionaryAnalyzeLinesMessage,
    TermDictionaryAnalyzeMessage,
    TermDictionaryCommand,
    TermDictionaryListMessage,
    TermDictionaryLookupMessage,
} from '@project/common';
import { unwrapResponse } from '@project/common/term-dictionary/client';
import type { TermDictionaryClient } from '@project/common/term-dictionary/client';

const request = async <T>(
    message:
        | TermDictionaryListMessage
        | TermDictionaryLookupMessage
        | TermDictionaryAnalyzeMessage
        | TermDictionaryAnalyzeLinesMessage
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
    lookup: (lookup) => request({ command: 'term-dictionary-lookup', ...lookup }),
    analyze: ({ words, language }) => request({ command: 'term-dictionary-analyze', words, language }),
    analyzeLines: ({ lines, language }) => request({ command: 'term-dictionary-analyze-lines', lines, language }),
};
