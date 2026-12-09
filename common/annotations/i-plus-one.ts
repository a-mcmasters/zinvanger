import type { Token } from '@project/common';
import { isTokenStatusKnown, TokenState, TokenStatus } from '@project/common/settings';
import { normalizeDutchStudyTerm } from '@project/common/term-dictionary/dutch-study-phrases';
import { HAS_LETTER_REGEX, normalizeToken } from '@project/common/util';

const dutchExclamations = /^(?:oh|oo+h|ah|aah+|au|auw|eh|uh|uhm|ehm|hmm+|pff+|hé|oe+h|oef|oeps|wow|wauw|jeetje)$/iu;
const dutchDiscourseMarkers = /^(?:o|ach|nou|hoor|oké|sorry|(?:ha)+|hm|huh)$/iu;
const dutchFunctionWordWithSubjectClitic = /^(?:als|dat|of|toen|is|was)-ie$/u;

function isDutchAside(text: string, word: string, [start, end]: Token['pos']): boolean {
    if (dutchExclamations.test(word)) return true;
    if (!dutchDiscourseMarkers.test(word)) return false;
    const before = text.slice(0, start);
    const after = text.slice(end);
    return (
        (/(?:^|[,!.?…:—–])\s*$/u.test(before) && /^\s*(?:$|[,!.?…:—–])/u.test(after)) ||
        (/^o$/iu.test(word) && /(?:^|[!.?…])\s*$/u.test(before) && /^\s+(?:ja|nee)\s*[,!.?…:—–]/iu.test(after))
    );
}

function isIntroducedName(text: string, word: string, start: number): boolean {
    return (
        /^\p{Lu}\p{Ll}/u.test(word) &&
        /\b(?:(?:(?:mijn|zijn|haar) naam is|(?:ik|hij|zij) heet)\s+|(?:hallo|hoi|hé|dag|goedemorgen),\s+)$/iu.test(
            text.slice(0, start)
        )
    );
}

/**
 * The index of the line's one new word: the first occurrence of its only distinct Uncollected word, when the line has
 * at least two distinct known words, no Unknown word and every word resolved. Words without letters and ignored words
 * do not count.
 */
export function iPlusOneCandidate(text: string, tokens: readonly Token[], builtInDutch = false): number | undefined {
    let candidate: { word: string; index: number } | undefined;
    const known = new Set<string>();
    for (const [index, token] of tokens.entries()) {
        const surface = text.substring(token.pos[0], token.pos[1]).trim();
        if (!HAS_LETTER_REGEX.test(surface) || token.states.includes(TokenState.IGNORED)) continue;
        const status = token.statusFromAnkiSentence ? TokenStatus.UNCOLLECTED : token.status;
        if (status == null || status === TokenStatus.UNKNOWN) return undefined;
        if (builtInDutch && isDutchAside(text, surface, token.pos)) continue;
        const word = builtInDutch ? normalizeDutchStudyTerm(token.lemmas?.[0] ?? surface) : normalizeToken(surface);
        if (isTokenStatusKnown(status)) {
            known.add(word);
        } else if (
            builtInDutch &&
            (dutchFunctionWordWithSubjectClitic.test(word) ||
                token.properName ||
                isIntroducedName(text, surface, token.pos[0]))
        ) {
            return undefined;
        } else if (!candidate) {
            candidate = { word, index };
        } else if (candidate.word !== word) {
            return undefined;
        }
    }
    return candidate && known.size >= 2 ? candidate.index : undefined;
}
