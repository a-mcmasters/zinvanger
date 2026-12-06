import { DUTCH_STOPWORDS } from '@project/common/term-dictionary/dutch-lexicon';
import { firstWholeWords, lastWholeWords } from '@project/common/term-dictionary/lookup-context';
import type { LookupContext } from '@project/common/term-dictionary/lookup-context';

const WINDOW = 160;

const tail = (text: string) => lastWholeWords(text, WINDOW);
const head = (text: string) => firstWholeWords(text, WINDOW);

const ringing =
    /\b(?:telefoon(?:tje)?|mobiel(?:tje)?|toestel)\s+(?:[^.!?;,\n]{0,20}\brinkel(?:t|en|de|den)?|(?:gaat|ging)(?:\s+(?:(?:alweer|weer|opnieuw)\s+)?over|(?=\s*[.!?…]|\s*$)))\b/i;
const call =
    /\b(?:beltoon|inkomende oproep|(?:ik word|(?:je|jij|hij|zij|u) wordt|(?:we|wij|ze|jullie) worden) gebeld|rinkelt (?:de|mijn|zijn|haar) telefoon)\b/i;
const phoneObject =
    /\b(?:telefoon|mobiel(?:tje)?|hoorn)\s+(?:(?:niet|nooit|al|wel|even|eens|maar|nog|had|heeft|heb|hebt)\s+){0,4}(?:op(?=\s*(?:$|[,!?…]|(?:en|maar|want|terwijl|omdat)\b))|opnemen|opgenomen|opneemt)\b/i;
const recording =
    /\b(?:sound[ -]?check|geluids(?:check|test|opname)|microfoon(?:test|check)|opnamestudio|spraakmemo|dicteerapparaat|bandrecorder|voicerecorder)\b/i;
const activeMic =
    /\b(?:microfoon (?:is |staat )?(?:aan|open|klaar)|(?:spreek|praat|zing|test(?:en)?) (?:in )?(?:de|die|je) microfoon)\b/i;
const micCount = /(?:^|[^\p{L}\p{N}])(?:[eé]{2}n|1)[,\s]+(?:twee|2)[,\s]+(?:drie|3)\b/iu;
const answerDefinition =
    /\b(?:(?:answer|pick up).{0,30}(?:phone|call)|(?:telefoon|oproep).{0,30}beantwoorden|de (?:hoorn|telefoon) opnemen|(?:telefoongesprek|oproep) aannemen)\b/i;
const recordDefinition =
    /^(?:(?:to )?record(?:[.!]?$|[ (]+(?:audio|sound)\b)|(?:registreren,\s*)?vastleggen\b|(?:geluid|audio) (?:vastleggen|opnemen)\b)/i;

const recordPlayer = /\b(?:elpee|lp|vinylplaat|langspeelplaat|grammofoon(?:plaat)?|platenspeler)\b/i;
const playIt =
    /\b(?:(?:hem|die|deze) (?:(?:even|weer|opnieuw|langzaam|achterstevoren) )?afspelen|speel (?:hem|die|deze) (?:(?:even|weer|opnieuw|langzaam|achterstevoren) )?af)\b/i;
const musicRecord = /\b(?:grammofoonplaat|langspeelplaat|vinyl record|LP)\b/i;
const writtenScroll = /\b(?:scroll|boekrol|beschreven perkament)\b/i;
const nounPhrase = /^\s*(een|geen)\s+([\p{L}\p{M}]+)\s*$/u;
const glossNoun = /\b(?:een|het|de|a|an|the)\s+([\p{L}\p{M}]+)\b/gu;
const vagueNouns = new Set([
    'aantal',
    'beetje',
    'dingen',
    'geval',
    'manier',
    'mensen',
    'moment',
    'persoon',
    'probleem',
    'soort',
]);

interface DialogueSenseInput {
    readonly dialogue: LookupContext;
    readonly headword: string;
    readonly before: string;
    readonly after: string;
    readonly matched: ReadonlySet<string>;
    readonly termWords: (text: string) => string[];
    readonly cohort: readonly { readonly index: number; readonly definition: string }[];
}

export function dutchDialogueSenses({
    dialogue,
    headword,
    before,
    after,
    matched,
    termWords,
    cohort,
}: DialogueSenseInput) {
    if (cohort.length > 64) return;
    const neighbors = [tail(dialogue.before ?? ''), head(dialogue.after ?? '')].filter((s) => s.trim());
    if (!neighbors.length) return;

    let meaning: RegExp | undefined;
    if (headword === 'opnemen') {
        const clause = tail(before) + head(after);
        if (/\b(?:contact|temperatuur|contant geld)\b/i.test(clause)) return;
        const lines = [clause, ...neighbors];
        const phone = phoneObject.test(clause) || lines.some((s) => ringing.test(s) || call.test(s));
        const audio =
            lines.some((s) => recording.test(s) || activeMic.test(s)) ||
            (lines.some((s) => /\bmicrofoon\b/i.test(s)) && lines.some((s) => micCount.test(s)));
        if (phone && audio) return;
        if (phone) meaning = answerDefinition;
        if (audio) meaning = recordDefinition;
    } else if (headword === 'plaat' && neighbors.some((s) => recordPlayer.test(s) || playIt.test(s))) {
        meaning = musicRecord;
    } else if (headword === 'rol') {
        const parchment = neighbors.some((s) => /\b(?:boekrol|perkamentrol|papyrusrol|stuk perkament)\b/i.test(s));
        const reading = /\b(?:lees|leest|las|lazen|lezen)\b/i.test(tail(before) + head(after));
        if (parchment || (reading && neighbors.some((s) => /\b(?:bibliotheek|archief|handschrift)\b/i.test(s)))) {
            meaning = writtenScroll;
        }
    }
    if (meaning) {
        const supported = cohort.filter((s) => meaning.test(s.definition.trim()));
        return supported.length ? new Set(supported.map((s) => s.index)) : undefined;
    }

    const informative = (w: string) =>
        w.length >= 5 && w !== headword && !matched.has(w) && !DUTCH_STOPWORDS.has(w) && !vagueNouns.has(w);
    const clauses = neighbors.flatMap((s) => s.split(/[.!?;\n]/));
    const tokens = clauses.map((s) => new Set(termWords(s).filter(informative))).filter((words) => words.size >= 2);

    const fragmentText = (tail(before).split(',').at(-1) ?? '') + head(after);
    const focus = parallelFragmentFocus(fragmentText, clauses, matched, informative);
    if (!tokens.length && !focus.size) return;

    let supported: number | undefined;
    for (const sense of cohort) {
        const words = new Set(termWords(sense.definition));
        const supports =
            tokens.some((neighbor) => {
                let hits = 0;
                for (const word of words) {
                    if (neighbor.has(word) && ++hits === 2) return true;
                }
                return false;
            }) ||
            (focus.size > 0 && [...sense.definition.toLowerCase().matchAll(glossNoun)].some((m) => focus.has(m[1])));
        if (!supports) continue;
        if (supported !== undefined) return;
        supported = sense.index;
    }
    return supported === undefined ? undefined : new Set([supported]);
}

function parallelFragmentFocus(
    text: string,
    clauses: readonly string[],
    matched: ReadonlySet<string>,
    informative: (word: string) => boolean
) {
    const fragment = nounPhrase.exec(text.toLowerCase());
    const focus = new Set<string>();
    if (fragment && matched.has(fragment[2])) {
        for (const clause of clauses) {
            for (const part of clause.split(',')) {
                const other = nounPhrase.exec(part.toLowerCase());
                if (other && other[1] === fragment[1] && informative(other[2])) {
                    focus.add(other[2]);
                }
            }
        }
    }
    return focus;
}
