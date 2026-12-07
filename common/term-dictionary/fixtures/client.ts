import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { parseTermBank } from '@project/common/term-dictionary/format';
import { lookup } from '@project/common/term-dictionary/lookup';

export function dutchDictionary(
    termBank: unknown,
    location: TermDictionaryClient['location'] = 'app'
): TermDictionaryClient {
    const dictionary = 'Dutch';
    const rows = parseTermBank(termBank, 'term_bank_1.json').map((row) => ({ ...row, dictionary }));
    const source = {
        get: async (terms: readonly string[]) =>
            new Map(terms.map((term) => [term, rows.filter((row) => row.term === term)])),
    };
    return {
        location,
        list: async () => [],
        analyze: async () => [],
        lookup: (request) => lookup(source, { ...request, dictionaries: [dictionary] }),
    };
}
