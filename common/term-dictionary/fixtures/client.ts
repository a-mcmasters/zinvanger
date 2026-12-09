import type { TermDictionaryClient } from '@project/common/term-dictionary/client';
import { parseTermBank } from '@project/common/term-dictionary/format';
import { analyzeSplitVerbs, analyzeWords, lookup } from '@project/common/term-dictionary/lookup';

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
        analyze: ({ words, language }) => analyzeWords(source, words, [dictionary], language),
        analyzeLines: ({ lines, language }) => analyzeSplitVerbs(source, lines, [dictionary], language),
        lookup: (request) => lookup(source, { ...request, dictionaries: [dictionary] }),
    };
}

const definition = (term: string, tags: string) => [term, '', tags, '', 0, [term], 0, ''];
const inflection = (term: string, lemma: string) => [term, '', '', '', 0, [[lemma, ['v']]], 0, ''];

export const dutchSplitVerbDictionary = () =>
    dutchDictionary([
        definition('wij', 'pron'),
        definition('morgen', 'adv'),
        definition('afspreken', 'v'),
        definition('spreken', 'v'),
        definition('af', 'adv'),
        inflection('spreken af', 'afspreken'),
        inflection('spraken af', 'afspreken'),
        inflection('spraken', 'spreken'),
        definition('opzoeken', 'v'),
        definition('zoeken', 'v'),
        definition('op', 'prep'),
        inflection('zochten op', 'opzoeken'),
        inflection('zochten', 'zoeken'),
        inflection('opgezocht', 'opzoeken'),
        definition('gaan', 'v'),
        inflection('ga', 'gaan'),
        definition('opgaan', 'v'),
        inflection('ga op', 'opgaan'),
        definition('lopen', 'v'),
        inflection('loopt', 'lopen'),
        definition('door', 'prep'),
        definition('doorlopen', 'v'),
        inflection('loopt door', 'doorlopen'),
    ]);
