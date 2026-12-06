/** @jest-environment node */
import 'fake-indexeddb/auto';
import { describe, expect, it, jest } from '@jest/globals';
import Dexie from 'dexie';
import { strToU8, zipSync } from 'fflate';
import { MissingLanguageError, selectDictionaries, TermDictionary } from '@project/common/term-dictionary';
import type { DictionaryEntry, LookupResult } from '@project/common/term-dictionary';
import { openArchive } from '@project/common/term-dictionary/archive';
import { analyzeWords, lookup } from '@project/common/term-dictionary/lookup';
import type { TermSource } from '@project/common/term-dictionary/lookup';
import { glossesHtml, senseHtml } from '@project/common/term-dictionary/render';
import { TermDictionaryDatabase } from '@project/common/term-dictionary/store';
import { localTermDictionaryClient } from '@project/common/term-dictionary/client';

let dbCount = 0;
const dbName = () => `term-dictionary-test-${dbCount++}`;
const newDb = (name = dbName()) => new TermDictionaryDatabase(name);
/** Every revision row in the catalog; `list()` shows one entry per title. */
const catalog = (dictionary: TermDictionary) =>
    (dictionary as unknown as { db: TermDictionaryDatabase }).db.dictionaries.toArray();
const revisionOf = async (dictionary: TermDictionary, title = 'nl-nl') =>
    (await catalog(dictionary)).find((d) => d.title === title)!;

const zip = (files: Record<string, unknown>) =>
    zipSync(Object.fromEntries(Object.entries(files).map(([name, json]) => [name, strToU8(JSON.stringify(json))])));
const index = (overrides: object = {}) => ({
    title: 'nl-nl',
    format: 3,
    revision: '1',
    sourceLanguage: 'nl',
    targetLanguage: 'nl',
    ...overrides,
});
const row = (term: string, glosses: unknown[], definitionTags = '', termTags = '') => [
    term,
    '',
    definitionTags,
    '',
    0,
    glosses,
    0,
    termTags,
];
const to = (lemma: string) => [lemma, ['v']];

const example = {
    type: 'structured-content',
    content: [
        { tag: 'ol', content: [{ tag: 'li', content: 'duidt bevestiging aan' }] },
        {
            tag: 'details',
            data: { content: 'details-entry-examples' },
            content: [
                { tag: 'summary', content: '1 voorbeeld' },
                { tag: 'div', data: { content: 'example-sentence' }, content: 'Heeft hij dat gezegd? Ja.' },
            ],
        },
        { tag: 'div', data: { content: 'attribution' }, content: 'Wiktionary, CC BY-SA' },
    ],
};

const nlNl = zip({
    'index.json': index(),
    'term_bank_1.json': [
        row('gaan', ['gaan: zich verplaatsen'], 'verb'),
        row('ging', [to('gaan')]),
        row('ga', [to('gaan')]),
        row('Ga', ['jongensnaam'], 'name'),
        row('ja', [example], 'adv'),
        row('Ja', ['een naam'], 'name'),
        row('het', ['lidwoord']),
        row('goed', ['niet slecht', to('beter')]),
        row('beter', ['meer goed', to('goed')]),
        row('heen', [to('weer')]),
        row('weer', [to('heen')]),
        row('zus', [to('nergens')]),
    ],
    'term_bank_2.json': [
        row("'s avonds", ['in de avond']),
        row("'s", ['des']),
        row("'n", ['een']),
        row("z'n", ['zijn']),
        row('op zoek', ['bezig met zoeken']),
        row('op', ['boven']),
        row('zoek', [to('zoeken')]),
        row('zoeken', ['proberen te vinden']),
        row('aan de hand', ['aan het gebeuren']),
        row('aan', ['vast']),
        row('ging na', [to('nagaan')]),
        row('nagaan', ['controleren']),
    ],
});
const nlEn = zip({
    'index.json': index({ title: 'nl-en', targetLanguage: 'en' }),
    'term_bank_1.json': [row('gaan', ['to go'], 'verb')],
});

async function importBoth(db = newDb()) {
    const dictionary = new TermDictionary(db.name);
    await dictionary.import(nlNl);
    await dictionary.import(nlEn);
    return dictionary;
}

const click = (dictionary: TermDictionary, cue: string, word: string, dictionaries = ['nl-nl', 'nl-en']) => {
    const start = cue.indexOf(word);
    if (start < 0) throw new Error(`${word} is not in ${cue}`);
    return dictionary.lookup({ language: 'nl', cue, span: { start, end: start + word.length }, dictionaries });
};

const summary = (result: LookupResult) =>
    result.kind === 'miss'
        ? result
        : result.candidates.map((c) => ({
              form: c.form,
              lemmas: c.lemmas,
              senses: c.senses.map((s) => `${s.dictionary}:${s.headword}${s.via ? `<${s.via}` : ''}`),
          }));

const databases = async () => (await indexedDB.databases()).map((d) => d.name);

const timedOut = async (what: string) =>
    new Error(`Timed out waiting until ${what}; Web Locks: ${JSON.stringify(await navigator.locks.query())}`);

/** Polls `check` until it holds, failing after two seconds so a regression fails instead of hanging. */
async function until(check: () => Promise<boolean>, what: string) {
    const deadline = Date.now() + 2000;
    while (!(await check())) {
        if (Date.now() > deadline) {
            throw await timedOut(what);
        }
        // Let pending IndexedDB work run between checks.
        await new Promise((resolve) => setImmediate(resolve));
    }
}

/** Settles with `promise`, or fails after two seconds. */
async function within<T>(promise: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => void timedOut(what).then(reject), 2000);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/** Resolves once a request for an exclusive hold on `name` is waiting. */
const exclusiveQueued = (name: string) =>
    until(
        async () => !!(await navigator.locks.query()).pending?.some((l) => l.name === name && l.mode === 'exclusive'),
        `an exclusive request for ${name} is queued`
    );

/** Opens a raw connection that ignores requests to close, so it blocks deleting its database until closed. */
async function holdOpen(database: string) {
    const held = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(database);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const deleteRequested = new Promise((resolve) => (held.onversionchange = resolve));
    return { held, deleteRequested };
}

/** Runs `gate` in place of opening the named databases' connections, then opens them. */
function gateOpens(gate: (name: string) => Promise<void>) {
    const open = Dexie.prototype.open;
    return jest.spyOn(Dexie.prototype, 'open').mockImplementation(function (this: Dexie) {
        return Dexie.Promise.resolve(gate(this.name)).then(() => open.call(this));
    });
}

const forms = (result: LookupResult) => (result.kind === 'found' ? result.candidates.map((c) => c.form) : []);

describe('TermDictionary lookup', () => {
    it('follows a deinflection gloss and orders senses by dictionary', async () => {
        const dictionary = await importBoth();
        expect(summary(await click(dictionary, 'Ik ging naar huis.', 'ging'))).toEqual([
            { form: 'ging', lemmas: ['gaan'], senses: ['nl-nl:gaan<ging', 'nl-en:gaan<ging'] },
        ]);
        expect(summary(await click(dictionary, 'Ik ging naar huis.', 'ging', ['nl-en', 'nl-nl']))).toEqual([
            { form: 'ging', lemmas: ['gaan'], senses: ['nl-en:gaan<ging', 'nl-nl:gaan<ging'] },
        ]);
    });

    it('matches only the requested dictionaries', async () => {
        const dictionary = await importBoth();
        expect(summary(await click(dictionary, 'Wij gaan.', 'gaan', ['nl-en']))).toEqual([
            { form: 'gaan', lemmas: ['gaan'], senses: ['nl-en:gaan'] },
        ]);
        expect(await click(dictionary, 'Wij gaan.', 'gaan', ['de-de'])).toEqual({ kind: 'miss', word: 'gaan' });
    });

    it('follows one step through a pair that redirects to each other, and Known keeps the clicked lemma', async () => {
        const dictionary = await importBoth();
        expect(summary(await click(dictionary, 'Dat is beter.', 'beter'))).toEqual([
            { form: 'beter', lemmas: ['beter'], senses: ['nl-nl:beter', 'nl-nl:goed<beter'] },
        ]);
        expect(summary(await click(dictionary, 'Het is goed.', 'goed'))).toEqual([
            { form: 'goed', lemmas: ['goed'], senses: ['nl-nl:goed', 'nl-nl:beter<goed'] },
        ]);
    });

    it('demotes inflection-stub rows behind defined redirect targets and preserves real own definitions', async () => {
        const dictionary = new TermDictionary(dbName());
        const stubStructured = (text: string) => ({
            type: 'structured-content',
            content: [{ tag: 'ol', data: { content: 'glosses' }, content: [{ tag: 'li', content: text }] }],
        });
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-nl' }),
                'term_bank_1.json': [
                    row('kunnen', ['in staat zijn']),
                    row('kunt', [
                        stubStructured('tweede persoon enkelvoud tegenwoordige tijd van kunnen'),
                        to('kunnen'),
                    ]),
                    row('terugkeren', ['weer terugkomen']),
                    row('terugkeert', [to('terugkeren')]),
                    row('komen', ['arriveren'], 'v'),
                    row('kom', ['schaal', to('komen')]),
                    row('zijn', ['bestaan'], 'v'),
                    row('zijn', ['van hem'], 'pron poss'),
                    row('was', ['bijenwas']),
                    row('was', ['enkelvoud verleden tijd van zijn', to('zijn')]),
                    row('ziet', ['tweede persoon enkelvoud tegenwoordige tijd van zien']),
                    row('hebt', ['tweede persoon enkelvoud tegenwoordige tijd van hebben', to('ontbreekt')]),
                ],
            })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-en', targetLanguage: 'en' }),
                'term_bank_1.json': [
                    row('kunnen', ['can, to be able to']),
                    row('kunt', ['second-person singular present indicative of kunnen', to('kunnen')]),
                    row('terugkeren', ['to return']),
                    row('terugkeert', [
                        stubStructured(
                            'second/third-person singular dependent-clause present indicative of terugkeren'
                        ),
                        to('terugkeren'),
                    ]),
                ],
            })
        );

        expect(summary(await click(dictionary, 'Je kunt gaan.', 'kunt'))).toEqual([
            {
                form: 'kunt',
                lemmas: ['kunnen'],
                senses: ['nl-nl:kunnen<kunt', 'nl-en:kunnen<kunt', 'nl-nl:kunt', 'nl-en:kunt'],
            },
        ]);
        expect(summary(await click(dictionary, 'Als hij terugkeert.', 'terugkeert', ['nl-en', 'nl-nl']))).toEqual([
            {
                form: 'terugkeert',
                lemmas: ['terugkeren'],
                senses: ['nl-en:terugkeren<terugkeert', 'nl-nl:terugkeren<terugkeert', 'nl-en:terugkeert'],
            },
        ]);
        expect(summary(await click(dictionary, 'Een kom soep.', 'kom', ['nl-nl']))).toEqual([
            { form: 'kom', lemmas: ['kom'], senses: ['nl-nl:kom', 'nl-nl:komen<kom'] },
        ]);
        // A real definition beside the stub keeps the dictionary's order.
        const was = await click(dictionary, 'Het was goed.', 'was', ['nl-nl']);
        expect(summary(was)).toEqual([
            {
                form: 'was',
                lemmas: ['was'],
                senses: ['nl-nl:was', 'nl-nl:was', 'nl-nl:zijn<was', 'nl-nl:zijn<was'],
            },
        ]);
        // The card still shows the verb, and not the possessive zijn, unless an article makes it a noun.
        expect(was.kind === 'found' && was.bestMatches).toEqual([{ candidate: 0, sense: 2 }]);
        const laundry = await click(dictionary, 'Ik hang de schone was op.', 'was', ['nl-nl']);
        expect(laundry.kind === 'found' && laundry.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);
        const bowl = await click(dictionary, 'Een kom soep.', 'kom', ['nl-nl']);
        expect(bowl.kind === 'found' && bowl.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);
        const come = await click(dictionary, 'Kom hier!', 'Kom', ['nl-nl']);
        expect(come.kind === 'found' && come.bestMatches).toEqual([{ candidate: 0, sense: 1 }]);
        expect(summary(await click(dictionary, 'Hij ziet het.', 'ziet', ['nl-nl']))).toEqual([
            { form: 'ziet', lemmas: ['ziet'], senses: ['nl-nl:ziet'] },
        ]);
        expect(summary(await click(dictionary, 'Je hebt gelijk.', 'hebt', ['nl-nl']))).toEqual([
            { form: 'hebt', lemmas: ['hebt'], senses: ['nl-nl:hebt'] },
        ]);

        expect(
            await dictionary.analyze(['kunt', 'terugkeert', 'kom', 'was', 'ziet', 'hebt'], {
                language: 'nl',
                dictionaries: ['nl-nl', 'nl-en'],
            })
        ).toEqual([
            { lemmas: ['kunnen'], gloss: 'in staat zijn' },
            { lemmas: ['terugkeren'], gloss: 'weer terugkomen' },
            { lemmas: ['kom'], gloss: 'schaal' },
            { lemmas: ['was'], gloss: 'bijenwas' },
            { lemmas: ['ziet'], gloss: 'tweede persoon enkelvoud tegenwoordige tijd van zien' },
            { lemmas: ['hebt'], gloss: 'tweede persoon enkelvoud tegenwoordige tijd van hebben' },
        ]);
        expect(
            await dictionary.analyze(['kunt', 'terugkeert'], {
                language: 'nl',
                dictionaries: ['nl-en', 'nl-nl'],
            })
        ).toEqual([
            { lemmas: ['kunnen'], gloss: 'can, to be able to' },
            { lemmas: ['terugkeren'], gloss: 'to return' },
        ]);
    });

    it('treats redirect-only loops and dangling targets as a miss', async () => {
        const dictionary = await importBoth();
        expect(await click(dictionary, 'Heen en weer.', 'Heen')).toEqual({ kind: 'miss', word: 'Heen' });
        expect(await click(dictionary, 'Mijn zus.', 'zus')).toEqual({ kind: 'miss', word: 'zus' });
    });

    it('ranks the lowercase form first at the start of a line only', async () => {
        const dictionary = await importBoth();
        expect(summary(await click(dictionary, 'Ga je mee?', 'Ga'))).toEqual([
            { form: 'ga', lemmas: ['gaan'], senses: ['nl-nl:gaan<ga', 'nl-en:gaan<ga'] },
            { form: 'Ga', lemmas: ['Ga'], senses: ['nl-nl:Ga'] },
        ]);
        expect(forms(await click(dictionary, 'Hallo,\nJa, dat klopt.', 'Ja'))).toEqual(['ja', 'Ja']);
        expect(forms(await click(dictionary, 'Zij heet Ja.', 'Ja'))).toEqual(['Ja', 'ja']);
        expect(summary(await click(dictionary, 'Het is goed.', 'Het'))).toEqual([
            { form: 'het', lemmas: ['het'], senses: ['nl-nl:het'] },
        ]);
    });

    it('keeps a leading apostrophe and reads ’ as an apostrophe', async () => {
        const dictionary = await importBoth();
        const cue = "Ik werk 's avonds.";
        const result = await click(dictionary, cue, "'s");
        expect(forms(result)).toEqual(["'s avonds", "'s"]);
        expect(result.kind === 'found' && result.candidates[0].span).toEqual({ start: 8, end: 17 });
        expect(forms(await click(dictionary, "Ik heb 'n idee.", "'n"))).toEqual(["'n"]);
        expect(forms(await click(dictionary, 'Het is z’n schuld.', 'z’n'))).toEqual(["z'n"]);
    });

    it('offers a verb split around other words first, pairing the click with the last word of its clause', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('opzoeken', ['raadplegen']),
                    row('zoek op', [to('opzoeken')]),
                    row('zoek', [to('zoeken')]),
                    row('zoeken', ['proberen te vinden']),
                    row('ga op', [to('opgaan')]),
                    row('opgaan', ['omhoog gaan']),
                    row('ga', ['gaan']),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const best = result.candidates[result.bestMatches![0].candidate];
            return { forms: forms(result), best: best.form, known: best.lemmas, span: best.span };
        };
        expect(await top('Ik zoek het woord op.', 'zoek')).toEqual({
            forms: ['zoek op', 'zoek'],
            best: 'zoek op',
            known: ['opzoeken'],
            span: { start: 3, end: 7 },
        });
        expect(await top('Zoek het op!', 'Zoek')).toMatchObject({ best: 'zoek op', known: ['opzoeken'] });
        expect(await top('Ik zoek op.', 'zoek')).toMatchObject({ best: 'zoek op', span: { start: 3, end: 10 } });
        // Not at the clause end: `op` is a preposition here.
        expect(await top('Ik ga op vakantie.', 'ga')).toMatchObject({ forms: ['ga', 'ga op'], best: 'ga' });
        expect(await top('Ik zoek het, op zolder.', 'zoek')).toMatchObject({ forms: ['zoek'] });
    });

    it('offers a separable verb split by te first, joining the particle before te to the clicked infinitive', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('laden', ['uitnodigen']),
                    row('opladen', ['van stroom voorzien']),
                    row('leggen', ['neerzetten']),
                    row('uitleggen', ['verklaren']),
                    row('slapen', ['rusten']),
                    row('gaan', ['zich bewegen']),
                    row('omgaan', ['omgang hebben']),
                    row('lopen', ['stappen']),
                    row('doen', ['handelen']),
                    row('dichtdoen', ['sluiten']),
                    row('nemen', ['pakken']),
                    row('meenemen', ['in overweging nemen', 'met je koffer dragen']),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const best = result.candidates[result.bestMatches![0].candidate];
            return { forms: forms(result), best: best.form, span: best.span };
        };
        const unibeam = 'Uw energieniveau is onvoldoende om de Unibeam op te laden.';
        expect(await top(unibeam, 'laden')).toEqual({
            forms: ['opladen', 'laden'],
            best: 'opladen',
            span: { start: unibeam.indexOf('op te laden'), end: unibeam.indexOf('op te laden') + 11 },
        });
        expect(await top('Kun je het uit te leggen?', 'leggen')).toMatchObject({ best: 'uitleggen' });
        expect(await top('Ik probeer te slapen.', 'slapen')).toMatchObject({ forms: ['slapen'] });
        // `om … te` is the purpose construction, not the particle of omgaan.
        expect(await top('Het is tijd om te gaan.', 'gaan')).toMatchObject({ forms: ['gaan'] });
        // A particle with no compound entry falls back to the bare verb, and punctuation breaks the split.
        expect(await top('Hij begint weg te lopen.', 'lopen')).toMatchObject({ forms: ['lopen'] });
        expect(await top('Iets op, te laden.', 'laden')).toMatchObject({ forms: ['laden'] });
        expect(await top('Ze vroeg de deur dicht te doen.', 'doen')).toMatchObject({ best: 'dichtdoen' });
        // `nemen` inside the span doesn't vote for the sense that mentions it; `koffer` picks the other.
        const result = await click(dictionary, 'Vergeet je koffer niet mee te nemen.', 'nemen', ['nl-nl']);
        expect(result.kind === 'found' && result.bestMatches).toEqual([{ candidate: 0, sense: 1 }]);
    });

    it('stops clause-end splits at conjunctions and skips determiner-preceded nouns', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('aankijken', ['naar iemand kijken']),
                    row('keek aan', [to('aankijken')]),
                    row('keek', [to('kijken')]),
                    row('kijken', ['zien']),
                    row('aandoen', ['inschakelen']),
                    row('doe aan', [to('aandoen')]),
                    row('doe', [to('doen')]),
                    row('doen', ['handelen']),
                    row('aanlichten', ['verlichten']),
                    row('licht aan', [to('aanlichten')]),
                    row('licht', ['lamp']),
                    row('opwassen', ['schoonwassen']),
                    row('was op', [to('opwassen')]),
                    row('was', ['wasgoed']),
                    row('meegaan', ['samen gaan']),
                    row('ga mee', [to('meegaan')]),
                    row('ga', [to('gaan')]),
                    row('gaan', ['zich bewegen']),
                    row('opzoeken', ['raadplegen']),
                    row('zoek op', [to('opzoeken')]),
                    row('zoek', [to('zoeken')]),
                    row('zoeken', ['proberen te vinden']),
                    row('doorkomen', ['passeren']),
                    row('kom door', [to('doorkomen')]),
                    row('aankomen', ['arriveren']),
                    row('komt aan', [to('aankomen')]),
                    row('kom', [to('komen')]),
                    row('komt', [to('komen')]),
                    row('komen', ['naderen']),
                    row('meenemen', ['bij zich nemen']),
                    row('neem mee', [to('meenemen')]),
                    row('neem', [to('nemen')]),
                    row('nemen', ['pakken']),
                    row('uitspringen', ['opvallen']),
                    row('springt uit', [to('uitspringen')]),
                    row('springt', [to('springen')]),
                    row('springen', ['zich afzetten']),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const best = result.candidates[result.bestMatches![0].candidate];
            return { forms: forms(result), best: best.form, known: best.lemmas };
        };
        // Clause break words stop the forward scan before the next clause.
        expect(await top('Hij keek haar aan en lachte.', 'keek')).toEqual({
            forms: ['keek aan', 'keek'],
            best: 'keek aan',
            known: ['aankijken'],
        });
        expect(await top('Ik zoek het woord op maar zij wacht.', 'zoek')).toMatchObject({
            best: 'zoek op',
            known: ['opzoeken'],
        });
        // Without a new subject after it, `maar` is the particle of `Kom maar door`.
        expect(await top('Kom maar door.', 'Kom')).toMatchObject({ best: 'kom door', known: ['doorkomen'] });
        // Real split verbs remain unaffected.
        expect(await top('Ik zoek het woord op.', 'zoek')).toMatchObject({ best: 'zoek op', known: ['opzoeken'] });
        expect(await top('Ga je mee?', 'Ga')).toMatchObject({ best: 'ga mee', known: ['meegaan'] });
        expect(await top('Doe het licht in de kamer aan.', 'Doe')).toMatchObject({
            best: 'doe aan',
            known: ['aandoen'],
        });
        // Determiner directly before or one word before the clicked noun suppresses clause-end splitForms.
        expect(await top('Doe het licht in de kamer aan.', 'licht')).toEqual({
            forms: ['licht'],
            best: 'licht',
            known: ['licht'],
        });
        expect(await top('Ik hang de schone was buiten op.', 'was')).toEqual({
            forms: ['was'],
            best: 'was',
            known: ['was'],
        });
        expect(await top('Zet zo’n licht in de kamer aan.', 'licht')).toEqual({
            forms: ['licht'],
            best: 'licht',
            known: ['licht'],
        });
        // A clause-initial het/die is the subject, unless the finite verb follows the next word.
        expect(await top('Het komt vandaag aan.', 'komt')).toMatchObject({ best: 'komt aan', known: ['aankomen'] });
        expect(await top('Het komt vandaag aan.', 'aan')).toMatchObject({ best: 'komt aan', known: ['aankomen'] });
        expect(await top('Die neem jij gewoon mee.', 'neem')).toMatchObject({ best: 'neem mee', known: ['meenemen'] });
        expect(await top('Het licht gaat aan.', 'licht')).toMatchObject({ forms: ['licht'], best: 'licht' });
        // Only an inflected adjective carries the article across a word: `het begin` is no `de schone was`.
        expect(await top('Vanaf het begin springt er een uit.', 'springt')).toMatchObject({
            best: 'springt uit',
            known: ['uitspringen'],
        });
    });

    it('joins separable verbs split by helper verbs, handles expanded particles, and guards stranded prepositions', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('aandoen', ['inschakelen']),
                    row('doen', ['handelen']),
                    row('opzoeken', ['raadplegen']),
                    row('zoeken', ['proberen te vinden']),
                    row('oppakken', ['optillen']),
                    row('opgepakt', [to('oppakken')]),
                    row('gepakt', [to('pakken')]),
                    row('pakken', ['grijpen']),
                    row('opwachten', ['wachten op iemand']),
                    row('opgewacht', [to('opwachten')]),
                    row('gewacht', [to('wachten')]),
                    row('wachten', ['blijven tot iets komt']),
                    row('opladen', ['van stroom voorzien']),
                    row('laden', ['vullen']),
                    row('plaatsvinden', ['gebeuren']),
                    row('vinden', ['aantreffen']),
                    row('schoonmaken', ['reinigen']),
                    row('maken', ['vervaardigen']),
                    row('goedkeuren', ['akkoord bevinden']),
                    row('keuren', ['beoordelen']),
                    row('ingaan', ['reageren']),
                    row('gaan', ['zich bewegen']),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const best = result.candidates[result.bestMatches![0].candidate];
            return { forms: forms(result), best: best.form, known: best.lemmas, span: best.span };
        };
        // 1 helper verb between particle and verb.
        const oneHelper = 'Ik denk dat hij het licht aan wil doen.';
        expect(await top(oneHelper, 'doen')).toEqual({
            forms: ['aandoen', 'doen'],
            best: 'aandoen',
            known: ['aandoen'],
            span: { start: oneHelper.indexOf('aan wil doen'), end: oneHelper.indexOf('aan wil doen') + 12 },
        });
        const participle = 'Ze zei dat hij het op heeft gepakt.';
        expect(await top(participle, 'gepakt')).toEqual({
            forms: ['opgepakt', 'gepakt'],
            best: 'opgepakt',
            known: ['oppakken'],
            span: { start: participle.indexOf('op heeft gepakt'), end: participle.indexOf('op heeft gepakt') + 15 },
        });
        // 2 helper verbs between particle and verb.
        const twoHelpers = 'Ik denk dat hij het op zou moeten zoeken.';
        expect(await top(twoHelpers, 'zoeken')).toEqual({
            forms: ['opzoeken', 'zoeken'],
            best: 'opzoeken',
            known: ['opzoeken'],
            span: {
                start: twoHelpers.indexOf('op zou moeten zoeken'),
                end: twoHelpers.indexOf('op zou moeten zoeken') + 20,
            },
        });
        // Expanded particles work; excluded `goed` does not join.
        expect(await top('Dat begint plaats te vinden.', 'vinden')).toMatchObject({ best: 'plaatsvinden' });
        expect(await top('Ze wilde het huis schoon gaan maken.', 'maken')).toMatchObject({ best: 'schoonmaken' });
        expect(await top('Ze proberen het goed te keuren.', 'keuren')).toMatchObject({
            forms: ['keuren'],
            best: 'keuren',
        });
        // Only the clause-final verb joins: here `in` belongs to verdiepen.
        expect(await top('En me in moet gaan verdiepen.', 'gaan')).toMatchObject({ forms: ['gaan'], best: 'gaan' });
        // Punctuation breaks helper-verb joins.
        expect(await top('Dat hij het op, wil laden.', 'laden')).toMatchObject({ forms: ['laden'], best: 'laden' });
        // Stranded prepositions with waar/daar/hier/er in the same clause suppress both helper-verb and te joins.
        expect(await top('De bus waar ik op heb gewacht.', 'gewacht')).toEqual({
            forms: ['gewacht'],
            best: 'gewacht',
            known: ['wachten'],
            span: { start: 22, end: 29 },
        });
        expect(await top('Daar is niets aan te doen.', 'doen')).toMatchObject({
            forms: ['doen'],
            best: 'doen',
        });
        // A pronominal adverb in an earlier clause (separated by a clause-break word) does not suppress the join.
        expect(await top('Ik was er al en probeer het op te laden.', 'laden')).toMatchObject({
            forms: ['opladen', 'laden'],
            best: 'opladen',
        });
    });

    it('matches mid-clause separable particles and looks back from a clicked particle to its verb', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('afspreken', ['een afspraak maken']),
                    row('spraken af', [to('afspreken')]),
                    row('spraken', [to('spreken')]),
                    row('spreken', ['praten']),
                    row('af', ['klaar']),
                    row('oppassen', ['voorzichtig zijn']),
                    row('pas op', [to('oppassen')]),
                    row('pas', [to('passen')]),
                    row('passen', ['geschikt zijn']),
                    row('opkomen', ['verdedigen']),
                    row('komt op', [to('opkomen')]),
                    row('komt', [to('komen')]),
                    row('komen', ['arriveren']),
                    row('aanzetten', ['inschakelen']),
                    row('zette aan', [to('aanzetten')]),
                    row('zette', [to('zetten')]),
                    row('zetten', ['plaatsen']),
                    row('opzoeken', ['raadplegen']),
                    row('zoek op', [to('opzoeken')]),
                    row('zoek', [to('zoeken')]),
                    row('zoeken', ['proberen te vinden']),
                    row('op', ['boven']),
                    row('opgaan', ['omhoog gaan']),
                    row('ga op', [to('opgaan')]),
                    row('ga', [to('gaan')]),
                    row('gaan', ['zich verplaatsen']),
                    row('doorlopen', ['verder lopen']),
                    row('loopt door', [to('doorlopen')]),
                    row('loopt', [to('lopen')]),
                    row('lopen', ['stappen']),
                    row('nagaan', ['controleren']),
                    row('ging na', [to('nagaan')]),
                    row('ging', [to('gaan')]),
                    row('op zoek', ['bezig met zoeken']),
                    row('aan de hand', ['aan het gebeuren']),
                    row('aan', ['vast']),
                    row('is aan', [to('aanzijn')]),
                    row('aanzijn', ['bestaan']),
                    row('samengaan', ['passen']),
                    row('gaan samen', [to('samengaan')]),
                    row('meekunnen', ['mee kunnen gaan']),
                    row('kon mee', [to('meekunnen')]),
                    row('kon', [to('kunnen')]),
                    row('kunnen', ['in staat zijn']),
                    row('voorhebben', ['van plan zijn']),
                    row('heb voor', [to('voorhebben')]),
                    row('voor', ['vóór']),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const best = result.candidates[result.bestMatches![0].candidate];
            return { forms: forms(result), best: best.form, known: best.lemmas, span: best.span };
        };
        // Mid-clause non-preposition particle.
        const spraken = 'Ze spraken af om acht uur.';
        expect(await top(spraken, 'spraken')).toEqual({
            forms: ['spraken af', 'spraken'],
            best: 'spraken af',
            known: ['afspreken'],
            span: { start: spraken.indexOf('spraken af'), end: spraken.indexOf('spraken af') + 10 },
        });
        // Mid-clause preposition particle followed by another preposition.
        const pas = 'Pas op voor de hond.';
        expect(await top(pas, 'Pas')).toEqual({
            forms: ['pas op', 'pas'],
            best: 'pas op',
            known: ['oppassen'],
            span: { start: 0, end: 6 },
        });
        const fabriek = 'Deze vrouw komt op voor de fabriek.';
        expect(await top(fabriek, 'komt')).toEqual({
            forms: ['komt op', 'komt'],
            best: 'komt op',
            known: ['opkomen'],
            span: { start: fabriek.indexOf('komt op'), end: fabriek.indexOf('komt op') + 7 },
        });
        const keuken = 'Zij zette het licht aan in de keuken.';
        expect(await top(keuken, 'zette')).toEqual({
            forms: ['zette aan', 'zette'],
            best: 'zette aan',
            known: ['aanzetten'],
            span: { start: keuken.indexOf('zette'), end: keuken.indexOf('zette') + 5 },
        });
        // Particle-click lookback finds the finite verb in the same clause.
        const opzoeken = 'Ik zoek het woord op.';
        expect(await top(opzoeken, 'op')).toEqual({
            forms: ['zoek op', 'op'],
            best: 'zoek op',
            known: ['opzoeken'],
            span: { start: opzoeken.indexOf('op'), end: opzoeken.indexOf('op') + 2 },
        });
        expect(await top(pas, 'op')).toEqual({
            forms: ['pas op', 'op'],
            best: 'pas op',
            known: ['oppassen'],
            span: { start: 0, end: 6 },
        });
        // Negatives: preposition followed by a noun/determiner/pronoun stays a preposition, not a mid-clause split.
        expect(await top('Ik ga op vakantie.', 'ga')).toMatchObject({ forms: ['ga', 'ga op'], best: 'ga' });
        expect(await top('Hij loopt door de stad.', 'loopt')).toMatchObject({
            forms: ['loopt', 'loopt door'],
            best: 'loopt',
        });
        expect(await top('Ik ging na wat er was.', 'ging')).toMatchObject({
            forms: ['ging', 'ging na'],
            best: 'ging',
        });
        // A mid-clause particle joins only before a preposition, and never after a stranding `daar`.
        expect(await top('Dan gaan we samen koeien melken.', 'gaan')).toMatchObject({ best: 'gaan' });
        expect(await top('Dan gaan we samen koeien melken.', 'samen')).toEqual({ kind: 'miss', word: 'samen' });
        expect(await top('Kon je daar een beetje mee omgaan?', 'Kon')).toMatchObject({ best: 'kon' });
        expect(await top('Ik heb daar geen tijd voor.', 'voor')).toMatchObject({ forms: ['voor'], best: 'voor' });
        // Clicking a preposition inside an idiom does not trigger particle lookback.
        expect(await top('Ik ben op zoek naar haar.', 'op')).toMatchObject({
            forms: ['op zoek', 'op'],
            best: 'op zoek',
        });
        expect(await top('Wat is er aan de hand?', 'aan')).toMatchObject({
            forms: ['aan de hand', 'aan'],
            best: 'aan de hand',
        });
    });

    it('preserves exact phrases, coordinated objects, postpositions, and preposition nouns', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('dicht bij', ['vlakbij']),
                    row('dicht', ['gesloten']),
                    row('dichtzitten', ['gesloten zijn']),
                    row('zit dicht', [to('dichtzitten')]),
                    row('samengaan', ['passen']),
                    row('ga samen', [to('samengaan')]),
                    row('ga', [to('gaan')]),
                    row('gaan', ['zich bewegen']),
                    row('oplopen', ['stijgen']),
                    row('lopen', ['wandelen']),
                    row('rode bieten', [to('rode biet')]),
                    row('rode biet', ['wortelgewas']),
                    row('rode', ['roodkleurig']),
                    row('ophalen', ['afhalen']),
                    row('haal op', [to('ophalen')]),
                    row('haal', ['kras']),
                    row('was', ['bijenwas'], 'n masc'),
                    row('was', [to('zijn')]),
                    row('zijn', ['bestaan'], 'v'),
                    row('wil', ['bereidheid'], 'n masc'),
                    row('wil', [to('willen')]),
                    row('willen', ['wensen'], 'v'),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const best = result.candidates[candidate];
            return { form: best.form, headword: best.senses[sense].headword };
        };
        expect(await top('Het zit heel dicht bij elkaar.', 'dicht')).toEqual({
            form: 'dicht bij',
            headword: 'dicht bij',
        });
        expect(await top('Ik ga samen met mijn broer naar huis.', 'ga')).toEqual({ form: 'ga', headword: 'gaan' });
        expect(await top('Je had allang die kant op moeten lopen.', 'lopen')).toEqual({
            form: 'lopen',
            headword: 'lopen',
        });
        expect(await top('Dat zijn rode bieten.', 'rode')).toEqual({
            form: 'rode bieten',
            headword: 'rode biet',
        });
        expect(await top('Ik haal Jan en Piet op.', 'haal')).toEqual({ form: 'haal op', headword: 'ophalen' });
        expect(await top('Deze kaars is van was.', 'was')).toEqual({ form: 'was', headword: 'was' });
        expect(await top('Een kwestie van wil.', 'wil')).toEqual({ form: 'wil', headword: 'wil' });
    });

    it('abstains on unpunctuated PP cue edges and handles adj_pre_verb, te_cluster, and double om', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('inwonen', ['bij iemand wonen'], 'v'),
                    row('woont in', [to('inwonen')]),
                    row('woont', [to('wonen')]),
                    row('wonen', ['verblijven'], 'v'),
                    row('in', ['binnenin'], 'prep'),
                    row('weglopen', ['vertrekken'], 'v'),
                    row('liep weg', [to('weglopen')]),
                    row('liep', [to('lopen')]),
                    row('lopen', ['stappen'], 'v'),
                    row('weg', ['pad'], 'n'),
                    row('wegkomen', ['ontsnappen'], 'v'),
                    row('komen', ['arriveren'], 'v'),
                    row('kwam', [to('komen')]),
                    row('tegemoetkomen', ['helpen'], 'v'),
                    row('tegemoetkwam', [
                        'singular dependent-clause past indicative of tegemoetkomen',
                        to('tegemoetkomen'),
                    ]),
                    row('tegemoet', ['in de richting van'], 'adv'),
                    row('bekendstaan', ['gekend zijn'], 'v'),
                    row('bekendstaat', [to('bekendstaan')]),
                    row('staat', ['land'], 'n'),
                    row('staat', [to('staan')]),
                    row('staan', ['rechtop zijn'], 'v'),
                    row('bekend', ['gekend'], 'adj'),
                    row('vollopen', ['vol raken'], 'v'),
                    row('vol', ['gevuld'], 'adj'),
                    row('opladen', ['van stroom voorzien'], 'v'),
                    row('laden', ['vullen'], 'v'),
                    row('kunnen', ['in staat zijn'], 'v'),
                    row('opkunnen', ['op kunnen eten'], 'v'),
                    row('opletten', ['aandachtig zijn'], 'v'),
                    row('letten', ['acht slaan'], 'v'),
                    row('zit', [to('zitten')]),
                    row('zitten', ['gezeten zijn'], 'v'),
                    row('omkijken', ['achteruit kijken'], 'v'),
                    row('kijken', ['zien'], 'v'),
                    row('om te', ['ten einde'], 'ptcl'),
                    row('om', ['rond'], 'prep'),
                    row('overeenkomen', ['afspreken'], 'v'),
                    row('overeengekomen', [to('overeenkomen')]),
                    row('gekomen', [to('komen')]),
                    row('overeen', ['gelijk'], 'adv'),
                ],
            })
        );
        const topAt = async (cue: string, word: string, fromIndex = 0) => {
            const start = cue.indexOf(word, fromIndex);
            const result = await dictionary.lookup({
                language: 'nl',
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
            });
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const best = result.candidates[candidate];
            return { form: best.form, headword: best.senses[sense].headword };
        };
        // Unpunctuated PP-capable preposition at cue edge abstains (both clicks), while non-prep particle stays eligible.
        expect(await topAt('David woont in', 'woont')).toEqual({ form: 'woont', headword: 'wonen' });
        expect(await topAt('David woont in', 'in')).toEqual({ form: 'in', headword: 'in' });
        expect(await topAt('David woont in.', 'woont')).toEqual({ form: 'woont in', headword: 'inwonen' });
        expect(await topAt('Hij liep weg', 'liep')).toEqual({ form: 'liep weg', headword: 'weglopen' });

        // Subordinate-clause adjacent pre-verb (`adj_pre_verb`), symmetric on both endpoints.
        expect(await topAt('omdat hij niet tegemoet kwam aan de eis.', 'kwam')).toEqual({
            form: 'tegemoetkwam',
            headword: 'tegemoetkomen',
        });
        expect(await topAt('omdat hij niet tegemoet kwam aan de eis.', 'tegemoet')).toEqual({
            form: 'tegemoetkwam',
            headword: 'tegemoetkomen',
        });
        expect(await topAt('dat bekend staat onder die naam.', 'staat')).toEqual({
            form: 'bekendstaat',
            headword: 'bekendstaan',
        });
        expect(await topAt('dat bekend staat onder die naam.', 'bekend')).toEqual({
            form: 'bekendstaat',
            headword: 'bekendstaan',
        });
        expect(await topAt('hij liet de honken vol lopen.', 'vol')).toEqual({
            form: 'vollopen',
            headword: 'vollopen',
        });
        // Determiner before a noun particle guards `de weg komen` from becoming `wegkomen`.
        expect(await topAt('op de weg komen.', 'komen')).toEqual({ form: 'komen', headword: 'komen' });

        // `te_cluster` (`op te kunnen laden`, `op zit te letten`), symmetric and without grabbing `opkunnen`.
        expect(await topAt('om hem op te kunnen laden.', 'laden')).toEqual({ form: 'opladen', headword: 'opladen' });
        expect(await topAt('om hem op te kunnen laden.', 'op')).toEqual({ form: 'opladen', headword: 'opladen' });
        expect(await topAt('om hem op te kunnen laden.', 'kunnen')).toEqual({ form: 'kunnen', headword: 'kunnen' });
        expect(await topAt('omdat hij goed op zit te letten.', 'letten')).toEqual({
            form: 'opletten',
            headword: 'opletten',
        });
        expect(await topAt('omdat hij goed op zit te letten.', 'op')).toEqual({
            form: 'opletten',
            headword: 'opletten',
        });

        // Double `om om te <verb>` resolves on both `kijken` and the second `om`, never on single `om te`.
        const doubleOm = 'Hij had nog even tijd om om te kijken.';
        const secondOm = doubleOm.indexOf('om', doubleOm.indexOf('om') + 2);
        expect(await topAt(doubleOm, 'kijken')).toEqual({ form: 'omkijken', headword: 'omkijken' });
        expect(await topAt(doubleOm, 'om', secondOm)).toEqual({ form: 'omkijken', headword: 'omkijken' });
        expect(await topAt('Hij had tijd om te kijken.', 'kijken')).toEqual({ form: 'kijken', headword: 'kijken' });

        // Extraposed helper cluster followed by `dat` clause (`Overeen werd gekomen dat ...`).
        expect(await topAt('Overeen werd gekomen dat iedereen meedoet.', 'gekomen')).toEqual({
            form: 'overeengekomen',
            headword: 'overeenkomen',
        });
        expect(await topAt('Overeen werd gekomen dat iedereen meedoet.', 'Overeen')).toEqual({
            form: 'overeengekomen',
            headword: 'overeenkomen',
        });
    });

    it('guards circumpositions, preposition noun-particles, pronominal er, interrogatives, waar, second clauses, and bare adjectives', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('toedoen', ['sluiten'], 'v'),
                    row('toegedaan', [to('toedoen')]),
                    row('gedaan', [to('doen')]),
                    row('doen', ['handelen'], 'v'),
                    row('toe', ['dicht'], 'adv'),
                    row('aangaan', ['beginnen'], 'v'),
                    row('gaan aan', [to('aangaan')]),
                    row('gaan', ['zich verplaatsen'], 'v'),
                    row('aan', ['vast'], 'prep'),
                    row('voorzijn', ['eerder zijn'], 'v'),
                    row('ben voor', [to('voorzijn')]),
                    row('is voor', [to('voorzijn')]),
                    row('ben', [to('zijn')]),
                    row('is', [to('zijn')]),
                    row('zijn', ['bestaan'], 'v'),
                    row('voor', ['vóór'], 'prep'),
                    row('bijstaan', ['helpen'], 'v'),
                    row('staat bij', [to('bijstaan')]),
                    row('staat', [to('staan')]),
                    row('staan', ['rechtop zijn'], 'v'),
                    row('uitzien', ['eruitzien'], 'v'),
                    row('ziet uit', [to('uitzien')]),
                    row('ziet', [to('zien')]),
                    row('zien', ['waarnemen'], 'v'),
                    row('uitspringen', ['opvallen'], 'v'),
                    row('springt uit', [to('uitspringen')]),
                    row('springt', [to('springen')]),
                    row('springen', ['huppen'], 'v'),
                    row('afknappen', ['interesse verliezen'], 'v'),
                    row('knap af', [to('afknappen')]),
                    row('knap', ['mooi'], 'adj'),
                    row('knap', [to('knappen')]),
                    row('knappen', ['barsten'], 'v'),
                    row('plaatshebben', ['gebeuren'], 'v'),
                    row('heb plaats', [to('plaatshebben')]),
                    row('heb', [to('hebben')]),
                    row('hebben', ['bezitten'], 'v'),
                    row('overgaan', ['voortzetten'], 'v'),
                    row('gaat over', [to('overgaan')]),
                    row('gaat', [to('gaan')]),
                    row('over', ['boven'], 'prep'),
                    row('opmerken', ['zien'], 'v'),
                    row('merkte op', [to('opmerken')]),
                    row('merkte', [to('merken')]),
                    row('merken', ['bemerken'], 'v'),
                    row('terughebben', ['weer hebben'], 'v'),
                    row('had terug', [to('terughebben')]),
                    row('had', [to('hebben')]),
                    row('overhebben', ['overhouden'], 'v'),
                    row('heb over', [to('overhebben')]),
                    row('weghalen', ['verwijderen'], 'v'),
                    row('toehalen', ['dichthalen'], 'v'),
                    row('halen toe', [to('toehalen')]),
                    row('halen', ['pakken'], 'v'),
                    row('toevoegen', ['erbij doen'], 'v'),
                    row('voegen toe', [to('toevoegen')]),
                    row('voegen', ['samenbrengen'], 'v'),
                    row('opeten', ['helemaal eten'], 'v'),
                    row('eet op', [to('opeten')]),
                    row('eet', [to('eten')]),
                    row('eten', ['voedsel innemen'], 'v'),
                    row('het', ['lidwoord'], 'art'),
                    row('het', [to('hebben')]),
                    row('aandikken', ['overdrijven'], 'v'),
                    row('dik aan', [to('aandikken')]),
                    row('dik', ['breed'], 'adj'),
                    row('dik', [to('dikken')]),
                    row('dikken', ['dikker worden'], 'v'),
                    row('indrukken', ['duwen'], 'v'),
                    row('druk in', [to('indrukken')]),
                    row('druk', ['bezig'], 'adj'),
                    row('druk', [to('drukken')]),
                    row('drukken', ['persen'], 'v'),
                ],
            })
        );
        const top = async (cue: string, word: string, fromIndex = 0) => {
            const start = cue.indexOf(word, fromIndex);
            if (start < 0) throw new Error(`${word} is not in ${cue}`);
            const result = await dictionary.lookup({
                language: 'nl',
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
            });
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const best = result.candidates[candidate];
            return { form: best.form, headword: best.senses[sense].headword };
        };

        // Circumpositions: `tot … toe` (including cluster/adj_pre_verb) and `achter … aan`.
        expect(await top('wat hebben jullie tot nu toe gedaan dit weekend', 'gedaan')).toEqual({
            form: 'gedaan',
            headword: 'doen',
        });
        expect(await top('wat hebben jullie tot nu toe gedaan dit weekend', 'toe')).toEqual({
            form: 'toe',
            headword: 'toe',
        });
        const achterAan = 'Ja, maar ze gaan achter Dycke aan, niet achter mij.';
        expect(await top(achterAan, 'gaan')).toEqual({ form: 'gaan', headword: 'gaan' });
        expect(await top(achterAan, 'aan', achterAan.indexOf('Dycke'))).toEqual({
            form: 'aan',
            headword: 'aan',
        });

        // Preposition before noun-particle (`in plaats`).
        expect(await top('dat ik mijn pizza heb gedeeld in plaats', 'heb')).toEqual({
            form: 'heb',
            headword: 'hebben',
        });

        // Non-existential `er` stranding vs existential `er`, `er … uitzien`, and absorbed closer preposition.
        expect(await top('Oké, ben je er klaar voor?', 'ben')).toEqual({ form: 'ben', headword: 'zijn' });
        expect(await top('Oké, ben je er klaar voor?', 'voor')).toEqual({ form: 'voor', headword: 'voor' });
        expect(await top('En de vertaling staat er steeds bij.', 'staat')).toEqual({
            form: 'staat',
            headword: 'staan',
        });
        expect(await top('staat er steeds bij.', 'staat')).toEqual({ form: 'staat', headword: 'staan' });
        expect(await top('Het ziet er goed uit.', 'ziet')).toEqual({ form: 'ziet uit', headword: 'uitzien' });
        expect(await top('Vanaf het begin springt er een logee uit.', 'springt')).toEqual({
            form: 'springt uit',
            headword: 'uitspringen',
        });
        expect(await top('Ik knap er echt op af.', 'knap')).toEqual({ form: 'knap af', headword: 'afknappen' });

        // Preposition before interrogative (`voor wanneer`, `over hoe`) vs non-clausal particle (`op hoe`).
        expect(await top('is dat nog mogelijk Ja zeker voor wanneer', 'is')).toEqual({ form: 'is', headword: 'zijn' });
        expect(await top('In deze video gaat het niet over hoe je het doet.', 'gaat')).toEqual({
            form: 'gaat',
            headword: 'gaan',
        });
        expect(await top('Hij merkte toen op hoe het werkt.', 'merkte')).toEqual({
            form: 'merkte op',
            headword: 'opmerken',
        });

        // Relative `waar` clause boundary without losing `waar` stranding.
        expect(await top("had je toen video's waar je op terug", 'had')).toEqual({
            form: 'had',
            headword: 'hebben',
        });
        expect(await top('waar heb je het over?', 'heb')).toEqual({ form: 'heb', headword: 'hebben' });

        // Unpunctuated second finite clause (`we voegen`) blocks bridging without blocking `eet je het op`.
        expect(await top('door een en weg te halen we voegen een paar toe', 'toe')).toEqual({
            form: 'voegen toe',
            headword: 'toevoegen',
        });
        expect(await top('door een en weg te halen we voegen een paar toe', 'halen')).toEqual({
            form: 'weghalen',
            headword: 'weghalen',
        });
        expect(await top('En dan eet je het op?', 'eet')).toEqual({ form: 'eet op', headword: 'opeten' });

        // Verbless adjacent adjective fragment (`Nog steeds dik aan`) vs clause-initial imperative (`druk die in`).
        expect(await top('Nog steeds dik aan, absoluut.', 'dik')).toEqual({ form: 'dik', headword: 'dik' });
        expect(await top('knop, druk die in.', 'druk')).toEqual({ form: 'druk in', headword: 'indrukken' });
    });

    it('handles mid-clause noun/samen/tekort/waar particles, inline symbols/quotes/parentheticals, coordination, and relative die', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('deelnemen', ['meedoen'], 'v'),
                    row('namen deel', [to('deelnemen')]),
                    row('namen', [to('nemen')]),
                    row('nemen', ['pakken'], 'v'),
                    row('deel', ['stuk'], 'n'),
                    row('plaatsvinden', ['gebeuren'], 'v'),
                    row('vindt plaats', [to('plaatsvinden')]),
                    row('vindt', [to('vinden')]),
                    row('vinden', ['aantreffen'], 'v'),
                    row('plaats', ['plek'], 'n'),
                    row('kennismaken', ['elkaar leren kennen'], 'v'),
                    row('maakte kennis', [to('kennismaken')]),
                    row('maakte', [to('maken')]),
                    row('maken', ['vervaardigen'], 'v'),
                    row('kennis', ['weten'], 'n'),
                    row('tekortkomen', ['niet genoeg hebben'], 'v'),
                    row('komen tekort', [to('tekortkomen')]),
                    row('komen', ['arriveren'], 'v'),
                    row('tekort', ['gebrek'], 'n'),
                    row('samenwerken', ['gezamenlijk werken'], 'v'),
                    row('werkte samen', [to('samenwerken')]),
                    row('werkte', [to('werken')]),
                    row('werken', ['arbeid verrichten'], 'v'),
                    row('samen', ['gezamenlijk'], 'adv'),
                    row('samengaan', ['passen'], 'v'),
                    row('ga samen', [to('samengaan')]),
                    row('ga', [to('gaan')]),
                    row('gaan', ['zich verplaatsen'], 'v'),
                    row('waarmaken', ['realiseren'], 'v'),
                    row('maakte waar', [to('waarmaken')]),
                    row('waar', ['echt'], 'adj'),
                    row('waarzeggen', ['voorspellen'], 'v'),
                    row('zei waar', [to('waarzeggen')]),
                    row('zei', [to('zeggen')]),
                    row('zeggen', ['spreken'], 'v'),
                    row('aangaan', ['sluiten'], 'v'),
                    row('ging aan', [to('aangaan')]),
                    row('ging', [to('gaan')]),
                    row('aflossen', ['vervangen'], 'v'),
                    row('loste af', [to('aflossen')]),
                    row('loste', [to('lossen')]),
                    row('lossen', ['uitladen'], 'v'),
                    row('opheffen', ['beëindigen'], 'v'),
                    row('heft op', [to('opheffen')]),
                    row('heft', [to('heffen')]),
                    row('heffen', ['optillen'], 'v'),
                    row('opzeggen', ['beëindigen'], 'v'),
                    row('zei op', [to('opzeggen')]),
                    row('inwonen', ['bij iemand wonen'], 'v'),
                    row('woont in', [to('inwonen')]),
                    row('woont', [to('wonen')]),
                    row('wonen', ['verblijven'], 'v'),
                    row('in', ['binnenin'], 'prep'),
                    row('neerzetten', ['plaatsen'], 'v'),
                    row('zette neer', [to('neerzetten')]),
                    row('zette', [to('zetten')]),
                    row('zetten', ['plaatsen'], 'v'),
                    row('vooruitgaan', ['beter worden'], 'v'),
                    row('gaan vooruit', [to('vooruitgaan')]),
                    row('opleveren', ['opbrengen'], 'v'),
                    row('leverde op', [to('opleveren')]),
                    row('leverde', [to('leveren')]),
                    row('levert op', [to('opleveren')]),
                    row('levert', [to('leveren')]),
                    row('leveren', ['bezorgen'], 'v'),
                    row('uiteenvallen', ['opsplitsen'], 'v'),
                    row('valt uiteen', [to('uiteenvallen')]),
                    row('valt', [to('vallen')]),
                    row('vallen', ['neerkomen'], 'v'),
                    row('meekrijgen', ['ontvangen'], 'v'),
                    row('kregen mee', [to('meekrijgen')]),
                    row('kregen', [to('krijgen')]),
                    row('krijgen', ['ontvangen'], 'v'),
                    row('opkrijgen', ['op kunnen eten'], 'v'),
                    row('krijgen op', [to('opkrijgen')]),
                    row('opraken', ['op zijn'], 'v'),
                    row('raken op', [to('opraken')]),
                    row('raken', ['worden'], 'v'),
                    row('optreden', ['verschijnen'], 'v'),
                    row('treden op', [to('optreden')]),
                    row('treden', ['stappen'], 'v'),
                    row('loslaten', ['vrijgeven'], 'v'),
                    row('laten los', [to('loslaten')]),
                    row('laten', ['toestaan'], 'v'),
                    row('opgaan', ['stijgen'], 'v'),
                    row('gaat op', [to('opgaan')]),
                    row('gaat', [to('gaan')]),
                    row('op', ['boven'], 'prep'),
                ],
            })
        );
        const top = async (cue: string, word: string, fromIndex = 0) => {
            const start = cue.indexOf(word, fromIndex);
            if (start < 0) throw new Error(`${word} is not in ${cue}`);
            const result = await dictionary.lookup({
                language: 'nl',
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
            });
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const best = result.candidates[candidate];
            return { form: best.form, headword: best.senses[sense].headword };
        };

        // Mid-clause noun-particles (`deel`, `plaats`, `kennis`, `tekort`) and determiner/prep guards.
        const deelCue = 'Onder de kartelnaam CD&V/N-VA namen ze deel aan de verkiezingen.';
        expect(await top(deelCue, 'namen')).toEqual({ form: 'namen deel', headword: 'deelnemen' });
        expect(await top(deelCue, 'deel')).toEqual({ form: 'namen deel', headword: 'deelnemen' });
        expect(await top('Ze namen een deel aan van het bedrag.', 'namen')).toEqual({
            form: 'namen',
            headword: 'nemen',
        });

        const plaatsCue = 'Tegenwoordig vindt viskweek ook plaats in Europa.';
        expect(await top(plaatsCue, 'vindt')).toEqual({ form: 'vindt plaats', headword: 'plaatsvinden' });
        expect(await top(plaatsCue, 'plaats')).toEqual({ form: 'vindt plaats', headword: 'plaatsvinden' });
        expect(await top('Hij vindt rust in plaats van stress.', 'vindt')).toEqual({
            form: 'vindt',
            headword: 'vinden',
        });

        const kennisCue = 'Hij maakte er kennis met Fernand Khnopff.';
        expect(await top(kennisCue, 'maakte')).toEqual({ form: 'maakte kennis', headword: 'kennismaken' });
        expect(await top(kennisCue, 'kennis')).toEqual({ form: 'maakte kennis', headword: 'kennismaken' });

        const tekortCue = 'We komen wel tekort, maar het gaat beter.';
        expect(await top(tekortCue, 'komen')).toEqual({ form: 'komen tekort', headword: 'tekortkomen' });
        expect(await top(tekortCue, 'tekort')).toEqual({ form: 'komen tekort', headword: 'tekortkomen' });
        expect(await top('Ze komen door een tekort aan water in de problemen.', 'komen')).toEqual({
            form: 'komen',
            headword: 'komen',
        });

        // `samen` mid-clause only before `met` and never with `gaan`.
        const samenCue = 'Ook werkte hij onder anderen samen met Elvis.';
        expect(await top(samenCue, 'werkte')).toEqual({ form: 'werkte samen', headword: 'samenwerken' });
        expect(await top(samenCue, 'samen')).toEqual({ form: 'werkte samen', headword: 'samenwerken' });
        expect(await top('Hij werkte samen in het huis.', 'werkte')).toEqual({ form: 'werkte', headword: 'werken' });
        expect(await top('Ik ga samen met mijn broer naar huis.', 'ga')).toEqual({ form: 'ga', headword: 'gaan' });
        expect(await top('Ik ga samen met mijn broer naar huis.', 'samen')).toEqual({
            form: 'samen',
            headword: 'samen',
        });

        // `waar` only resolves to `waarmaken` (finite at clause-end punct and `waar te maken`), never other verbs.
        const waarFinite = 'Hij maakte zijn dreigement waar, dat hij zou vertrekken.';
        expect(await top(waarFinite, 'maakte')).toEqual({ form: 'maakte waar', headword: 'waarmaken' });
        expect(await top(waarFinite, 'waar')).toEqual({ form: 'maakte waar', headword: 'waarmaken' });
        const waarTe = 'Er moet veel gebeuren om onze ambities waar te maken.';
        expect(await top(waarTe, 'maken')).toEqual({ form: 'waarmaken', headword: 'waarmaken' });
        expect(await top(waarTe, 'waar')).toEqual({ form: 'waarmaken', headword: 'waarmaken' });
        expect(await top('Hij zei het waar.', 'zei')).toEqual({ form: 'zei', headword: 'zeggen' });

        // Inline symbols (`CD&V`, `5 2/3`, `40 %`), inline quoted titles, parenthetical adverbs, and `, maar ook `.
        expect(await top('Op 14 februari ging de CD&V het engagement aan, maar later niet.', 'ging')).toEqual({
            form: 'ging aan',
            headword: 'aangaan',
        });
        expect(await top('Hij loste starter Patrick na 5 2/3 innings af.', 'loste')).toEqual({
            form: 'loste af',
            headword: 'aflossen',
        });
        const quoteCue = 'Heft Octave Maus in 1893 de kunstkring « Les XX » op, hoewel Ensor protesteert.';
        expect(await top(quoteCue, 'Heft')).toEqual({ form: 'heft op', headword: 'opheffen' });
        expect(await top(quoteCue, 'op')).toEqual({ form: 'heft op', headword: 'opheffen' });
        expect(await top('Hij woont in « Bohlwinkel ».', 'woont')).toEqual({ form: 'woont', headword: 'wonen' });
        expect(await top('Hij zei "Kom op" tegen haar.', 'zei')).toEqual({ form: 'zei', headword: 'zeggen' });
        expect(await top('Min de Zille zette, omgekeerd, dezelfde prestaties neer.', 'zette')).toEqual({
            form: 'zette neer',
            headword: 'neerzetten',
        });
        expect(await top('gaan we naar links, rechts, recht vooruit.', 'gaan')).toEqual({
            form: 'gaan',
            headword: 'gaan',
        });
        expect(
            await top('De tweede helft leverde de meest vreemde, maar ook spectaculaire acties op.', 'leverde')
        ).toEqual({
            form: 'leverde op',
            headword: 'opleveren',
        });

        // Generalized `isCoordinatedEn` and clausal relative `die`.
        const uiteenCue = 'De groep valt sociologisch en demografisch uiteen in vier grote groepen:';
        expect(await top(uiteenCue, 'valt')).toEqual({ form: 'valt uiteen', headword: 'uiteenvallen' });
        expect(await top(uiteenCue, 'uiteen')).toEqual({ form: 'valt uiteen', headword: 'uiteenvallen' });
        const suskeCue = 'In de tweede plaats kregen Suske en Wiske een eigen volksaard mee.';
        expect(await top(suskeCue, 'kregen')).toEqual({ form: 'kregen mee', headword: 'meekrijgen' });
        expect(await top(suskeCue, 'mee')).toEqual({ form: 'kregen mee', headword: 'meekrijgen' });
        expect(await top('raken voedingsstoffen uitgeput en treden allerlei ziekten op.', 'op')).toEqual({
            form: 'treden op',
            headword: 'optreden',
        });
        expect(await top('krijgen in het deelwoord en op in de stam', 'krijgen')).toEqual({
            form: 'krijgen',
            headword: 'krijgen',
        });

        const visCue = 'Dit levert ongeveer 40 % van alle vis op die in dat land wordt gegeten.';
        expect(await top(visCue, 'levert')).toEqual({ form: 'levert op', headword: 'opleveren' });
        expect(await top(visCue, 'op')).toEqual({ form: 'levert op', headword: 'opleveren' });
        const losCue = 'laten we de betekenis van de woorden los die hen beschrijven.';
        expect(await top(losCue, 'laten')).toEqual({ form: 'laten los', headword: 'loslaten' });
        expect(await top(losCue, 'los')).toEqual({ form: 'laten los', headword: 'loslaten' });
        expect(await top('Hij gaat op die manier verder.', 'gaat')).toEqual({ form: 'gaat', headword: 'gaan' });
    });

    it('handles object pronouns before noun-particles, noun te-phrases, coordinated homograph verbs, afwassen, Vorfeld adverbs, and bounded probe keys', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('weggooien', ['wegdoen'], 'v'),
                    row('gooi weg', [to('weggooien')]),
                    row('gooi', [to('gooien')]),
                    row('gooi', ['worp'], 'n'),
                    row('gooien', ['werpen'], 'v'),
                    row('weg', ['pad'], 'n'),
                    row('bijleggen', ['oplossen'], 'v'),
                    row('leggen bij', [to('bijleggen')]),
                    row('leggen', ['neerleggen'], 'v'),
                    row('bij', ['insect'], 'n'),
                    row('plaatsvinden', ['gebeuren'], 'v'),
                    row('plaats', ['plek'], 'n'),
                    row('vinden', ['aantreffen'], 'v'),
                    row('opzoeken', ['raadplegen'], 'v'),
                    row('zoek op', [to('opzoeken')]),
                    row('zoek', [to('zoeken')]),
                    row('zoeken', ['proberen te vinden'], 'v'),
                    row('opbellen', ['telefoneren'], 'v'),
                    row('bel op', [to('opbellen')]),
                    row('bel', ['klokje'], 'n'),
                    row('bel', [to('bellen')]),
                    row('bellen', ['telefoneren'], 'v'),
                    row('ophalen', ['afhalen'], 'v'),
                    row('haal op', [to('ophalen')]),
                    row('haal', [to('halen')]),
                    row('halen', ['gaan pakken'], 'v'),
                    row('op', ['boven'], 'prep'),
                    row('afwassen', ['vaat schoonmaken'], 'v'),
                    row('was af', [to('afwassen')]),
                    row('was', ['bijenwas'], 'n'),
                    row('was', [to('zijn'), to('wassen')]),
                    row('zijn', ['bestaan'], 'v'),
                    row('wassen', ['reinigen'], 'v'),
                    row('af', ['klaar'], 'adv'),
                    row('binnenlopen', ['te voet binnengaan'], 'v'),
                    row('binnen', ['in huis'], 'adv'),
                    row('lopen', ['stappen'], 'v'),
                ],
            })
        );
        const top = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const best = result.candidates[candidate];
            return { form: best.form, headword: best.senses[sense].headword };
        };

        // Object pronouns before de-word noun particles keep the separable verb on both endpoints; true NPs stay nouns.
        expect(await top('Gooi dat weg!', 'Gooi')).toEqual({ form: 'gooi weg', headword: 'weggooien' });
        expect(await top('Gooi dat weg!', 'weg')).toEqual({ form: 'gooi weg', headword: 'weggooien' });
        expect(await top('Ik gooi het weg.', 'gooi')).toEqual({ form: 'gooi weg', headword: 'weggooien' });
        expect(await top('Ik gooi het weg.', 'weg')).toEqual({ form: 'gooi weg', headword: 'weggooien' });
        expect(await top('Wij leggen het bij.', 'leggen')).toEqual({ form: 'leggen bij', headword: 'bijleggen' });
        expect(await top('Wij leggen het bij.', 'bij')).toEqual({ form: 'leggen bij', headword: 'bijleggen' });
        expect(await top('Ik ken de weg.', 'weg')).toEqual({ form: 'weg', headword: 'weg' });

        // Ordinary NP before `te <verb>` stays a noun on both endpoints; bare `plaats te vinden` joins.
        expect(await top('Ik probeer de juiste plaats te vinden.', 'plaats')).toEqual({
            form: 'plaats',
            headword: 'plaats',
        });
        expect(await top('Ik probeer de juiste plaats te vinden.', 'vinden')).toEqual({
            form: 'vinden',
            headword: 'vinden',
        });
        expect(await top('Het feest hoeft niet plaats te vinden.', 'plaats')).toEqual({
            form: 'plaatsvinden',
            headword: 'plaatsvinden',
        });
        expect(await top('Het feest hoeft niet plaats te vinden.', 'vinden')).toEqual({
            form: 'plaatsvinden',
            headword: 'plaatsvinden',
        });

        // Coordinated second clause with a noun-homograph verb (`bel`) keeps its own particle (`op`).
        const coordVerb = 'Ik zoek mijn sleutels en bel mijn moeder op.';
        expect(await top(coordVerb, 'zoek')).toEqual({ form: 'zoek', headword: 'zoeken' });
        expect(await top(coordVerb, 'bel')).toEqual({ form: 'bel op', headword: 'opbellen' });
        expect(await top(coordVerb, 'op')).toEqual({ form: 'bel op', headword: 'opbellen' });
        expect(await top('Ik haal Jan en Piet op.', 'op')).toEqual({ form: 'haal op', headword: 'ophalen' });

        // `afwassen` works for imperatives and 2sg inversion while copular `was` stays `zijn`.
        expect(await top('Was de vaat af.', 'Was')).toEqual({ form: 'was af', headword: 'afwassen' });
        expect(await top('Was de vaat af.', 'af')).toEqual({ form: 'was af', headword: 'afwassen' });
        expect(await top('Was jij de borden af?', 'Was')).toEqual({ form: 'was af', headword: 'afwassen' });
        expect(await top('Was jij de borden af?', 'af')).toEqual({ form: 'was af', headword: 'afwassen' });
        expect(await top('Was het al af?', 'Was')).toEqual({ form: 'was', headword: 'zijn' });
        expect(await top('Was de vaat al af?', 'Was')).toEqual({ form: 'was', headword: 'zijn' });

        // Vorfeld adverb before V2 finite verb is not a subordinate pre-verb compound.
        expect(await top('Binnen lopen de kinderen op sokken.', 'Binnen')).toEqual({
            form: 'binnen',
            headword: 'binnen',
        });
        expect(await top('Binnen lopen de kinderen op sokken.', 'lopen')).toEqual({
            form: 'lopen',
            headword: 'lopen',
        });

        // Key count stays bounded even on a 400-word cue filled with subject pronouns ending in a particle.
        const longPronounCue = 'zoek ' + Array.from({ length: 200 }, (_, i) => `ik w${i}`).join(' ') + ' op.';
        const requestedKeys: string[] = [];
        const probeSource: TermSource = {
            maxTermWords: 3,
            get: async (keys) => {
                requestedKeys.push(...keys);
                return new Map();
            },
        };
        await lookup(probeSource, {
            cue: longPronounCue,
            span: { start: 0, end: 4 },
            dictionaries: ['nl-nl'],
            language: 'nl',
        });
        expect(requestedKeys.length).toBeLessThanOrEqual(20);
    });

    it.each<[string, string[], string[]]>([
        [
            'aan het',
            ['Ik ben aan het koken.', 'Nog steeds aan het gaan.', 'Is na het werken iedereen aan het koken?'],
            [
                'Ik denk aan het NK.',
                'Ik kom aan het eind.',
                'Ik ben gewend aan het leven alleen.',
                'Hij denkt aan het verbeteren van de taal.',
                'Ik denk aan het.',
                'Ik denk aan het, misschien.',
                'Hij denkt aan het Akeren.',
                'Ik denk aan het malen.',
                'We werken samen aan het verbeteren.',
            ],
        ],
        [
            'in deze',
            ['In deze is het duidelijk.', 'In deze, volgens mij.'],
            ['In deze stijl schildert hij.', 'In deze intensieve veehouderij werkt hij.'],
        ],
        [
            'er zijn',
            ['Er zijn steden.', 'Maar er zijn steden.', 'Ik wil er zijn voor jou.'],
            ['Hij richtte er zijn eerste atelier in.'],
        ],
        ['als in', ['Het gaat als in het voorbeeld.'], ['Zowel in fysiek als in technisch opzicht.']],
        [
            'te weten',
            ['Een reden, te weten het geld.', 'Eén doel: te weten het geld.'],
            ['Hij meent te weten wat er gebeurde.'],
        ],
    ])(
        'ranks %s for clicks on either word and retains its alternative reading',
        async (phrase, keeps, demotions) => {
            const parts = phrase.split(' ');
            const dictionary = new TermDictionary(dbName());
            await dictionary.import(
                zip({
                    'index.json': index(),
                    'term_bank_1.json': [
                        ...[phrase, ...parts].map((form) => row(form, [form])),
                        ...['koken', 'gaan', 'leven', 'verbeteren', 'akeren'].map((term) => row(term, [term], 'verb')),
                        row('malen', ['meervoud verleden tijd van een werkwoord'], 'verb'),
                        row('malen', ['keren'], 'noun'),
                        row('iedereen', ['alle mensen'], 'pron'),
                        row('samen', ['met elkaar'], 'adv'),
                        row('stijl', ['manier'], 'noun'),
                        row('steden', [['stad', ['plural']]]),
                        row('eerste', ['voorste'], 'adj'),
                        row('intensieve', [['intensief', ['positive inflected']]]),
                    ],
                })
            );
            for (const [keep, cues] of [
                [true, keeps],
                [false, demotions],
            ] as const) {
                for (const cue of cues) {
                    let start = cue.toLowerCase().indexOf(phrase);
                    for (const part of parts) {
                        const result = await dictionary.lookup({
                            language: 'nl',
                            dictionaries: ['nl-nl'],
                            cue,
                            span: { start, end: start + part.length },
                        });
                        expect({ cue, part, forms: forms(result) }).toEqual({
                            cue,
                            part,
                            forms: keep ? [phrase, part] : [part, phrase],
                        });
                        start += part.length + 1;
                    }
                }
            }
        }
    );

    it('offers phrases covering the click: defined phrases first, redirect-only phrases last', async () => {
        const dictionary = await importBoth();
        expect(summary(await click(dictionary, 'Ik ben op zoek naar haar.', 'zoek'))).toEqual([
            { form: 'op zoek', lemmas: ['op zoek'], senses: ['nl-nl:op zoek'] },
            { form: 'zoek', lemmas: ['zoeken'], senses: ['nl-nl:zoeken<zoek'] },
        ]);
        expect(forms(await click(dictionary, 'Wat is er aan de hand?', 'aan'))).toEqual(['aan de hand', 'aan']);
        expect(summary(await click(dictionary, 'Ik ging na wat er was.', 'ging'))).toEqual([
            { form: 'ging', lemmas: ['gaan'], senses: ['nl-nl:gaan<ging', 'nl-en:gaan<ging'] },
            { form: 'ging na', lemmas: ['nagaan'], senses: ['nl-nl:nagaan<ging na'] },
        ]);
        expect(forms(await click(dictionary, 'Ik ben op, zoek naar haar.', 'zoek'))).toEqual(['zoek']);
    });

    it('prefers direct meanings and breaks phrase ties by dictionary order', async () => {
        const dictionary = await importBoth();
        await dictionary.import(
            zip({
                'index.json': index({ title: 'extra' }),
                'term_bank_1.json': [row('goed', ['good']), row('zoek naar', ['search for'])],
            })
        );
        const order = ['extra', 'nl-nl'];
        expect(summary(await click(dictionary, 'Het is beter.', 'beter', order))).toEqual([
            { form: 'beter', lemmas: ['beter'], senses: ['nl-nl:beter', 'extra:goed<beter', 'nl-nl:goed<beter'] },
        ]);
        expect(forms(await click(dictionary, 'Ik ben op zoek naar haar.', 'zoek', order))).toEqual([
            'zoek naar',
            'op zoek',
            'zoek',
        ]);
    });

    it('ranks direct phrases within each dictionary and returns best matches in dictionary order', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [row('op zoek naar', ['gericht op het vinden van'])],
            })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-en', targetLanguage: 'en' }),
                'term_bank_1.json': [
                    row('op zoek naar', [to('zoeken')]),
                    row('zoeken', ['to search']),
                    row('op zoek', ['in search of']),
                ],
            })
        );
        const result = await click(dictionary, 'Ik ben op zoek naar haar.', 'zoek', ['nl-en', 'nl-nl']);
        expect(forms(result)).toEqual(['op zoek naar', 'op zoek']);
        expect(
            result.kind === 'found' &&
                result.bestMatches?.map(({ candidate, sense }) => result.candidates[candidate].senses[sense].glosses)
        ).toEqual([['gericht op het vinden van']]);
    });

    it('uses the cue to suggest one meaning and falls back to dictionary order on ties', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [row('bank', ['meubel om op te zitten', 'instelling die geld uitleent'])],
            })
        );
        const run = async (cue: string) => {
            const result = await click(dictionary, cue, 'bank');
            if (result.kind !== 'found') throw new Error('Expected bank to be found');
            expect(result.candidates[0].senses.map((sense) => sense.glosses)).toEqual([
                ['meubel om op te zitten'],
                ['instelling die geld uitleent'],
            ]);
            return result.bestMatches;
        };
        expect(await run('Ik haal geld bij de bank.')).toEqual([{ candidate: 0, sense: 1 }]);
        expect(await run('De bank.')).toEqual([{ candidate: 0, sense: 0 }]);
        expect(await run('Ik wil op de bank zitten. Daarna haal ik geld.')).toEqual([{ candidate: 0, sense: 0 }]);
    });

    it('keeps WTY usage notes with their parent sense and out of the mined meanings', async () => {
        const dictionary = new TermDictionary(dbName());
        const list = {
            type: 'structured-content',
            content: [
                {
                    tag: 'ol',
                    data: { content: 'glosses' },
                    content: [
                        {
                            tag: 'li',
                            content: [
                                'to be',
                                {
                                    tag: 'ul',
                                    content: [
                                        { tag: 'li', content: 'to exist' },
                                        { tag: 'li', content: ['Note: Some other verbs use hebben.'] },
                                    ],
                                },
                            ],
                        },
                    ],
                },
                { tag: 'div', data: { content: 'related-words' }, content: 'hebben' },
            ],
        };
        await dictionary.import(zip({ 'index.json': index(), 'term_bank_1.json': [row('zijn', [list])] }));
        const result = await click(dictionary, 'Zij willen er zijn.', 'zijn');
        if (result.kind !== 'found') throw new Error('Expected zijn to be found');
        const { senses } = result.candidates[0];
        expect(senses.map(glossesHtml)).toEqual(['to be', 'to exist']);
        expect(senseHtml(senses[0])).toContain('Note: Some other verbs use hebben.');
        expect(senseHtml(senses[1])).not.toContain('Note:');
    });

    it('breaks phrase ties left to right and keeps the lowercase line-start form first', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({ 'index.json': index({ title: 'names' }), 'term_bank_1.json': [row('Zoek op', ['een titel'])] })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'phrases' }),
                'term_bank_1.json': [
                    row('b c', ['bc']),
                    row('c d', ['cd']),
                    row('a a', ['aa']),
                    row('zoek op', ['opzoeken']),
                ],
            })
        );
        const order = ['names', 'phrases'];
        expect(forms(await click(dictionary, 'Dus b c d.', 'c', order))).toEqual(['b c', 'c d']);
        const middle = await dictionary.lookup({
            language: 'nl',
            cue: 'a a a',
            span: { start: 2, end: 3 },
            dictionaries: order,
        });
        expect(middle.kind === 'found' && middle.candidates.map((c) => c.span)).toEqual([{ start: 0, end: 3 }]);
        expect(forms(await click(dictionary, 'Zoek op internet.', 'Zoek', order))).toEqual(['zoek op', 'Zoek op']);
    });

    it('looks up phrases no longer than the longest headword, and never over 16 words', async () => {
        const imported = new TermDictionary(dbName());
        await imported.import(nlNl);
        expect((await revisionOf(imported)).maxTermWords).toBe(3);
        const cue = Array.from({ length: 800 }, (_, i) => `w${i}`).join(' ');
        const start = cue.indexOf(' w400 ') + 1;
        const requested = async (maxTermWords: number) => {
            const terms: string[] = [];
            const source: TermSource = {
                maxTermWords,
                get: async (keys) => {
                    terms.push(...keys);
                    return new Map();
                },
            };
            await lookup(source, { cue, span: { start, end: start + 4 }, dictionaries: ['nl-nl'], language: 'nl' });
            return { keys: terms.length, longest: Math.max(...terms.map((t) => t.split(' ').length)) };
        };
        expect(await requested(3)).toEqual({ keys: 6, longest: 3 });
        expect(await requested(40)).toEqual({ keys: 136, longest: 16 });
    });

    it('offers long phrases, unifies apostrophes, and skips glosses without text', async () => {
        const dictionary = new TermDictionary(dbName());
        const phrase = 'de kat uit de boom kijken';
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row(phrase, ['afwachten']),
                    row('boom', ['plant']),
                    row('de boom', [
                        { type: 'image', path: 'x.png' },
                        { type: 'structured-content', content: { tag: 'img', path: 'x.png' } },
                    ]),
                    row('N’Ko', ['schrift']),
                    row('schrift', [to('N’Ko')]),
                ],
            })
        );
        expect(forms(await click(dictionary, phrase, 'boom'))).toEqual([phrase, 'boom']);
        expect(forms(await click(dictionary, 'de kat uit, de boom kijken', 'boom'))).toEqual(['boom']);
        expect(forms(await click(dictionary, "N'Ko", "N'Ko"))).toEqual(["N'Ko"]);
        expect(forms(await click(dictionary, 'schrift', 'schrift'))).toEqual(['schrift']);
    });

    it('reports a miss for an unknown word or a click outside a word', async () => {
        const dictionary = await importBoth();
        expect(await click(dictionary, 'Een fiets.', 'fiets')).toEqual({ kind: 'miss', word: 'fiets' });
        expect(await click(dictionary, 'Ja, dat klopt.', ',')).toEqual({ kind: 'miss', word: ',' });
    });

    it('keeps structured content, examples and attribution in the glosses', async () => {
        const dictionary = await importBoth();
        const result = await click(dictionary, 'Zij zei ja.', 'ja');
        expect(result.kind === 'found' && result.candidates[0].senses[0]).toEqual({
            headword: 'ja',
            dictionary: 'nl-nl',
            definitionTags: 'adv',
            termTags: '',
            glosses: [example],
        });
    });

    it('keeps text glosses, ignores unknown gloss types, and drops rows left without glosses', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('huis', [
                        { type: 'text', text: 'woning' },
                        { type: 'video', src: 'huis.mp4' },
                    ]),
                    row('fiets', [{ type: 'video', src: 'fiets.mp4' }]),
                    ['boom', '', null, '', 0, ['plant'], 0, ''],
                ],
            })
        );
        const huis = await click(dictionary, 'Een huis.', 'huis', ['nl-nl']);
        expect(huis.kind === 'found' && huis.candidates[0].senses[0].glosses).toEqual([
            { type: 'text', text: 'woning' },
        ]);
        const boom = await click(dictionary, 'Een boom.', 'boom', ['nl-nl']);
        expect(boom.kind === 'found' && boom.candidates[0].senses[0].definitionTags).toBe('');
        expect(await click(dictionary, 'Een fiets.', 'fiets', ['nl-nl'])).toEqual({ kind: 'miss', word: 'fiets' });
    });

    it('reads term tags, numeric and display-string frequencies, and normalizes frequency queries', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index({ title: 'freq', frequencyMode: 'rank-based' }),
                'term_bank_1.json': [row('huis', ['woning'], 'noun', 'common')],
                'term_meta_bank_1.json': [
                    ['huis', 'freq', 120],
                    ['huis', 'freq', '7★'],
                    ['huis', 'freq', { reading: 'huis', frequency: 'zeer algemeen' }],
                    ['huis', 'freq', { value: 7, displayValue: '7★' }],
                    ['huis', 'freq', { displayValue: '12 keer' }],
                    ['huis', 'pitch', { reading: 'huis', pitches: [] }],
                    ["z'n", 'freq', 3],
                ],
            })
        );
        expect((await revisionOf(dictionary, 'freq')).frequencyMode).toBe('rank-based');
        const result = await click(dictionary, 'Een huis.', 'huis', ['freq']);
        expect(result.kind === 'found' && result.candidates[0].senses[0].termTags).toBe('common');
        expect(await dictionary.frequencies(['huis'], { language: 'nl', dictionaries: ['freq'] })).toEqual([
            { term: 'huis', value: 120, dictionary: 'freq' },
            { term: 'huis', value: 7, displayValue: '7★', dictionary: 'freq' },
            { term: 'huis', reading: 'huis', displayValue: 'zeer algemeen', dictionary: 'freq' },
            { term: 'huis', value: 7, displayValue: '7★', dictionary: 'freq' },
            { term: 'huis', value: 12, displayValue: '12 keer', dictionary: 'freq' },
        ]);
        expect(await dictionary.frequencies(['z’n'], { language: 'nl', dictionaries: ['freq'] })).toEqual([
            { term: "z'n", value: 3, dictionary: 'freq' },
        ]);
    });

    it('prunes noisy redirects while preserving valid inflections and non-Dutch conditionals', async () => {
        const fetched: string[][] = [];
        const rows = new Map<string, readonly { term: string; reading: string; definitionTags: string; rules: string; score: number; glosses: any[]; sequence: number; termTags: string; dictionary: string }[]>([
            [
                'hij',
                [
                    {
                        term: 'hij',
                        reading: '',
                        definitionTags: 'pron',
                        rules: '',
                        score: 0,
                        glosses: ['mannelijk persoonlijk voornaamwoord', ['ik', ['personal pronoun']], ['zullen', ['future']]],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'ik',
                [
                    {
                        term: 'ik',
                        reading: '',
                        definitionTags: 'pron',
                        rules: '',
                        score: 0,
                        glosses: ['eerste persoon'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'zullen',
                [
                    {
                        term: 'zullen',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['hulpwerkwoord'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'de',
                [
                    {
                        term: 'de',
                        reading: '',
                        definitionTags: 'art',
                        rules: '',
                        score: 0,
                        glosses: ['bepaald lidwoord', ['het', ['definite']]],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'het',
                [
                    {
                        term: 'het',
                        reading: '',
                        definitionTags: 'art',
                        rules: '',
                        score: 0,
                        glosses: ['onzijdig lidwoord'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'aangeklaagde',
                [
                    {
                        term: 'aangeklaagde',
                        reading: '',
                        definitionTags: '',
                        rules: '',
                        score: 0,
                        glosses: [['aangeklaagd', ['definite']]],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'aangeklaagd',
                [
                    {
                        term: 'aangeklaagd',
                        reading: '',
                        definitionTags: 'adj',
                        rules: '',
                        score: 0,
                        glosses: ['beschuldigd'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'doet',
                [
                    {
                        term: 'doet',
                        reading: '',
                        definitionTags: '',
                        rules: '',
                        score: 0,
                        glosses: [
                            ['dood', ['obsolete', 'alt-of']],
                            ['doen', ['third-person singular present indicative']],
                        ],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'dood',
                [
                    {
                        term: 'dood',
                        reading: '',
                        definitionTags: 'n',
                        rules: '',
                        score: 0,
                        glosses: ['einde van het leven'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'doen',
                [
                    {
                        term: 'doen',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['handelen'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'zou',
                [
                    {
                        term: 'zou',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: [
                            'verleden tijd van zullen',
                            ['zullen', ['singular past indicative']],
                            ['gaan', ['conditional']],
                        ],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'gaan',
                [
                    {
                        term: 'gaan',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['zich verplaatsen'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'parlerait',
                [
                    {
                        term: 'parlerait',
                        reading: '',
                        definitionTags: '',
                        rules: '',
                        score: 0,
                        glosses: [['parler', ['conditional']]],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'fr-en',
                    },
                ],
            ],
            [
                'parler',
                [
                    {
                        term: 'parler',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['to speak'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'fr-en',
                    },
                ],
            ],
        ]);
        const source: TermSource = {
            get: async (terms) => {
                fetched.push([...terms]);
                return new Map(terms.filter((t) => rows.has(t)).map((t) => [t, rows.get(t)!]));
            },
        };
        const run = (cue: string, word: string, language = 'nl', dictionaries = ['nl-nl']) => {
            fetched.length = 0;
            const start = cue.indexOf(word);
            return lookup(source, { cue, span: { start, end: start + word.length }, dictionaries, language });
        };

        // Pronoun cross-table and verb-leak redirects are pruned before Call 2.
        const hij = await run('hij.', 'hij');
        expect(fetched).toHaveLength(1);
        expect(hij.kind === 'found' && hij.candidates[0].senses.map((s) => s.headword)).toEqual(['hij']);

        // Bare definite article redirect is pruned when own determiner exists, but nominalized participle stays.
        const de = await run('de.', 'de');
        expect(fetched).toHaveLength(1);
        expect(de.kind === 'found' && de.candidates[0].senses.map((s) => s.headword)).toEqual(['de']);

        const aangeklaagde = await run('aangeklaagde.', 'aangeklaagde');
        expect(aangeklaagde.kind === 'found' && aangeklaagde.candidates[0].lemmas).toEqual(['aangeklaagd']);

        // Obsolete alt-of (`doet -> dood`) is dropped while active inflection (`doet -> doen`) stays.
        const doet = await run('doet.', 'doet');
        expect(fetched[1]).toEqual(['doen']);
        expect(doet.kind === 'found' && doet.candidates[0].lemmas).toEqual(['doen']);

        // Dutch single-word analytic conditional leak is dropped, while French synthetic conditional stays.
        const zou = await run('zou.', 'zou', 'nl', ['nl-nl']);
        expect(fetched[1]).toEqual(['zullen']);
        expect(zou.kind === 'found' && zou.candidates[0].lemmas).toEqual(['zullen']);

        const parlerait = await run('parlerait.', 'parlerait', 'fr', ['fr-en']);
        expect(parlerait.kind === 'found' && parlerait.candidates[0].lemmas).toEqual(['parler']);
    });

    it('demotes obsolete own rows behind modern inflectional targets and aligns redirect impliedPos', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('vond', ['oude vondst'], 'obs n'),
                    row('vond', [['vinden', ['past indicative']]]),
                    row('vinden', ['aantreffen'], 'v'),
                    row('rappe', [['rap', ['inflected adjective']]]),
                    row('rap', ['muziekgenre'], 'n'),
                    row('rap', ['snel'], 'adj'),
                ],
            })
        );

        const vond = await click(dictionary, 'Ik vond het.', 'vond', ['nl-nl']);
        expect(vond.kind).toBe('found');
        if (vond.kind === 'found') {
            expect(vond.candidates[0].lemmas).toEqual(['vinden']);
            const { candidate, sense } = vond.bestMatches![0];
            expect(vond.candidates[candidate].senses[sense].headword).toBe('vinden');
        }

        const rappe = await click(dictionary, 'Een rappe jongen.', 'rappe', ['nl-nl']);
        expect(rappe.kind).toBe('found');
        if (rappe.kind === 'found') {
            expect(rappe.candidates[0].senses.map((s) => s.definitionTags)).toEqual(['adj', 'n']);
            const { candidate, sense } = rappe.bestMatches![0];
            expect(rappe.candidates[candidate].senses[sense].definitionTags).toBe('adj');
        }
    });

    it('treats mid-cue sentence starts as lowercase-first in Dutch only, keeping German Dr. Weg capitalized', async () => {
        const nl = await importBoth();
        const nlRes = await click(nl, 'Dat is goed. Ga naar huis.', 'Ga', ['nl-nl']);
        expect(nlRes.kind === 'found' && nlRes.candidates[0].form).toBe('ga');
        expect(nlRes.kind === 'found' && nlRes.candidates[0].lemmas).toEqual(['gaan']);

        const de = new TermDictionary(dbName());
        await de.import(
            zip({
                'index.json': index({ title: 'de-de', sourceLanguage: 'de', targetLanguage: 'de' }),
                'term_bank_1.json': [row('Weg', ['Straße, Pfad'], 'S m'), row('weg', ['fort'], 'adv')],
            })
        );
        const cue = 'Das ist Dr. Weg.';
        const start = cue.indexOf('Weg');
        const deRes = await de.lookup({
            language: 'de',
            cue,
            span: { start, end: start + 3 },
            dictionaries: ['de-de'],
        });
        expect(deRes.kind === 'found' && deRes.candidates[0].form).toBe('Weg');
        expect(deRes.kind === 'found' && deRes.candidates[0].senses[0].definitionTags).toBe('S m');
    });

    it('runs stopword-safe cohort-locked WSD with a cross-dictionary flip guard', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('bank', ['meubel om op te zitten', 'instelling voor iedereen'], 'n'),
                    row('spelen', ['een spel doen', 'muziek maken'], 'v'),
                    row('spelen', ['wedstrijden op het veld'], 'n'),
                    row('stoel', ['zitmeubel'], 'n'),
                ],
            })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-en', targetLanguage: 'en' }),
                'term_bank_1.json': [
                    row(
                        'stoel',
                        [
                            {
                                type: 'structured-content',
                                content: [
                                    { tag: 'ol', data: { content: 'glosses' }, content: [{ tag: 'li', content: 'chair' }] },
                                    {
                                        tag: 'div',
                                        data: { content: 'example-sentence-a' },
                                        content: 'een houten stoel in de keuken',
                                    },
                                ],
                            },
                            'leerstoel op een universiteit',
                        ],
                        'n'
                    ),
                ],
            })
        );

        // Stopword `voor` does not flip WSD away from sense 0.
        const stopwordRes = await click(dictionary, 'Ik ben voor de bank.', 'bank', ['nl-nl']);
        expect(stopwordRes.kind === 'found' && stopwordRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        // Cohort lock keeps WSD inside the winning `v` cohort even though `veld` matches the `n` row.
        const cohortRes = await click(dictionary, 'Wij spelen op het veld.', 'spelen', ['nl-nl']);
        expect(cohortRes.kind === 'found' && cohortRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        // Cross-dictionary flip guard: example-only hit (score 1.0) in secondary dict does not flip primary dict.
        const exOnlyRes = await click(dictionary, 'De stoel staat in de keuken.', 'stoel', ['nl-nl', 'nl-en']);
        expect(exOnlyRes.kind === 'found' && exOnlyRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        // Definition hit (score 1.5) in secondary dict does flip.
        const defHitRes = await click(dictionary, 'De stoel aan de universiteit.', 'stoel', ['nl-nl', 'nl-en']);
        expect(defHitRes.kind === 'found' && defHitRes.bestMatches).toEqual([{ candidate: 0, sense: 2 }]);
    });

    it('uses Dutch morphology, compound tails, de/het gender, and zich/preposition cues for within-cohort WSD', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index(),
                'term_bank_1.json': [
                    row('blad', ['groen onderdeel van planten', 'een tijdschrift'], 'n neut'),
                    row('scherm', ['soort doek ter bescherming', 'de monitor van een toestel'], 'n neut'),
                    row('stof', ['materiaal, textiel'], 'n fem masc'),
                    row('stof', ['verzameling heel kleine deeltjes'], 'n neut'),
                    row('portier', ['persoon bij de deur'], 'n masc'),
                    row('portier', ['autodeur'], 'n neut'),
                    row('voelen', ['gewaarworden door aanraking', 'zich ~ een bepaald gevoel hebben'], 'v'),
                    row(
                        'richten',
                        [
                            'op een bepaald doel afstemmen',
                            'zich ~ op: een bepaald doel nastreven',
                            'zich ~ tot: iemand toespreken',
                        ],
                        'v'
                    ),
                ],
            })
        );

        const pick = async (cue: string, word: string, occ = 0) => {
            const matches = [...cue.matchAll(new RegExp(`\\b${word}\\b`, 'g'))];
            const start = matches[occ].index;
            const res = await dictionary.lookup({
                language: 'nl',
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
            });
            return res.kind === 'found' ? res.bestMatches![0].sense : -1;
        };

        // Morphological inflection (`tijdschriften` <-> `tijdschrift`) and compound tail (`computermonitor` <-> `monitor`).
        expect(await pick('Ze bladerde door het blad vol tijdschriften.', 'blad')).toBe(1);
        expect(await pick('Het scherm van de computermonitor ging uit.', 'scherm')).toBe(1);

        // Grammatical gender: `het` -> neuter, `de` / `een <adj-e>` -> common.
        expect(await pick('Er ligt veel stof op de kast, veeg het stof weg.', 'stof', 1)).toBe(1);
        expect(await pick('De jurk is gemaakt van een mooie stof.', 'stof')).toBe(0);
        expect(await pick('Hij sloeg het portier van de auto dicht.', 'portier')).toBe(1);
        expect(await pick('De portier liet de gasten binnen.', 'portier')).toBe(0);

        // Reflexive `zich` and governed prepositions (`zich ~ tot` vs `zich ~ op`).
        expect(await pick('Zij voelen zich vandaag niet zo goed.', 'voelen')).toBe(1);
        expect(await pick('De spreker moest zich richten tot het publiek.', 'richten')).toBe(2);
        expect(await pick('Hij wil zich volledig richten op het nieuwe werk.', 'richten')).toBe(1);
    });

    it('applies language-aware redirect pruning and obsolete demotion in analyzeWords', async () => {
        const rows = new Map<string, readonly { term: string; reading: string; definitionTags: string; rules: string; score: number; glosses: any[]; sequence: number; termTags: string; dictionary: string }[]>([
            [
                'zou',
                [
                    {
                        term: 'zou',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: [
                            'verleden tijd van zullen',
                            ['zullen', ['singular past indicative']],
                            ['gaan', ['conditional']],
                        ],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'zullen',
                [
                    {
                        term: 'zullen',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['hulpwerkwoord'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'doet',
                [
                    {
                        term: 'doet',
                        reading: '',
                        definitionTags: '',
                        rules: '',
                        score: 0,
                        glosses: [
                            ['dood', ['obsolete', 'alt-of']],
                            ['doen', ['third-person singular present indicative']],
                        ],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'doen',
                [
                    {
                        term: 'doen',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['handelen'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'vond',
                [
                    {
                        term: 'vond',
                        reading: '',
                        definitionTags: 'obs n',
                        rules: '',
                        score: 0,
                        glosses: ['oude vondst', ['vinden', ['past indicative']]],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
            [
                'vinden',
                [
                    {
                        term: 'vinden',
                        reading: '',
                        definitionTags: 'v',
                        rules: '',
                        score: 0,
                        glosses: ['aantreffen'],
                        sequence: 0,
                        termTags: '',
                        dictionary: 'nl-nl',
                    },
                ],
            ],
        ]);
        const fetched: string[][] = [];
        const source: TermSource = {
            get: async (terms) => {
                fetched.push([...terms]);
                return new Map(terms.filter((t) => rows.has(t)).map((t) => [t, rows.get(t)!]));
            },
        };
        const analyses = await analyzeWords(source, ['zou', 'doet', 'vond'], ['nl-nl'], 'nl');
        expect(fetched[1]).toEqual(['zullen', 'doen', 'vinden']);
        expect(analyses.map((a) => a.lemmas)).toEqual([['zullen'], ['doen'], ['vinden']]);
    });

    it('disambiguates Dutch closed-class function words using zero-IO context priors', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-nl' }),
                'term_bank_1.json': [
                    row('op', ['omhoog'], 'adv'),
                    row('op', ['bovenop'], 'prep'),
                    row('op', ['uitverkocht'], 'adj'),
                    row('bij', ['insect'], 'n fem'),
                    row('bij', ['nabij'], 'prep'),
                    row('naar', ['vervelend'], 'adj'),
                    row('naar', ['in de richting van'], 'prep'),
                    row('het', ['persoonlijk voornaamwoord'], 'pron'),
                    row('het', ['bepaald lidwoord'], 'artic'),
                    row('zijn', ['bestaan'], 'v'),
                    row('zijn', ['van hem'], 'pron poss'),
                    row('niet', ['metaaldraadje'], 'n neut'),
                    row('niet', ['ontkenning'], 'adv'),
                    row('vaak', ['slaap'], 'n masc'),
                    row('vaak', ['vele malen'], 'adj'),
                    row('dat', ['aanwijzend voornaamwoord'], 'pron'),
                    row('dat', ['onderschikkend voegwoord'], 'conj'),
                    row('toen', ['op dat moment'], 'adv'),
                    row('toen', ['op het moment dat'], 'conj'),
                    row('nu', ['nu dat'], 'conj'),
                    row('nu', ['op dit moment'], 'adv'),
                ],
            })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-en', targetLanguage: 'en' }),
                'term_bank_1.json': [
                    row('zijn', ['his'], 'det poss'),
                    row('vaak', ['often'], 'adv'),
                ],
            })
        );

        const bestOf = async (cue: string, word: string, dicts = ['nl-nl', 'nl-en']) => {
            const result = await click(dictionary, cue, word, dicts);
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const picked = result.candidates[candidate].senses[sense];
            return {
                dictionary: picked.dictionary,
                tags: picked.definitionTags,
                gloss: picked.glosses[0],
            };
        };

        // `op`: prep before NP, adj after copula at clause end, default adv when neither applies.
        expect(await bestOf('Op het veld.', 'Op')).toEqual({ dictionary: 'nl-nl', tags: 'prep', gloss: 'bovenop' });
        expect(await bestOf('Het brood is op.', 'op')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adj',
            gloss: 'uitverkocht',
        });
        expect(await bestOf('Hij keek op.', 'op')).toEqual({ dictionary: 'nl-nl', tags: 'adv', gloss: 'omhoog' });

        // `bij`: prep before NP vs noun after determiner.
        expect(await bestOf('Hij staat bij de deur.', 'bij')).toEqual({
            dictionary: 'nl-nl',
            tags: 'prep',
            gloss: 'nabij',
        });
        expect(await bestOf('Ik zag een bij.', 'bij')).toEqual({
            dictionary: 'nl-nl',
            tags: 'n fem',
            gloss: 'insect',
        });

        // `naar`: prep before NP vs adj after degree adverb.
        expect(await bestOf('Ik ga naar huis.', 'naar')).toEqual({
            dictionary: 'nl-nl',
            tags: 'prep',
            gloss: 'in de richting van',
        });
        expect(await bestOf('Dat voelt heel naar.', 'naar')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adj',
            gloss: 'vervelend',
        });

        // `het`: artic before nominal vs pron before verb or at clause end.
        expect(await bestOf('Het werkwoord staat achteraan.', 'Het')).toEqual({
            dictionary: 'nl-nl',
            tags: 'artic',
            gloss: 'bepaald lidwoord',
        });
        expect(await bestOf('In het huis.', 'het')).toEqual({
            dictionary: 'nl-nl',
            tags: 'artic',
            gloss: 'bepaald lidwoord',
        });
        expect(await bestOf('Het is goed.', 'Het')).toEqual({
            dictionary: 'nl-nl',
            tags: 'pron',
            gloss: 'persoonlijk voornaamwoord',
        });
        expect(await bestOf('Ik zie het.', 'het')).toEqual({
            dictionary: 'nl-nl',
            tags: 'pron',
            gloss: 'persoonlijk voornaamwoord',
        });

        // `zijn`: possessive keeps primary `nl-nl [pron poss]` across `nl-en [det poss]`, verb after subject/modal.
        expect(await bestOf('Hij sprak over zijn vader.', 'zijn')).toEqual({
            dictionary: 'nl-nl',
            tags: 'pron poss',
            gloss: 'van hem',
        });
        expect(await bestOf('Wij zijn blij.', 'zijn')).toEqual({
            dictionary: 'nl-nl',
            tags: 'v',
            gloss: 'bestaan',
        });
        expect(await bestOf('Dat kan zijn.', 'zijn')).toEqual({
            dictionary: 'nl-nl',
            tags: 'v',
            gloss: 'bestaan',
        });

        // `niet`: adv normally, noun after determiner.
        expect(await bestOf('Hij komt niet.', 'niet')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adv',
            gloss: 'ontkenning',
        });
        expect(await bestOf('Pak een niet.', 'niet')).toEqual({
            dictionary: 'nl-nl',
            tags: 'n neut',
            gloss: 'metaaldraadje',
        });

        // `vaak`: picks primary `nl-nl [adj]` over `nl-nl [n masc]` without flipping to `nl-en [adv]`.
        expect(await bestOf('Hij komt vaak langs.', 'vaak')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adj',
            gloss: 'vele malen',
        });

        // `dat`: conj in subordinate clause vs pron at clause start before copula or after prep.
        expect(await bestOf('Ik weet dat hij komt.', 'dat')).toEqual({
            dictionary: 'nl-nl',
            tags: 'conj',
            gloss: 'onderschikkend voegwoord',
        });
        expect(await bestOf('Dat is beter.', 'Dat')).toEqual({
            dictionary: 'nl-nl',
            tags: 'pron',
            gloss: 'aanwijzend voornaamwoord',
        });
        expect(await bestOf('In dat huis.', 'dat')).toEqual({
            dictionary: 'nl-nl',
            tags: 'pron',
            gloss: 'aanwijzend voornaamwoord',
        });

        // `toen`: conj before subject/determiner vs adv mid-clause.
        expect(await bestOf('Toen hij kwam.', 'Toen')).toEqual({
            dictionary: 'nl-nl',
            tags: 'conj',
            gloss: 'op het moment dat',
        });
        expect(await bestOf('Het leek toen nog goed.', 'toen')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adv',
            gloss: 'op dat moment',
        });

        // `nu`: prefers adv over conj.
        expect(await bestOf('Het is nu tijd.', 'nu')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adv',
            gloss: 'op dit moment',
        });
    });

    it('disambiguates Dutch open-class morphological homographs with conditional Call-2 neighbor probes', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index({ title: 'nl-nl' }),
                'term_bank_1.json': [
                    // Pre-nominal -e adjectives & adj/noun homographs
                    row('goed', ['niet slecht'], 'adj'),
                    row('goede', ['vol goede moed: met vertrouwen'], 'adj'),
                    row('goede', ['het goede'], 'n neut'),
                    row('goede', [['goed', ['positive inflected']]]),
                    row('vraag', ['verzoek om uitleg'], 'n fem masc'),
                    row('Frans', ['van Frankrijk'], 'adj'),
                    row('Frans', ['de Franse taal'], 'name ling'),
                    row('Franse', ['vrouw uit Frankrijk'], 'n fem'),
                    row('Franse', [['Frans', ['positive inflected']]]),
                    row('krachtpatser', ['sterk persoon'], 'n masc'),
                    row('zei', [['zeggen', ['singular past indicative']]]),
                    row('zeggen', ['uitspreken'], 'v'),
                    row('oud', ['op leeftijd'], 'adj'),
                    row('oudere', ['bejaard persoon'], 'n fem masc'),
                    row('oudere', [['oud', ['comparative inflected']]]),
                    row('man', ['volwassen mannelijk persoon'], 'n masc'),
                    row('laatste', ['de achterste'], 'n masc'),
                    row('laatste', ['meest recent'], 'adj indef'),
                    row('laatste', [['laat', ['superlative inflected']]]),
                    row('laat', ['na de afgesproken tijd'], 'adj'),
                    row('paragraaf', ['tekstgedeelte'], 'n fem masc'),
                    // Past participles
                    row('maken', ['vervaardigen'], 'v'),
                    row('gemaakt', ['onnatuurlijk'], 'adj'),
                    row('gemaakt', [['maken', ['past participle']]]),
                    row('bekennen', ['toegeven'], 'v'),
                    row('bekend', ['algemeen geweten'], 'adj'),
                    row('bekend', [['bekennen', ['past participle']]]),
                    row('aflopen', ['eindigen'], 'v'),
                    row('afgelopen', ['voorbij'], 'adj'),
                    row('afgelopen', [['aflopen', ['past participle']]]),
                    row('week', ['zeven dagen'], 'n fem masc'),
                    // Finite verbs vs bare nouns
                    row('zetten', ['neerplaatsen'], 'v'),
                    row('zet', ['beurt in een spel'], 'n masc'),
                    row('zet', [['zetten', ['first-person singular present imperfect indicative', 'imperative']]]),
                    row('geven', ['overhandigen'], 'v'),
                    row('geef', ['gaaf, onbeschadigd'], 'adj'),
                    row('geef', [['geven', ['first-person singular present imperfect indicative', 'imperative']]]),
                    row('winnen', ['als winnaar uit de bus komen'], 'v'),
                    row('won', ['Koreaanse munteenheid'], 'n masc'),
                    row('won', [['winnen', ['singular past imperfect indicative']]]),
                    row('werken', ['arbeid verrichten'], 'v'),
                    row('werken', [['werk', ['plural']]]),
                    row('werk', ['arbeid'], 'n neut'),
                    row('werk', [['werken', ['first-person singular present imperfect indicative']]]),
                    row('kaarten', ['kaartspel spelen'], 'v'),
                    row('kaart', ['speelkaart'], 'n fem masc'),
                    row('kaart', [['kaarten', ['first-person singular present imperfect indicative']]]),
                    row('geel', ['kleur'], 'adj'),
                    row('gele', [['geel', ['positive inflected']]]),
                    // Plural -en nouns vs infinitives
                    row('plaatsen', ['neerzetten'], 'v'),
                    row('plaatsen', [['plaats', ['plural']]]),
                    row('plaats', ['locatie'], 'n fem masc'),
                    row('landen', ['neerkomen'], 'v'),
                    row('landen', [['land', ['plural']]]),
                    row('land', ['natie'], 'n neut'),
                    row('reizen', ['zich verplaatsen'], 'v'),
                    row('reizen', [['reis', ['plural']]]),
                    row('reis', ['tocht'], 'n fem masc'),
                    // DET + adj/noun homographs
                    row('favoriet', ['meest geliefd'], 'adj'),
                    row('favoriet', ['kanshebber op de winst'], 'n masc'),
                    row('fout', ['verkeerd'], 'adj'),
                    row('fout', ['vergissing'], 'n fem masc'),
                    row('zijn', ['bestaan'], 'v'),
                    row('was', ['bijenwas'], 'n masc'),
                    row('was', [['zijn', ['singular past indicative']]]),
                ],
            })
        );

        const pick = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const picked = result.candidates[candidate].senses[sense];
            return { headword: picked.headword, tags: picked.definitionTags };
        };

        // Pre-nominal -e adjectives vs nominalized & own-adj headwords.
        expect(await pick('Goede vraag.', 'Goede')).toEqual({ headword: 'goed', tags: 'adj' });
        expect(await pick('De Franse krachtpatser won.', 'Franse')).toEqual({ headword: 'Frans', tags: 'adj' });
        expect(await pick('Een oudere man liep langs.', 'oudere')).toEqual({ headword: 'oud', tags: 'adj' });
        expect(await pick('De Franse zei niets.', 'Franse')).toEqual({ headword: 'Franse', tags: 'n fem' });
        expect(await pick('In de laatste paragraaf.', 'laatste')).toEqual({ headword: 'laatste', tags: 'adj indef' });

        // Auxiliary-governed past participles vs stative/attributive adjectives.
        expect(await pick('Ik heb mijn huiswerk gemaakt.', 'gemaakt')).toEqual({ headword: 'maken', tags: 'v' });
        expect(await pick('Dat werd dan ook bekend.', 'bekend')).toEqual({ headword: 'bekend', tags: 'adj' });
        expect(await pick('De afgelopen week was druk.', 'afgelopen')).toEqual({ headword: 'afgelopen', tags: 'adj' });

        // Finite verbs vs bare/determiner/possessive/adj-preceded nouns.
        expect(await pick('Zet de tafel maar klaar.', 'Zet')).toEqual({ headword: 'zetten', tags: 'v' });
        expect(await pick('Dat geef ik toe.', 'geef')).toEqual({ headword: 'geven', tags: 'v' });
        expect(await pick('Hij won de wedstrijd.', 'won')).toEqual({ headword: 'winnen', tags: 'v' });
        expect(await pick('Dat was een slimme zet.', 'zet')).toEqual({ headword: 'zet', tags: 'n masc' });
        expect(await pick('Ik zag je werk liggen.', 'werk')).toEqual({ headword: 'werk', tags: 'n neut' });
        expect(await pick('Hij kreeg een gele kaart.', 'kaart')).toEqual({ headword: 'kaart', tags: 'n fem masc' });

        // Plural -en nouns vs infinitives.
        expect(await pick('Er zijn 178 plaatsen vrij.', 'plaatsen')).toEqual({ headword: 'plaats', tags: 'n fem masc' });
        expect(await pick('In andere landen werkt het anders.', 'landen')).toEqual({ headword: 'land', tags: 'n neut' });
        expect(await pick('De werken hangen in het museum.', 'werken')).toEqual({ headword: 'werk', tags: 'n neut' });
        expect(await pick('Het werken gaat goed.', 'werken')).toEqual({ headword: 'werken', tags: 'v' });
        expect(await pick('Hij probeert om te werken.', 'werken')).toEqual({ headword: 'werken', tags: 'v' });
        expect(await pick('Zij begon met reizen.', 'reizen')).toEqual({ headword: 'reizen', tags: 'v' });

        // DET + adj/noun homographs.
        expect(await pick('Omdat hij de favoriet was.', 'favoriet')).toEqual({ headword: 'favoriet', tags: 'n masc' });
        expect(await pick('Na een fout van de keeper.', 'fout')).toEqual({ headword: 'fout', tags: 'n fem masc' });
    });

    it('probes exact-case mid-sentence right neighbors on Call 2 without altering Call 1 or adding a Call 3', async () => {
        const makeRow = (term: string, definitionTags: string, glosses: any[]) => ({
            term,
            reading: '',
            definitionTags,
            rules: '',
            score: 0,
            glosses,
            sequence: 0,
            termTags: '',
            dictionary: 'nl-nl',
        });
        const rows = new Map<string, readonly ReturnType<typeof makeRow>[]>([
            [
                'Oostenrijkse',
                [
                    makeRow('Oostenrijkse', 'n fem', ['vrouw uit Oostenrijk']),
                    makeRow('Oostenrijkse', 'non-lemma', [['Oostenrijks', ['positive inflected']]]),
                ],
            ],
            ['Oostenrijks', [makeRow('Oostenrijks', 'adj', ['van Oostenrijk'])]],
            ['Ried', [makeRow('Ried', 'name neut', ['plaats in Oostenrijk'])]],
            ['ried', [makeRow('ried', 'non-lemma', [['raden', ['singular past indicative']]])]],
            ['raden', [makeRow('raden', 'v', ['gissen'])]],
            ['Nederlandse', [makeRow('Nederlandse', 'n fem', ['vrouw uit Nederland']), makeRow('Nederlandse', 'non-lemma', [['Nederlands', ['positive inflected']]])]],
            ['Nederlands', [makeRow('Nederlands', 'adj', ['van Nederland'])]],
        ]);
        const fetched: string[][] = [];
        const source: TermSource = {
            get: async (terms) => {
                fetched.push([...terms]);
                return new Map(terms.filter((t) => rows.has(t)).map((t) => [t, rows.get(t)!]));
            },
        };
        const run = (cue: string, word: string) => {
            fetched.length = 0;
            const start = cue.indexOf(word);
            return lookup(source, { cue, span: { start, end: start + word.length }, dictionaries: ['nl-nl'], language: 'nl' });
        };

        // Mid-sentence capitalized `Ried` is probed by exact case on Call 2 (matching `name neut`, never `ried -> raden`).
        const ried = await run('Het Oostenrijkse Ried ligt in Tirol.', 'Oostenrijkse');
        expect(fetched).toHaveLength(2);
        expect(fetched[0]).not.toContain('Ried');
        expect(fetched[1]).toContain('Oostenrijks');
        expect(fetched[1]).toContain('Ried');
        expect(fetched[1]).not.toContain('ried');
        expect(ried.kind).toBe('found');
        if (ried.kind === 'found') {
            const { candidate, sense } = ried.bestMatches![0];
            expect(ried.candidates[candidate].senses[sense].headword).toBe('Oostenrijks');
        }

        // OOV mid-sentence capitalized acronym `NK` is treated as proper noun on Call 2 without adding Call 3.
        const nk = await run('De Nederlandse NK selectie.', 'Nederlandse');
        expect(fetched).toHaveLength(2);
        expect(fetched[0]).not.toContain('NK');
        expect(fetched[1]).toContain('NK');
        expect(nk.kind).toBe('found');
        if (nk.kind === 'found') {
            const { candidate, sense } = nk.bestMatches![0];
            expect(nk.candidates[candidate].senses[sense].headword).toBe('Nederlands');
        }
    });
});

describe('TermDictionary analyze', () => {
    const analyze = async (words: string[], dictionaries = ['nl-nl', 'nl-en']) =>
        (await importBoth()).analyze(words, { language: 'nl', dictionaries });

    it('gives each word the lemmas Known uses, following one deinflection step', async () => {
        const words = ['ging', 'gaan', 'goed', 'beter', 'Heen', 'zus', 'fiets', 'z’n', "'n"];
        expect((await analyze(words)).map((a) => a.lemmas)).toEqual([
            ['gaan'],
            ['gaan'],
            ['goed'],
            ['beter'],
            [],
            [],
            [],
            ["z'n"],
            ["'n"],
        ]);
    });

    it('reads a capitalized word as its lowercase form first, and as written when that has no entry', async () => {
        const dictionary = await importBoth();
        await dictionary.import(
            zip({ 'index.json': index({ title: 'names' }), 'term_bank_1.json': [row('Jan', ['jongensnaam'])] })
        );
        const words = ['Ga', 'Het', 'Ja', 'Jan'];
        const analyses = await dictionary.analyze(words, { language: 'nl', dictionaries: ['nl-nl', 'names'] });
        expect(analyses.map((a) => a.lemmas)).toEqual([['gaan'], ['het'], ['ja'], ['Jan']]);
    });

    it('glosses with the first meaning in dictionary order, as text without examples or attribution', async () => {
        const analyses = await analyze(['ging', 'ja', 'fiets'], ['nl-en', 'nl-nl']);
        expect(analyses.map((a) => a.gloss)).toEqual(['to go', 'duidt bevestiging aan', undefined]);
    });

    it('ranks a word by the lowest frequency of its forms and lemmas', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index({ title: 'freq', frequencyMode: 'rank-based' }),
                'term_bank_1.json': [row('huis', ['woning']), row('huizen', [to('huis')]), row('boom', ['plant'])],
                'term_meta_bank_1.json': [
                    ['huis', 'freq', 120],
                    ['huis', 'freq', { value: 7, displayValue: '7★' }],
                    ['huizen', 'freq', 300],
                    ['boom', 'freq', { displayValue: 'vaak' }],
                ],
            })
        );
        const analyses = await dictionary.analyze(['huizen', 'Huis', 'boom'], {
            language: 'nl',
            dictionaries: ['freq'],
        });
        expect(analyses.map((a) => a.frequency)).toEqual([7, 7, undefined]);
    });

    it('ignores occurrence counts and reads frequencies of ’ spellings', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(
            zip({
                'index.json': index({ title: 'ranks', frequencyMode: 'rank-based' }),
                'term_bank_1.json': [row("z'n", ['zijn']), row('huis', ['woning'])],
                'term_meta_bank_1.json': [["z'n", 'freq', 40]],
            })
        );
        await dictionary.import(
            zip({
                'index.json': index({ title: 'counts', frequencyMode: 'occurrence-based' }),
                'term_bank_1.json': [row('huis', ['woning'])],
                'term_meta_bank_1.json': [['huis', 'freq', 1]],
            })
        );
        const analyses = await dictionary.analyze(['z’n', 'huis'], {
            language: 'nl',
            dictionaries: ['ranks', 'counts'],
        });
        expect(analyses.map((a) => a.frequency)).toEqual([40, undefined]);
    });

    it("analyzes through the profile's switches, and names what is missing", async () => {
        const client = localTermDictionaryClient(
            await importBoth(),
            { getSingle: async () => [{ title: 'nl-en', enabled: true }] } as any,
            'app'
        );
        expect(await client.analyze({ words: ['gaan', 'het'], language: 'nl' })).toEqual([
            { lemmas: ['gaan'], gloss: 'to go' },
            { lemmas: [] },
        ]);
        await expect(client.analyze({ words: [], language: 'de' })).rejects.toThrow('noBuiltInDictionary');
        await expect(client.analyze({ words: [], language: '' })).rejects.toThrow('noBuiltInLanguage');
    });
});

describe('TermDictionary import', () => {
    const v2 = zip({
        'index.json': index({ revision: '2' }),
        'term_bank_1.json': [row('gaan', ['nieuwe betekenis'])],
        'term_bank_2.json': [row('ging', [to('gaan')])],
    });
    const glossOf = async (dictionary: TermDictionary) => {
        const result = await click(dictionary, 'Wij gaan.', 'gaan', ['nl-nl']);
        return result.kind === 'found' ? result.candidates[0].senses[0].glosses : result;
    };

    it('replaces the previous revision of the same title', async () => {
        const dictionary = await importBoth();
        await dictionary.import(v2);
        expect(await glossOf(dictionary)).toEqual(['nieuwe betekenis']);
        expect((await catalog(dictionary)).map((d) => [d.title, d.revision, d.state])).toEqual([
            ['nl-en', '1', 'ready'],
            ['nl-nl', '2', 'ready'],
        ]);
    });

    it('answers lookups during a replacement from one revision, then deletes the old revision database', async () => {
        const name = dbName();
        await importBoth(newDb(name));
        // Reopened, as after a reload: no revision database is open yet when the lookups start.
        const dictionary = new TermDictionary(name);
        const old = await revisionOf(dictionary);
        const started: Promise<unknown>[] = [];
        // Started on the last bank, just before the publish flips the catalog.
        const onProgress = (done: number, count: number) =>
            void (done === count && started.push(glossOf(dictionary), glossOf(dictionary)));
        await dictionary.import(v2, { onProgress });
        const glosses = [...(await Promise.all(started)), await glossOf(dictionary)];
        expect(new Set(glosses.map((g) => JSON.stringify(g)))).toEqual(
            new Set([JSON.stringify(['gaan: zich verplaatsen']), JSON.stringify(['nieuwe betekenis'])])
        );
        const names = (await indexedDB.databases()).map((d) => d.name);
        expect(names).not.toContain(old.database);
        expect(names).toContain((await revisionOf(dictionary)).database);
    });

    it('follows a redirect within the revision the lookup started on', async () => {
        const db = newDb();
        const dictionary = await importBoth(db);
        const old = await revisionOf(dictionary);
        const v3 = zip({
            'index.json': index({ revision: '3' }),
            'term_bank_1.json': [row('gaan', ['nieuwe betekenis']), row('lopen', ['te voet gaan'])],
            'term_bank_2.json': [row('ging', [to('lopen')])],
        });
        const ging = async () => {
            const result = await click(dictionary, 'Hij ging.', 'ging', ['nl-nl']);
            return result.kind === 'found' ? result.candidates[0].senses[0].glosses : result.kind;
        };
        // Stop the first lookup between reading `ging` and reading its redirect target.
        let opens = 0;
        let atRedirect!: () => void;
        let resume!: () => void;
        const reachedRedirect = new Promise<void>((resolve) => (atRedirect = resolve));
        const resumed = new Promise<void>((resolve) => (resume = resolve));
        const gate = gateOpens(async (name) => {
            if (name === old.database && ++opens === 2) {
                atRedirect();
                await resumed;
            }
        });
        try {
            const inFlight = ging();
            await within(reachedRedirect, 'the lookup reached its redirect read');
            const importing = dictionary.import(v3);
            await exclusiveQueued(db.catalogLock);
            const next = ging();
            const nl = await db.dictionaries.where('title').equals('nl-nl').toArray();
            expect(nl.map((d) => [d.revision, d.state])).toEqual([
                ['1', 'ready'],
                ['3', 'staging'],
            ]);
            resume();
            expect(await inFlight).toEqual(['gaan: zich verplaatsen']);
            await importing;
            expect(await next).toEqual(['te voet gaan']);
        } finally {
            resume();
            gate.mockRestore();
        }
    });

    it('waits for one revision to finish writing before opening another across instances', async () => {
        const db = newDb();
        const first = new TermDictionary(db.name);
        const second = new TermDictionary(db.name);
        let opened!: () => void;
        const opening = new Promise<void>((resolve) => (opened = resolve));
        let resume!: () => void;
        const resumed = new Promise<void>((resolve) => (resume = resolve));
        const gate = gateOpens(async (name) => {
            if (name === `${db.name}-1`) {
                opened();
                await resumed;
            }
        });
        const writes: string[] = [];
        const importFirst = first.import(nlNl, { onProgress: () => void writes.push('nl-nl') });
        let importSecond: Promise<DictionaryEntry> | undefined;
        try {
            await within(opening, 'the first revision reached its write');
            importSecond = second.import(nlEn, { onProgress: () => void writes.push('nl-en') });
            await until(
                async () =>
                    writes.includes('nl-en') ||
                    !!(await navigator.locks.query()).pending?.some((l) => l.name === db.importLock),
                'the second revision wrote a bank or queued for the import lock'
            );
        } finally {
            resume();
            await Promise.all([importFirst, importSecond]).finally(() => gate.mockRestore());
        }
        expect(writes).toEqual(['nl-nl', 'nl-nl', 'nl-en']);
    });

    it('runs one import or remove of a title at a time, across database instances', async () => {
        const name = dbName();
        await importBoth(newDb(name));
        const dbA = newDb(name);
        const tabA = new TermDictionary(dbA.name);
        const tabB = new TermDictionary(name);
        const v3 = zip({ 'index.json': index({ revision: '3' }), 'term_bank_1.json': [row('gaan', ['derde'])] });

        // Hold publication, so tab A keeps its title lock after writing its staging revision.
        let publish!: () => void;
        const held = navigator.locks.request(
            dbA.catalogLock,
            () => new Promise<void>((resolve) => (publish = resolve))
        );
        let written!: () => void;
        const aWritten = new Promise<void>((resolve) => (written = resolve));
        const importA = tabA.import(v2, { onProgress: (done, count) => void (done === count && written()) });
        let importB: Promise<unknown> | undefined;
        try {
            await within(aWritten, 'tab A wrote its staging revision');
            importB = tabB.import(v3);
            await exclusiveQueued(dbA.titleLock('nl-nl'));
            const staging = (await dbA.dictionaries.toArray()).filter((d) => d.state === 'staging');
            expect(staging.map((d) => d.revision)).toEqual(['2']);
        } finally {
            publish();
        }
        await Promise.all([held, importA, importB]);
        const nl = (await catalog(tabA)).filter((d) => d.title === 'nl-nl');
        expect(nl.map((d) => [d.revision, d.state])).toEqual([['3', 'ready']]);
        expect(await glossOf(tabB)).toEqual(['derde']);

        await Promise.all([tabA.import(v2), tabB.remove('nl-nl')]);
        expect((await catalog(tabA)).map((d) => d.title)).toEqual(['nl-en']);
        expect(await glossOf(tabA)).toEqual({ kind: 'miss', word: 'gaan' });
        expect((await databases()).filter((n) => n?.startsWith(`${name}-`))).toEqual([
            (await catalog(tabA))[0].database,
        ]);
    });

    it('deletes a replaced revision outside the catalog lock, so a held connection stalls only its own title', async () => {
        const dictionary = await importBoth();
        const old = await revisionOf(dictionary);
        const { held, deleteRequested } = await holdOpen(old.database);
        const removal = dictionary.remove('nl-nl');
        try {
            await within(deleteRequested, 'the removal asked to delete the old revision');
            const other = await within(click(dictionary, 'Wij gaan.', 'gaan', ['nl-en']), 'another title answered');
            expect(forms(other)).toEqual(['gaan']);
            expect((await catalog(dictionary)).map((d) => [d.title, d.state])).toEqual([
                ['nl-nl', 'retired'],
                ['nl-en', 'ready'],
            ]);
        } finally {
            held.close();
        }
        await removal;
        expect((await catalog(dictionary)).map((d) => d.title)).toEqual(['nl-en']);
        expect(await databases()).not.toContain(old.database);
    });

    it('waits for every revision read before releasing the snapshot when one read fails', async () => {
        const dictionary = await importBoth();
        const failing = (await revisionOf(dictionary)).database;
        const slow = (await revisionOf(dictionary, 'nl-en')).database;
        let failed!: () => void;
        const failure = new Promise<void>((resolve) => (failed = resolve));
        const gate = gateOpens(async (name) => {
            if (name === failing) {
                failed();
                throw new Error('injected read failure');
            }
            if (name === slow) await failure;
        });
        const close = Dexie.prototype.close;
        const log: string[] = [];
        const closes = jest.spyOn(Dexie.prototype, 'close').mockImplementation(function (this: Dexie, options) {
            if (this.name === slow) log.push('nl-en closed');
            return close.call(this, options);
        });
        try {
            await expect(
                click(dictionary, 'Wij gaan.', 'gaan').catch((e) => {
                    log.push('lookup rejected');
                    throw e;
                })
            ).rejects.toThrow('injected read failure');
        } finally {
            gate.mockRestore();
            closes.mockRestore();
        }
        expect(log).toEqual(['nl-en closed', 'lookup rejected']);
    });

    it('reports a missing revision database as an error and repairs it on reimport', async () => {
        const dictionary = await importBoth();
        const lost = await revisionOf(dictionary);
        await Dexie.delete(lost.database);
        await expect(glossOf(dictionary)).rejects.toThrow('The stored rows of nl-nl are missing; import it again');
        expect(await databases()).not.toContain(lost.database);
        await dictionary.import(nlNl);
        expect((await revisionOf(dictionary)).database).not.toBe(lost.database);
        expect(await glossOf(dictionary)).toEqual(['gaan: zich verplaatsen']);
    });

    it('recovers revisions left mid-import, skipping a title that is busy', async () => {
        const db = newDb();
        const dictionary = await importBoth(db);
        const ready = await revisionOf(dictionary, 'nl-en');
        const left = { ...ready, state: 'staging' as const, revision: '2', database: `${db.name}-left` };
        const busy = { ...left, title: 'busy', database: `${db.name}-busy` };
        await db.dictionaries.bulkPut([
            { ...left, id: 100 },
            { ...busy, id: 101 },
        ]);
        const leftRows = new Dexie(left.database);
        leftRows.version(1).stores({ terms: '++, term' });
        await leftRows.open();
        leftRows.close();
        expect(await databases()).toContain(left.database);
        await navigator.locks.request(db.titleLock('busy'), () => dictionary.recover());
        expect((await catalog(dictionary)).map((d) => [d.title, d.state])).toEqual([
            ['nl-nl', 'ready'],
            ['nl-en', 'ready'],
            ['busy', 'staging'],
        ]);
        expect(await databases()).not.toContain(left.database);
    });

    it('recovers each title on its own, so a held connection stalls only its own title', async () => {
        const db = newDb();
        const dictionary = await importBoth(db);
        const [nl, en] = await catalog(dictionary);
        await db.dictionaries.bulkPut([nl, en].map((d) => ({ ...d, state: 'retired' as const })));
        const { held, deleteRequested } = await holdOpen(nl.database);
        const recovery = dictionary.recover();
        try {
            await within(deleteRequested, 'recovery asked to delete the first title');
            await until(async () => !(await databases()).includes(en.database), 'the second title was deleted');
            expect((await catalog(dictionary)).map((d) => [d.title, d.state])).toEqual([['nl-nl', 'retired']]);
        } finally {
            held.close();
        }
        await recovery;
        expect(await catalog(dictionary)).toEqual([]);
        expect(await databases()).not.toContain(nl.database);
    });

    it('finishes recovering the other titles before reporting a failed delete', async () => {
        const db = newDb();
        const dictionary = await importBoth(db);
        const [nl, en] = await catalog(dictionary);
        await db.dictionaries.bulkPut([nl, en].map((d) => ({ ...d, state: 'retired' as const })));
        const remove = Dexie.delete;
        const deletes = jest
            .spyOn(Dexie, 'delete')
            .mockImplementation((name) =>
                name === nl.database ? Promise.reject(new Error('injected delete failure')) : remove.call(Dexie, name)
            );
        try {
            await expect(dictionary.recover()).rejects.toThrow('injected delete failure');
        } finally {
            deletes.mockRestore();
        }
        expect((await catalog(dictionary)).map((d) => [d.title, d.state])).toEqual([['nl-nl', 'retired']]);
        expect(await databases()).not.toContain(en.database);
    });

    it('offers phrases from a record without maxTermWords, and rewrites it when the same revision is reimported', async () => {
        const db = newDb();
        const dictionary = await importBoth(db);
        // As written by an importer that predates the count.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { maxTermWords, ...legacy } = await revisionOf(dictionary);
        await db.dictionaries.put(legacy);
        expect(forms(await click(dictionary, 'Ik ben op zoek naar haar.', 'zoek'))).toEqual(['op zoek', 'zoek']);
        await dictionary.import(nlNl);
        expect(await revisionOf(dictionary)).toMatchObject({ revision: '1', state: 'ready', maxTermWords: 3 });
        expect(await databases()).not.toContain(legacy.database);
    });

    it('creates the revision database even when every bank is empty', async () => {
        const dictionary = new TermDictionary(dbName());
        await dictionary.import(zip({ 'index.json': index(), 'term_bank_1.json': [] }));
        expect(await click(dictionary, 'Wij gaan.', 'gaan', ['nl-nl'])).toEqual({ kind: 'miss', word: 'gaan' });
    });

    it('treats reimporting the same revision as a no-op', async () => {
        const dictionary = await importBoth();
        const before = await catalog(dictionary);
        await dictionary.import(nlNl);
        expect(await catalog(dictionary)).toEqual(before);
    });

    it('keeps the previous revision when an import is aborted', async () => {
        const dictionary = await importBoth();
        const controller = new AbortController();
        await expect(
            dictionary.import(v2, { signal: controller.signal, onProgress: () => controller.abort() })
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(await glossOf(dictionary)).toEqual(['gaan: zich verplaatsen']);
        expect((await catalog(dictionary)).map((d) => [d.title, d.revision, d.state])).toEqual([
            ['nl-nl', '1', 'ready'],
            ['nl-en', '1', 'ready'],
        ]);
    });

    it('rejects a malformed term bank with its location and keeps the previous revision', async () => {
        const dictionary = await importBoth();
        const malformed = zip({
            'index.json': index({ revision: '2' }),
            'term_bank_1.json': [row('gaan', ['nieuwe betekenis'])],
            'term_bank_2.json': [['ging', '', '', '', 'not a score', [], 0, '']],
        });
        await expect(dictionary.import(malformed)).rejects.toThrow('term_bank_2.json row 1: score must be a number');
        expect(await glossOf(dictionary)).toEqual(['gaan: zich verplaatsen']);
        expect(await catalog(dictionary)).toHaveLength(2);
    });

    it('rejects unsupported formats and archives that are not dictionaries', async () => {
        const dictionary = new TermDictionary(dbName());
        await expect(dictionary.import(zip({ 'index.json': index({ format: 2 }) }))).rejects.toThrow(
            'dictionary format 2 is not supported'
        );
        await expect(dictionary.import(zip({ 'readme.json': {} }))).rejects.toThrow('index.json is missing');
        await expect(dictionary.import(strToU8('not a zip'))).rejects.toThrow('Not a readable ZIP archive');
    });

    it('asks for a language when the archive does not name one', async () => {
        const dictionary = new TermDictionary(dbName());
        const bare = zip({
            'index.json': index({ sourceLanguage: undefined }),
            'term_bank_1.json': [row('gaan', ['to go'])],
        });
        const missing = dictionary.import(bare);
        await expect(missing).rejects.toBeInstanceOf(MissingLanguageError);
        await expect(missing).rejects.toMatchObject({ title: 'nl-nl' });
        expect((await dictionary.import(bare, { language: 'nl' })).sourceLanguage).toBe('nl');
    });

    it('lists one entry per title, with the state a learner acts on', async () => {
        const dictionary = await importBoth();
        const ready = await dictionary.list();
        expect(ready.map((d) => [d.title, d.revision, d.sourceLanguage, d.targetLanguage, d.status])).toEqual([
            ['nl-nl', '1', 'nl', 'nl', 'ready'],
            ['nl-en', '1', 'nl', 'en', 'ready'],
        ]);

        // A replacement in progress keeps showing the usable revision; a stopped first import shows as failed.
        const db = (dictionary as unknown as { db: TermDictionaryDatabase }).db;
        const nl = await revisionOf(dictionary);
        const staging = { ...nl, revision: '2', state: 'staging' as const };
        await db.dictionaries.bulkPut([
            { ...staging, id: nl.id + 100 },
            { ...staging, id: nl.id + 101, title: 'stopped' },
            { ...staging, id: nl.id + 102, title: 'running' },
        ]);
        const listed: DictionaryEntry[] = await navigator.locks.request(db.titleLock('running'), () =>
            dictionary.list()
        );
        expect(listed.map((d) => [d.title, d.revision, d.status])).toEqual([
            ['nl-nl', '1', 'ready'],
            ['nl-en', '1', 'ready'],
            ['stopped', '2', 'failed'],
            ['running', '2', 'importing'],
        ]);
    });

    it('selects enabled, ready dictionaries of the track language in the learner order', () => {
        const entry = (title: string, sourceLanguage: string, status: DictionaryEntry['status'] = 'ready') => ({
            title,
            revision: '1',
            sourceLanguage,
            status,
        });
        const entries = [
            entry('nl-en', 'nl'),
            entry('nl-nl', 'nl'),
            entry('de-de', 'de'),
            entry('nl-new', 'nl', 'failed'),
        ];
        const settings = [
            { title: 'nl-nl', enabled: true },
            { title: 'de-de', enabled: true },
            { title: 'nl-new', enabled: true },
            { title: 'gone', enabled: true },
            { title: 'nl-en', enabled: true },
        ];
        expect(selectDictionaries(settings, entries, 'nl')).toEqual({
            language: 'nl',
            dictionaries: ['nl-nl', 'nl-en'],
        });
        expect(selectDictionaries([{ title: 'nl-nl', enabled: false }], entries, 'nl').dictionaries).toEqual([]);
        expect(selectDictionaries(settings, entries, '').dictionaries).toEqual([]);
    });

    it("looks up through the profile's order and switches, and names what is missing", async () => {
        const dictionary = await importBoth();
        let termDictionaries = [
            { title: 'nl-en', enabled: true },
            { title: 'nl-nl', enabled: true },
        ];
        const client = localTermDictionaryClient(dictionary, { getSingle: async () => termDictionaries } as any, 'app');
        const request = { cue: 'Wij gaan.', span: { start: 4, end: 8 } };
        const dictionaries = async (language: string) => {
            const result = await client.lookup({ ...request, language });
            return result.kind === 'found' && result.candidates[0].senses.map((s) => s.dictionary);
        };
        expect(await dictionaries('nl')).toEqual(['nl-en', 'nl-nl']);
        termDictionaries = [{ title: 'nl-nl', enabled: true }];
        expect(await dictionaries('nl')).toEqual(['nl-nl']);
        await expect(client.lookup({ ...request, language: 'de' })).rejects.toThrow('noBuiltInDictionary');
        await expect(client.lookup({ ...request, language: '' })).rejects.toThrow('noBuiltInLanguage');
    });

    it('removes every revision of a title', async () => {
        const dictionary = await importBoth();
        await dictionary.remove('nl-nl');
        expect((await catalog(dictionary)).map((d) => d.title)).toEqual(['nl-en']);
        expect(await click(dictionary, 'Een fiets.', 'Een', ['nl-nl'])).toEqual({ kind: 'miss', word: 'Een' });
    });

    it('yields the same entries after reopening the database', async () => {
        const name = dbName();
        const first = await importBoth(newDb(name));
        const before = await click(first, 'Ik ging naar huis.', 'ging');
        const reopened = new TermDictionary(name);
        expect(await click(reopened, 'Ik ging naar huis.', 'ging')).toEqual(before);
        expect(await catalog(reopened)).toEqual(await catalog(first));
    });
});

describe('openArchive', () => {
    const bank = zip({ 'index.json': index(), 'term_bank_1.json': [row('gaan', ['x'.repeat(2 ** 21)])] });
    const limits = { maxEntryBytes: 2 ** 30, maxTotalBytes: 2 ** 30, maxRatio: 100 };
    const archive = (files: Record<string, unknown>) => zip({ 'index.json': index(), ...files });
    const terms = (...rows: unknown[]) => archive({ 'term_bank_1.json': rows });
    const withField = (i: number, value: unknown) => row('gaan', ['x']).map((field, j) => (j === i ? value : field));
    const frequencies = (...rows: unknown[]) => archive({ 'term_meta_bank_1.json': rows });

    it.each([
        ['an index that is not JSON', zipSync({ 'index.json': strToU8('{') }), 'index.json: invalid JSON'],
        ['an index that is not an object', archive({ 'index.json': [] }), 'index.json must be a JSON object'],
        ['an index without a title', archive({ 'index.json': index({ title: '' }) }), 'index.json: "title" is missing'],
        [
            'an index without a revision',
            archive({ 'index.json': index({ revision: undefined }) }),
            'index.json: "revision" is missing',
        ],
        [
            'an unknown frequency mode',
            archive({ 'index.json': index({ frequencyMode: 'weird' }) }),
            'index.json: unknown "frequencyMode" "weird"',
        ],
        [
            'a non-string attribution',
            archive({ 'index.json': index({ attribution: 5 }) }),
            'index.json: "attribution" must be a string',
        ],
        [
            'a term bank that is not an array',
            archive({ 'term_bank_1.json': {} }),
            'term_bank_1.json must be a JSON array',
        ],
        ['a short term row', terms(['gaan']), 'term_bank_1.json row 1: expected 8 fields'],
        ['an empty term', terms(row('', ['x'])), 'row 1: term must be a non-empty string'],
        ['a numeric reading', terms(withField(1, 5)), 'row 1: reading must be a string'],
        ['numeric definition tags', terms(withField(2, 5)), 'row 1: definition tags must be a string or null'],
        ['numeric rules', terms(withField(3, 5)), 'row 1: rules must be a string'],
        ['glosses that are not an array', terms(withField(5, 'x')), 'row 1: glosses must be an array'],
        ['a string sequence', terms(withField(6, '1')), 'row 1: sequence must be a number'],
        ['null term tags', terms(withField(7, null)), 'row 1: term tags must be a string'],
        ['a malformed deinflection gloss', terms(row('ging', [['gaan']])), 'row 1: a deinflection gloss must be'],
        ['a numeric gloss', terms(row('gaan', [5])), 'row 1: a gloss must be a string or an object'],
        ['a text gloss without text', terms(row('gaan', [{ type: 'text' }])), 'row 1: a text gloss needs "text"'],
        [
            'a structured-content gloss without content',
            terms(row('gaan', [{ type: 'structured-content' }])),
            'row 1: a structured-content gloss needs "content"',
        ],
        [
            'an image gloss without a path',
            terms(row('gaan', [{ type: 'image' }])),
            'row 1: an image gloss needs "path"',
        ],
        [
            'a meta bank that is not an array',
            archive({ 'term_meta_bank_1.json': {} }),
            'term_meta_bank_1.json must be a JSON array',
        ],
        ['a short meta row', frequencies(['huis', 'freq']), 'term_meta_bank_1.json row 1: expected [term, mode, data]'],
        ['an empty meta term', frequencies(['', 'freq', 1]), 'row 1: term must be a non-empty string'],
        ['a frequency object without a value', frequencies(['huis', 'freq', {}]), 'row 1: frequency must be'],
        [
            'a reading-keyed frequency without a value',
            frequencies(['huis', 'freq', { reading: 'huis', frequency: {} }]),
            'row 1: frequency must be',
        ],
    ])('rejects %s with its location', (_, malformed, message) => {
        expect(() => [...openArchive(malformed).banks()]).toThrow(message);
    });

    it('rejects an entry over the size limit before inflating it', () => {
        expect(() => openArchive(bank, { ...limits, maxEntryBytes: 2 ** 20 })).toThrow(
            /term_bank_1.json unpacks to \d+ bytes/
        );
    });

    it('rejects archives over the total limit', () => {
        expect(() => openArchive(bank, { ...limits, maxTotalBytes: 2 ** 20, maxRatio: 10_000 })).toThrow(
            'over the 1048576 byte limit'
        );
    });

    it('rejects a large entry compressed beyond the ratio limit', () => {
        expect(() => openArchive(bank, limits)).toThrow('compressed more than 100x');
        expect(openArchive(bank, { ...limits, maxRatio: 10_000 }).index.title).toBe('nl-nl');
    });
});
