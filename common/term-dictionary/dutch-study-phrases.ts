import type { Span, Word } from '@project/common/term-dictionary/lookup';

// Probe fixed expressions that are useful as a single study target. Some of these word
// sequences also occur across ordinary syntactic boundaries ("ik kom op de fiets").
const expressions =
    /(?<![\p{L}\p{M}\p{N}'’-])(?:dol\s+op|kom\s+op|laat\s+maar|of\s+zo|graag\s+gedaan|aan\s+de\s+hand|ook\s+alweer)(?![\p{L}\p{M}\p{N}'’-])/giu;
// Look backwards from the end of the prefix. Re-scanning it from the start for every phrase
// makes long Anki fields with repeated expressions quadratic.
const startsUtterance = /(?<=(?:^|[,;:.!?…—–-])\s*)$/u;
const startsCourtesy = /(?<=(?:^|[,;:.!?…—–-])\s*(?:(?:heel|erg|lekker)\s+)?)$/iu;
const followsEr = /(?<=\ber\s+)$/iu;
const followsArticle = /(?<=\b(?:een|de)\s+)$/iu;
const endsUtterance = /^\s*(?:$|[,;:.!?…—–])/u;
const recallQuestion =
    /(?:^|(?<=[,;:.!?…—–]))\s*(?:["“‘«]\s*)?(?:wie|wat|waar(?:aan|bij|door|heen|in|mee|naar|om|op|over|uit|van|voor)?|wanneer|welke?|hoe(?:veel)?)\s[^,;:.!?…—–]*\?/giu;

export const normalizeDutchStudyTerm = (surface: string) => surface.toLowerCase().replace(/\s+/gu, ' ');

export function dutchStudyPhrases(text: string): Word[] {
    const phrases: Word[] = [];
    const trimmedLength = text.trim().length;
    let recallQuestions: Span[] | undefined;
    let questionIndex = 0;
    for (const match of text.matchAll(expressions)) {
        const start = match.index;
        const end = start + match[0].length;
        const form = normalizeDutchStudyTerm(match[0]);
        const before = text.slice(0, start);
        const after = text.slice(end);
        switch (form) {
            case 'kom op':
            case 'laat maar':
                if (!startsUtterance.test(before) || !endsUtterance.test(after)) continue;
                break;
            case 'of zo':
                if (!endsUtterance.test(after)) continue;
                break;
            case 'graag gedaan':
                if (!startsCourtesy.test(before) || !endsUtterance.test(after)) continue;
                break;
            case 'aan de hand':
                if (match[0].length !== trimmedLength && (!followsEr.test(before) || /^\s+van\b/iu.test(after))) {
                    continue;
                }
                break;
            case 'dol op':
                if (followsArticle.test(before)) continue;
                break;
            case 'ook alweer': {
                if (match[0].length === trimmedLength) break;
                recallQuestions ??= Array.from(text.matchAll(recallQuestion), (question) => ({
                    start: question.index,
                    end: question.index + question[0].length,
                }));
                while (questionIndex < recallQuestions.length && start >= recallQuestions[questionIndex].end) {
                    questionIndex++;
                }
                const question = recallQuestions[questionIndex];
                if (question === undefined || start < question.start) continue;
                break;
            }
        }
        phrases.push({ text: form, start, end });
    }
    return phrases;
}
