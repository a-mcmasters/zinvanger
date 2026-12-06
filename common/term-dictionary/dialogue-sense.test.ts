import { describe, expect, it } from '@jest/globals';
import { minedDefinition } from '@project/common/living-subtitle/living-subtitle-controller';
import type { SenseDialogue } from '@project/common/term-dictionary/dutch-dialogue-senses';
import { resolveForm } from '@project/common/term-dictionary/form-resolver';
import { splitWords } from '@project/common/term-dictionary/lookup';
import type { TermRow } from '@project/common/term-dictionary/lookup';
import { selectBestMatch } from '@project/common/term-dictionary/sense-scorer';

const pickUp = 'in handen nemen';
const answer = 'to pick up or answer (the phone or horn)';
const record = 'registreren, vastleggen';
const verbs = { nl: [pickUp, record], en: ['to pick up, to raise', answer, 'to record'] };

function card(
    headword: string,
    dictionaries: Readonly<Record<string, readonly string[]>>,
    cue: string,
    clicked: string,
    dialogue?: SenseDialogue,
    language = 'nl'
) {
    const rows: TermRow[] = Object.entries(dictionaries).flatMap(([dictionary, definitions]) =>
        definitions.map((definition) => ({
            dictionary,
            term: headword,
            reading: '',
            definitionTags: headword === 'opnemen' ? 'v' : 'n',
            rules: '',
            score: 0,
            glosses: [definition],
            sequence: 0,
            termTags: '',
        }))
    );
    const order = new Map(Object.keys(dictionaries).map((name, i) => [name, i]));
    const { meta, senses, lemmas } = resolveForm(headword, () => rows, order, language);
    const words = splitWords(cue);
    const ci = words.findIndex((w) => w.text === clicked);
    const top = { form: headword, span: words[ci], lemmas, senses };
    const selected = selectBestMatch({ top, topMeta: meta, cue, words, ci, language, splitWords, dialogue });
    const mine = (sense = selected.sense) =>
        minedDefinition({
            status: 'success',
            lookup: { kind: 'found', candidates: [top] },
            selected: { candidate: 0, sense },
        });
    return { first: mine(), mine, definitions: senses.map((s) => s.glosses[0]) };
}

describe('Dutch dialogue sense selection', () => {
    const opens = (dialogue?: SenseDialogue) => card('opnemen', verbs, 'Hij neemt op.', 'neemt', dialogue);

    it('shows the definition for the nearby conversation and can mine the other one', () => {
        const phone = opens({ before: 'De telefoon rinkelt.' });
        const microphone = opens({ after: 'Test de microfoon voor de soundcheck.' });
        expect(phone.first).toBe(answer);
        expect(microphone.first).toBe(record);
        expect(opens({ before: 'Werkt de microfoon?', after: 'Eén, twee, drie.' }).first).toBe(record);
        expect(phone.definitions).toEqual(microphone.definitions);
        expect(phone.mine(phone.definitions.indexOf(record))).toBe(record);
        expect(microphone.mine(microphone.definitions.indexOf(answer))).toBe(answer);
    });

    it('honors dictionary priority and requires an offered definition', () => {
        const audio = { before: 'De microfoon staat aan.' };
        expect(card('opnemen', { en: verbs.en, nl: verbs.nl }, 'Hij neemt op.', 'neemt', audio).first).toBe(
            'to record'
        );
        expect(
            card('opnemen', { nl: verbs.nl }, 'Hij neemt op.', 'neemt', { before: 'De telefoon gaat over.' }).first
        ).toBe(pickUp);
    });

    it.each([
        undefined,
        {},
        { before: 'De telefoon en de microfoon liggen op tafel.' },
        { before: 'Er wordt gebeld. De deurbel gaat.' },
        { before: 'De telefoon rinkelt.', after: 'Test de microfoon.' },
        { before: 'De telefoon rinkelt.' + ' Verder.'.repeat(80) },
        { after: 'Verder. '.repeat(80) + 'Test de microfoon.' },
    ])('keeps the original suggestion and options when the dialogue does not resolve them', (dialogue) => {
        expect(opens(dialogue).first).toBe(pickUp);
        expect(opens(dialogue).definitions).toEqual([...verbs.nl, ...verbs.en]);
    });

    it('uses the clicked clause before a conflicting neighbor', () => {
        const money = 'van de rekening afhalen en omzetten in contact geld';
        const dictionary = { nl: [pickUp, money, record], en: [answer] };
        expect(
            card('opnemen', dictionary, 'Hij neemt het geld op.', 'neemt', { after: 'De telefoon rinkelt.' }).first
        ).toBe(money);
        expect(
            card('opnemen', dictionary, 'Hij neemt op.', 'neemt', { before: 'De telefoon rinkelt.' }, 'de').first
        ).toBe(pickUp);
    });

    it('requires two distinct words from one neighboring clause to support a unique definition', () => {
        const map = 'schematische afbeelding van een ruimtelijk gebied';
        const playingCard = 'een kartonnen of plastic vel uit een kaartspel, om mee te spelen';
        const choose = (dialogue: SenseDialogue) =>
            card('kaart', { nl: [map, playingCard] }, 'Een kaart.', 'kaart', dialogue).first;
        expect(choose({ before: 'Een plastic kaartspel.' })).toBe(playingCard);
        expect(choose({ before: 'Plastic, allemaal plastic.' })).toBe(map);
        expect(choose({ before: 'Dat is plastic. Waar is dat kaartspel?' })).toBe(map);
        expect(choose({ before: 'Een plastic kaartspel.', after: 'Een ruimtelijk gebied.' })).toBe(map);
    });

    it('distinguishes playing a record from playing a separate movie', () => {
        const plate = 'een vlak, plat en vrij dun stuk materiaal, zoals metaal of hout';
        const lp = 'grammofoonplaat of cd';
        const choose = (after: string) => card('plaat', { nl: [plate, lp] }, 'Die plaat.', 'plaat', { after }).first;
        expect(choose('Speel hem even af.')).toBe(lp);
        expect(choose('Speel die film af.')).toBe(plate);
    });

    it('uses a defining noun from parallel subtitle fragments', () => {
        const layer = 'een dunne laag';
        const medium = 'een dun en oprolbaar medium om beelden op te nemen in een camera';
        const choose = (before: string) =>
            card('film', { nl: [layer, medium] }, 'Oh, geen film.', 'film', { before }).first;
        expect(choose('O, geen camera.')).toBe(medium);
        expect(choose('Hij heeft geen camera.')).toBe(layer);
    });
});
