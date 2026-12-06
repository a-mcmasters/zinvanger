import type { Word } from '@project/common/term-dictionary/lookup';

// Probe fixed expressions that are useful as a single study target. Some of these word
// sequences also occur across ordinary syntactic boundaries ("ik kom op de fiets").
const expressions =
    /(?<![\p{L}\p{M}\p{N}'’-])(?:dol\s+op|kom\s+op|laat\s+maar|of\s+zo|graag\s+gedaan|aan\s+de\s+hand)(?![\p{L}\p{M}\p{N}'’-])/giu;
const startsUtterance = /(?:^|[,;:.!?…—–-])\s*$/u;
const endsUtterance = /^\s*(?:$|[,;:.!?…—–])/u;

export function dutchStudyPhrases(text: string): Word[] {
    const phrases: Word[] = [];
    for (const match of text.matchAll(expressions)) {
        const start = match.index;
        const end = start + match[0].length;
        const form = match[0].toLowerCase().replace(/\s+/gu, ' ');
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
                if (
                    !startsUtterance.test(before.replace(/\b(?:heel|erg|lekker)\s+$/iu, '')) ||
                    !endsUtterance.test(after)
                ) {
                    continue;
                }
                break;
            case 'aan de hand':
                if ((before.trim() || after.trim()) && (!/\ber\s+$/iu.test(before) || /^\s+van\b/iu.test(after))) {
                    continue;
                }
                break;
            case 'dol op':
                if (/\b(?:een|de)\s+$/iu.test(before)) continue;
                break;
        }
        phrases.push({ text: form, start, end });
    }
    return phrases;
}
