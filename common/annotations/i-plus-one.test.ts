import { describe, expect, it } from '@jest/globals';
import type { Token } from '@project/common';
import { iPlusOneCandidate } from '@project/common/annotations/i-plus-one';
import { TokenState, TokenStatus } from '@project/common/settings';
import { splitWords } from '@project/common/term-dictionary/lookup';
import splitVerbs from '@project/common/term-dictionary/fixtures/nl-split-verbs.json';

const { UNCOLLECTED, UNKNOWN, LEARNING, MATURE } = TokenStatus;

/** Tokenizes `text` on spaces, giving each word the next status (`null` or `undefined`: unresolved). */
const line = (text: string, statuses: (TokenStatus | null | undefined)[], states: TokenState[][] = []) => {
    const tokens: Token[] = [];
    let start = 0;
    for (const [index, word] of text.split(' ').entries()) {
        tokens.push({
            pos: [start, start + word.length],
            readings: [],
            states: states[index] ?? [],
            status: statuses[index],
        });
        start += word.length + 1;
    }
    return iPlusOneCandidate(text, tokens);
};

const wordTokens = (text: string, statuses: readonly (TokenStatus | null | undefined)[]): Token[] =>
    splitWords(text).map(({ start, end }, i) => ({
        pos: [start, end],
        states: [],
        readings: [],
        status: statuses[i],
    }));

describe('iPlusOneCandidate', () => {
    it('counts both pieces as one new word or one distinct known word', () => {
        const [
            {
                sentence,
                pairs: [{ verb, particle, lemma }],
            },
        ] = splitVerbs;
        const tokens = wordTokens(sentence, [MATURE, UNCOLLECTED, MATURE, UNCOLLECTED]);
        const split = tokens.map((token) =>
            [verb, particle].includes(sentence.slice(...token.pos)) ? { ...token, lemmas: [lemma] } : token
        );
        expect(iPlusOneCandidate(sentence, tokens, true)).toBeUndefined();
        expect(iPlusOneCandidate(sentence, split, true)).toBe(1);
        const onlyOneKnown = split.map((token) => ({ ...token, status: token.lemmas ? MATURE : UNCOLLECTED }));
        onlyOneKnown[0].states = [TokenState.IGNORED];
        expect(iPlusOneCandidate(sentence, onlyOneKnown, true)).toBeUndefined();
    });
    it.each(['Oh', 'Pff', 'Pfff', 'Oeh', 'Oeeh'])(
        'keeps the Dutch lexical target beside %s while requiring a resolved status',
        (filler) => {
            const text = `${filler}, ik zie de staart.`;
            const tokens = wordTokens(text, [UNCOLLECTED, MATURE, MATURE, MATURE, UNCOLLECTED]);
            expect(iPlusOneCandidate(text, tokens, true)).toBe(4);
            expect(iPlusOneCandidate(text, tokens)).toBeUndefined();
            for (const status of [UNKNOWN, null, undefined]) {
                expect(iPlusOneCandidate(text, [{ ...tokens[0], status }, ...tokens.slice(1)], true)).toBeUndefined();
            }
        }
    );

    it('keeps lexical uses and requires two known words besides interjections', () => {
        const pick = (text: string, statuses: TokenStatus[]) =>
            iPlusOneCandidate(text, wordTokens(text, statuses), true);
        expect(pick('Ik hoor je.', [MATURE, UNCOLLECTED, MATURE])).toBe(1);
        expect(pick('De oehoe slaapt.', [MATURE, UNCOLLECTED, MATURE])).toBe(1);
        expect(pick('Ik ga, hoor.', [MATURE, MATURE, UNCOLLECTED])).toBeUndefined();
        expect(pick('Oh, de staart!', [MATURE, MATURE, UNCOLLECTED])).toBeUndefined();
        expect(pick('Zijn naam is Baldric.', [MATURE, MATURE, MATURE, UNCOLLECTED])).toBeUndefined();
    });

    it.each(['Ha!', 'Haha,', 'Hahaha!', 'Hm…', 'Huh?'])(
        'keeps the lexical target after the Dutch aside %s',
        (aside) => {
            const text = `${aside} Zie die meerval.`;
            const tokens = wordTokens(text, [UNCOLLECTED, MATURE, MATURE, UNCOLLECTED]);
            expect(iPlusOneCandidate(text, tokens, true)).toBe(3);
            expect(iPlusOneCandidate(text, tokens)).toBeUndefined();
            for (const status of [UNKNOWN, null, undefined]) {
                expect(iPlusOneCandidate(text, [{ ...tokens[0], status }, ...tokens.slice(1)], true)).toBeUndefined();
            }
        }
    );

    it('keeps units and word mentions eligible and gives laughter no known-word credit', () => {
        const unit = 'Dit is 5 ha.';
        expect(iPlusOneCandidate(unit, wordTokens(unit, [MATURE, MATURE, null, UNCOLLECTED]), true)).toBe(3);
        const mention = 'We schrijven haha op.';
        expect(iPlusOneCandidate(mention, wordTokens(mention, [MATURE, MATURE, UNCOLLECTED, MATURE]), true)).toBe(2);
        const alone = 'Haha, die meerval!';
        expect(iPlusOneCandidate(alone, wordTokens(alone, [MATURE, MATURE, UNCOLLECTED]), true)).toBeUndefined();
    });

    it.each(['O ja,', 'O nee!'])('skips only O in the Dutch response opener %s', (opener) => {
        const text = `${opener} ik zie de staart.`;
        const statuses = [UNCOLLECTED, MATURE, MATURE, MATURE, MATURE, UNCOLLECTED];
        expect(iPlusOneCandidate(text, wordTokens(text, statuses), true)).toBe(5);
        expect(iPlusOneCandidate(text, wordTokens(text, statuses))).toBeUndefined();
        expect(
            iPlusOneCandidate(text, wordTokens(text, [UNCOLLECTED, MATURE, MATURE, MATURE, MATURE, MATURE]), true)
        ).toBeUndefined();
        expect(
            iPlusOneCandidate(text, wordTokens(text, [UNCOLLECTED, UNCOLLECTED, MATURE, MATURE, MATURE, MATURE]), true)
        ).toBe(1);
        const shortText = `${opener} staart.`;
        expect(
            iPlusOneCandidate(shortText, wordTokens(shortText, [MATURE, MATURE, UNCOLLECTED]), true)
        ).toBeUndefined();
        for (const status of [UNKNOWN, null, undefined]) {
            expect(iPlusOneCandidate(text, wordTokens(text, [status, ...statuses.slice(1)]), true)).toBeUndefined();
        }
    });

    it.each<[string, TokenStatus[], number]>([
        ['Ik zie de letter O.', [MATURE, MATURE, MATURE, MATURE, UNCOLLECTED], 4],
        ['Ik noem O ja, zoals afgesproken.', [MATURE, MATURE, UNCOLLECTED, MATURE, MATURE, MATURE], 2],
        ['O ja zeggen we hier.', [UNCOLLECTED, MATURE, MATURE, MATURE, MATURE], 0],
    ])('keeps O eligible in %s', (text, statuses, index) => {
        expect(iPlusOneCandidate(text, wordTokens(text, statuses), true)).toBe(index);
    });

    it('marks the one new word among at least two known words', () => {
        expect(line('Ik kom straks terug', [MATURE, LEARNING, UNCOLLECTED, MATURE])).toBe(2);
    });

    it('needs two distinct known words', () => {
        expect(line('ja ja straks', [MATURE, MATURE, UNCOLLECTED])).toBeUndefined();
        expect(line('Ja ja ik straks', [MATURE, MATURE, MATURE, UNCOLLECTED])).toBe(3);
    });

    it('counts a Dutch phrase only once across a subtitle line break', () => {
        const text = 'Dol op, dol\nop, ijs';
        const tokens = [...text.matchAll(/dol\s+op|ijs/giu)].map(
            (match): Token => ({
                pos: [match.index, match.index + match[0].length],
                status: match[0] === 'ijs' ? UNCOLLECTED : MATURE,
                states: [],
                readings: [],
            })
        );
        expect(iPlusOneCandidate(text, tokens, true)).toBeUndefined();
    });

    it('marks the first occurrence of a repeated new word', () => {
        expect(line('Straks kom ik straks', [UNCOLLECTED, MATURE, MATURE, UNCOLLECTED])).toBe(0);
    });

    it('marks nothing when no word or two distinct words are new', () => {
        expect(line('Ik kom terug', [MATURE, MATURE, MATURE])).toBeUndefined();
        expect(line('Ik kom straks weer', [MATURE, MATURE, UNCOLLECTED, UNCOLLECTED])).toBeUndefined();
    });

    it('marks nothing beside an Unknown word', () => {
        expect(line('Ik kom straks terug', [MATURE, UNKNOWN, UNCOLLECTED, MATURE])).toBeUndefined();
    });

    it('marks nothing until every word is resolved', () => {
        expect(line('Ik kom straks terug', [MATURE, MATURE, UNCOLLECTED, undefined])).toBeUndefined();
        expect(line('Ik kom straks terug', [MATURE, MATURE, UNCOLLECTED, null])).toBeUndefined();
    });

    it('skips punctuation, numbers and ignored words', () => {
        expect(line('Om 12 uur , kom straks', [MATURE, undefined, MATURE, undefined, MATURE, UNCOLLECTED])).toBe(5);
        expect(line('Ik Jan kom straks', [MATURE, UNCOLLECTED, MATURE, UNCOLLECTED], [[], [TokenState.IGNORED]])).toBe(
            3
        );
    });
});
