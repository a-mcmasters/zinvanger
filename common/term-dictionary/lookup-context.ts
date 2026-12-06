import { PURE_SUBJECT_PRONOUNS } from '@project/common/term-dictionary/dutch-lexicon';

/** Plain text of the immediately preceding and following cues on the clicked track. */
export interface LookupContext {
    readonly before?: string;
    readonly after?: string;
}

export const maxLookupContextLength = 512;

export const firstWholeWords = (text: string, limit: number) =>
    text.length <= limit ? text : text.slice(0, limit).replace(/\S+$/u, '');
export const lastWholeWords = (text: string, limit: number) =>
    text.length <= limit ? text : text.slice(-limit).replace(/^\S+/u, '');

const endsInWord = /[\p{L}\p{M}\p{N}]$/u;
const startsWithWord = /^['’]?[\p{L}\p{N}]/u;
const speakerLabel = /^\p{L}[\p{L}\p{M} .'’-]{0,40}:/u;
const standaloneReply = /^(?:(?:o|oh|ah)[,\s]+)?(?:ja|nee|oké)[.!?…]*$/iu;
const zeWithFiniteVerb = /^Ze\s+\p{L}+(?:t|en)\b/u;
const trailingEllipsis = /(?:\.{3}|…)\s*$/u;
const leadingEllipsis = /^\s*(?:\.{3}|…)/u;

function joinCues(left: string, right: string) {
    const continued = trailingEllipsis.test(left) && leadingEllipsis.test(right);
    if (continued) {
        const spaces = (mark: string) => ' '.repeat(mark.length);
        left = left.replace(trailingEllipsis, spaces);
        right = right.replace(leadingEllipsis, spaces);
    }
    const first = right.trimStart();
    if (standaloneReply.test(first.trimEnd())) return;
    const capitalizedWord = /^\p{Lu}\p{L}*/u.exec(first)?.[0];
    if (
        !continued &&
        ((capitalizedWord && PURE_SUBJECT_PRONOUNS.has(capitalizedWord.toLowerCase())) || zeWithFiniteVerb.test(first))
    ) {
        return;
    }
    if (endsInWord.test(left.trimEnd()) && startsWithWord.test(first) && !speakerLabel.test(first)) {
        return left + ' ' + right;
    }
}

/** Match across a plain cue break or paired continuation ellipses. Keep offsets into the clicked cue intact. */
export function separableSentence(cue: string, { before, after }: LookupContext) {
    const withBefore = before && joinCues(before, cue);
    const text = withBefore || cue;
    const withAfter = after && joinCues(text, after);
    if (withBefore || withAfter) return { text: withAfter || text, offset: text.length - cue.length };
}
