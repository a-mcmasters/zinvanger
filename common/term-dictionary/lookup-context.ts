import {
    FINITE_COPULAS,
    PURE_SUBJECT_PRONOUNS,
    SEPARABLE_PARTICLES,
    SUBJECT_PRONOUNS,
    TE_PRE_HELPERS,
} from '@project/common/term-dictionary/dutch-lexicon';

/** Plain text of up to two nearby cues per side on the clicked track, ordered outward. */
export interface LookupContext {
    readonly before?: string;
    readonly after?: string;
    readonly beforePrevious?: string;
    readonly afterNext?: string;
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
const capitalizedOpening = /^(\p{Lu}\p{L}*)(?:\s+(\p{Ll}+)(?!\p{L}))?/u;
const finalWord = /\p{L}+$/u;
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
    if (!continued) {
        const opening = capitalizedOpening.exec(first);
        if (opening) {
            const starter = opening[1].toLowerCase();
            const next = opening[2];
            if (PURE_SUBJECT_PRONOUNS.has(starter)) return;
            const endsInParticle = SEPARABLE_PARTICLES.has(finalWord.exec(left.trimEnd())?.[0].toLowerCase() ?? '');
            if (
                next &&
                (SUBJECT_PRONOUNS.has(starter) || endsInParticle) &&
                !SEPARABLE_PARTICLES.has(next) &&
                (TE_PRE_HELPERS.has(next) || FINITE_COPULAS.has(next) || /(?:t|en)$/u.test(next))
            ) {
                return;
            }
        }
    }
    if (endsInWord.test(left.trimEnd()) && startsWithWord.test(first) && !speakerLabel.test(first)) {
        return left + ' ' + right;
    }
}

/** Match across a plain cue break or paired continuation ellipses. Keep offsets into the clicked cue intact. */
export function separableSentence(cue: string, { before, after, beforePrevious, afterNext }: LookupContext) {
    const withBefore = before && joinCues(before, cue);
    const withOuterBefore = beforePrevious && withBefore && joinCues(beforePrevious, withBefore);
    const text = withOuterBefore || withBefore || cue;
    const withAfter = after && joinCues(text, after);
    const withOuterAfter = afterNext && withAfter && joinCues(withAfter, afterNext);
    if (withBefore || withAfter) return { text: withOuterAfter || withAfter || text, offset: text.length - cue.length };
}
