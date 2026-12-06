import { describe, expect, it } from '@jest/globals';
import { analyzeWords, lookup } from '@project/common/term-dictionary/lookup';
import type { LookupResult, TermRow, TermSource } from '@project/common/term-dictionary/lookup';
import { extractGlossMetadata, leadingGlossText } from '@project/common/term-dictionary/gloss-content';
import { parseDefinitionPos } from '@project/common/term-dictionary/wty-metadata';

const row = (term: string, glosses: TermRow['glosses'], definitionTags = '', dictionary = 'nl-nl'): TermRow => ({
    term,
    glosses,
    definitionTags,
    dictionary,
    reading: '',
    rules: '',
    score: 0,
    sequence: 0,
    termTags: '',
});

function memorySource(rows: TermRow[]) {
    const byTerm = new Map<string, TermRow[]>();
    for (const row of rows) {
        const entries = byTerm.get(row.term);
        if (entries) entries.push(row);
        else byTerm.set(row.term, [row]);
    }
    const fetched: string[][] = [];
    return {
        fetched,
        async get(terms: readonly string[]) {
            fetched.push([...terms]);
            return new Map(terms.filter((term) => byTerm.has(term)).map((term) => [term, byTerm.get(term)!]));
        },
    };
}

function click(source: TermSource, cue: string, word: string, dictionaries = ['nl-nl'], language = 'nl') {
    const start = cue.indexOf(word);
    if (start < 0) throw new Error(word + ' missing from ' + cue);
    return lookup(source, { cue, span: { start, end: start + word.length }, dictionaries, language });
}

const forms = (result: LookupResult) => (result.kind === 'found' ? result.candidates.map((c) => c.form) : []);
const best = (result: LookupResult) => {
    if (result.kind !== 'found') throw new Error('Expected a match for ' + result.word);
    const { candidate, sense } = result.bestMatches![0];
    return result.candidates[candidate].senses[sense];
};

describe('dictionary best match', () => {
    it.each<[string, string, string | undefined]>([
        ['nl', 'n neut', 'het'],
        ['nl', 'n fem masc', 'de'],
        ['nl', 'n', undefined],
        ['nl', 'n unknown', undefined],
        ['nl', 'n masc neut', undefined],
        ['nl', 'n v neut', undefined],
        ['nl', 'v neut', undefined],
        ['nl', 'name masc', undefined],
        ['nl', 'neut', undefined],
        ['de', 'n neut', undefined],
    ])('reports the verified article for %s definition tags "%s"', async (language, tags, article) => {
        const dictionary = memorySource([row('portier', ['door'], tags)]);
        expect(best(await click(dictionary, 'portier', 'portier', ['nl-nl'], language)).dutchArticle).toBe(article);
    });

    it('recognizes defined phrases and unambiguous Dutch names when annotating', async () => {
        const source = memorySource([
            row('dol op', ['fond of'], 'adj'),
            row('kom op', [['opkomen', ['imperative']]], 'non-lemma'),
            row('opkomen', ['to rise'], 'v'),
            row('Finn', ['a given name'], 'name masc'),
            row('Roos', ['a given name'], 'name fem'),
            row('roos', ['rose'], 'n'),
        ]);
        const results = await analyzeWords(source, ['dol op', 'kom op', 'Finn', 'Roos'], ['nl-nl'], 'nl');
        expect(results.map((result) => result.phraseHeadword)).toEqual([true, undefined, undefined, undefined]);
        expect(results.map((result) => result.properName)).toEqual([undefined, undefined, true, undefined]);
    });

    it('opens the exact underlined phrase after a sentence break even when a longer entry overlaps it', async () => {
        const source = memorySource([
            row('kom op', ['come on'], 'intj'),
            row('kom', ['bowl'], 'n'),
            row('laat maar', ['never mind'], 'intj'),
            row('maar', ['but'], 'conj'),
            row('dol op', ['fond of'], 'adj'),
            row('dol op muziek', ['fond of music'], 'phrase'),
        ]);
        expect(best(await click(source, 'Echt? Kom op!', 'Kom op')).headword).toBe('kom op');
        expect(best(await click(source, 'Echt? Laat maar!', 'Laat maar')).headword).toBe('laat maar');
        expect(best(await click(source, 'Echt? Laat maar!', 'maar')).headword).toBe('maar');
        expect(best(await click(source, 'Zij is dol op muziek.', 'dol op')).headword).toBe('dol op');
        expect(best(await click(source, 'Zij is dol op muziek.', 'dol')).headword).toBe('dol op muziek');
    });

    it('opens the underlined ook alweer span while a normal click can still open a longer entry', async () => {
        const source = memorySource([
            row('ook alweer', ['again'], 'adv'),
            row('ook alweer heen', ['there again'], 'phrase'),
        ]);
        const cue = 'Goed, waar gingen die kinderen nou ook alweer heen?';
        expect(best(await click(source, cue, 'ook alweer')).headword).toBe('ook alweer');
        expect(best(await click(source, cue, 'ook')).headword).toBe('ook alweer heen');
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
            ['Een reden, te weten het geld.', 'Eén doel: te weten het geld.', 'Er is één reden. Te weten geld.'],
            ['Hij meent te weten wat er gebeurde.'],
        ],
    ])('ranks %s for clicks on either word and retains its alternative reading', async (phrase, keeps, demotions) => {
        const parts = phrase.split(' ');
        const dictionary = memorySource([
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
        ]);
        for (const [keep, cues] of [
            [true, keeps],
            [false, demotions],
        ] as const) {
            for (const cue of cues) {
                let start = cue.toLowerCase().indexOf(phrase);
                for (const part of parts) {
                    const result = await lookup(dictionary, {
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
    });

    it('prunes noisy redirects while preserving valid inflections and non-Dutch conditionals', async () => {
        const source = memorySource([
            row(
                'hij',
                ['mannelijk persoonlijk voornaamwoord', ['ik', ['personal pronoun']], ['zullen', ['future']]],
                'pron'
            ),
            row('ik', ['eerste persoon'], 'pron'),
            row('zullen', ['hulpwerkwoord'], 'v'),
            row('de', ['bepaald lidwoord', ['het', ['definite']]], 'art'),
            row('het', ['onzijdig lidwoord'], 'art'),
            row('aangeklaagde', [['aangeklaagd', ['definite']]]),
            row('aangeklaagd', ['beschuldigd'], 'adj'),
            row(
                'doet',
                [
                    ['dood', ['obsolete', 'alt-of']],
                    ['doen', ['third-person singular present indicative']],
                ],
                ''
            ),
            row('dood', ['einde van het leven'], 'n'),
            row('doen', ['handelen'], 'v'),
            row(
                'zou',
                ['verleden tijd van zullen', ['zullen', ['singular past indicative']], ['gaan', ['conditional']]],
                'v'
            ),
            row('gaan', ['zich verplaatsen'], 'v'),
            row('parlerait', [['parler', ['conditional']]], '', 'fr-en'),
            row('parler', ['to speak'], 'v', 'fr-en'),
        ]);
        const { fetched } = source;
        const run = (cue: string, word: string, language = 'nl', dictionaries = ['nl-nl']) => {
            fetched.length = 0;
            const start = cue.indexOf(word);
            return lookup(source, { cue, span: { start, end: start + word.length }, dictionaries, language });
        };

        const hij = await run('hij.', 'hij');
        expect(fetched).toHaveLength(1);
        expect(hij.kind === 'found' && hij.candidates[0].senses.map((s) => s.headword)).toEqual(['hij']);

        const de = await run('de.', 'de');
        expect(fetched).toHaveLength(1);
        expect(de.kind === 'found' && de.candidates[0].senses.map((s) => s.headword)).toEqual(['de']);

        const aangeklaagde = await run('aangeklaagde.', 'aangeklaagde');
        expect(aangeklaagde.kind === 'found' && aangeklaagde.candidates[0].lemmas).toEqual(['aangeklaagd']);

        const doet = await run('doet.', 'doet');
        expect(fetched[1]).toEqual(['dood', 'doen']);
        expect(doet.kind === 'found' && doet.candidates[0].senses.map((s) => s.headword)).toEqual(['doen']);
        expect(doet.kind === 'found' && doet.candidates[0].lemmas).toEqual(['doen']);

        const zou = await run('zou.', 'zou', 'nl', ['nl-nl']);
        expect(fetched[1]).toEqual(['zullen']);
        expect(zou.kind === 'found' && zou.candidates[0].lemmas).toEqual(['zullen']);

        const parlerait = await run('parlerait.', 'parlerait', 'fr', ['fr-en']);
        expect(parlerait.kind === 'found' && parlerait.candidates[0].lemmas).toEqual(['parler']);
    });

    it('demotes obsolete own rows behind modern inflectional targets and aligns redirect impliedPos', async () => {
        const dictionary = memorySource([
            row('vond', ['oude vondst'], 'obs n'),
            row('vond', [['vinden', ['past indicative']]]),
            row('vinden', ['aantreffen'], 'v'),
            row('rappe', [['rap', ['inflected adjective']]]),
            row('rap', ['muziekgenre'], 'n'),
            row('rap', ['snel'], 'adj'),
        ]);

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
        const nl = memorySource([
            row('Ga', ['jongensnaam'], 'name'),
            row('ga', [['gaan', ['v']]]),
            row('gaan', ['zich verplaatsen'], 'v'),
        ]);
        const nlRes = await click(nl, 'Dat is goed. Ga naar huis.', 'Ga', ['nl-nl']);
        expect(nlRes.kind === 'found' && nlRes.candidates[0].form).toBe('ga');
        expect(nlRes.kind === 'found' && nlRes.candidates[0].lemmas).toEqual(['gaan']);

        const de = memorySource([row('Weg', ['Straße, Pfad'], 'S m', 'de-de'), row('weg', ['fort'], 'adv', 'de-de')]);
        const cue = 'Das ist Dr. Weg.';
        const start = cue.indexOf('Weg');
        const deRes = await lookup(de, {
            language: 'de',
            cue,
            span: { start, end: start + 3 },
            dictionaries: ['de-de'],
        });
        expect(deRes.kind === 'found' && deRes.candidates[0].form).toBe('Weg');
        expect(deRes.kind === 'found' && deRes.candidates[0].senses[0].definitionTags).toBe('S m');
    });

    it('runs stopword-safe cohort-locked WSD with a cross-dictionary flip guard', async () => {
        const dictionary = memorySource([
            row('bank', ['meubel om op te zitten', 'instelling voor iedereen'], 'n'),
            row('spelen', ['een spel doen', 'muziek maken'], 'v'),
            row('spelen', ['wedstrijden op het veld'], 'n'),
            row('stoel', ['zitmeubel'], 'n'),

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
                'n',
                'nl-en'
            ),
        ]);

        const stopwordRes = await click(dictionary, 'Ik ben voor de bank.', 'bank', ['nl-nl']);
        expect(stopwordRes.kind === 'found' && stopwordRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        const cohortRes = await click(dictionary, 'Wij spelen op het veld.', 'spelen', ['nl-nl']);
        expect(cohortRes.kind === 'found' && cohortRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        const exOnlyRes = await click(dictionary, 'De stoel staat in de keuken.', 'stoel', ['nl-nl', 'nl-en']);
        expect(exOnlyRes.kind === 'found' && exOnlyRes.bestMatches).toEqual([{ candidate: 0, sense: 0 }]);

        const defHitRes = await click(dictionary, 'De stoel aan de universiteit.', 'stoel', ['nl-nl', 'nl-en']);
        expect(defHitRes.kind === 'found' && defHitRes.bestMatches).toEqual([{ candidate: 0, sense: 2 }]);
    });

    it.each([
        ['Op ieder bal wordt gedanst.', 'bal', 'een danspartij'],
        ['Elke bal rolde weg.', 'bal', 'een bolvormig voorwerp'],
        ['Ze controleerde elk portier.', 'portier', 'autodeur'],
        ['Iedere portier kreeg een fooi.', 'portier', 'iemand die de ingang bewaakt'],
        ['Welk oud portier klemt?', 'portier', 'autodeur'],
        ['Welke pad kwaakt daar?', 'pad', 'een amfibie'],
    ])('selects the noun sense in "%s"', async (cue, word, definition) => {
        const dictionary = memorySource([
            row('bal', ['een bolvormig voorwerp'], 'n masc'),
            row('bal', ['een danspartij'], 'n neut'),
            row('portier', ['iemand die de ingang bewaakt'], 'n masc'),
            row('portier', ['autodeur'], 'n neut'),
            row('pad', ['een amfibie'], 'n'),
            row('pad', ['een voetweg'], 'n neut'),
            row('pad', ['deel van een fietsframe'], 'n masc'),
        ]);
        expect(best(await click(dictionary, cue, word)).glosses[0]).toBe(definition);
    });

    it('uses Dutch morphology, compound tails, de/het gender, and zich/preposition cues for within-cohort WSD', async () => {
        const dictionary = memorySource([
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
        ]);

        const pick = async (cue: string, word: string, occ = 0) => {
            const matches = [...cue.matchAll(new RegExp(`\\b${word}\\b`, 'g'))];
            const start = matches[occ].index;
            const res = await lookup(dictionary, {
                language: 'nl',
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
            });
            return res.kind === 'found' ? res.bestMatches![0].sense : -1;
        };

        expect(await pick('Ze bladerde door het blad vol tijdschriften.', 'blad')).toBe(1);
        expect(await pick('Het scherm van de computermonitor ging uit.', 'scherm')).toBe(1);

        expect(await pick('Er ligt veel stof op de kast, veeg het stof weg.', 'stof', 1)).toBe(1);
        expect(await pick('De jurk is gemaakt van een mooie stof.', 'stof')).toBe(0);
        expect(await pick('Hij sloeg het portier van de auto dicht.', 'portier')).toBe(1);
        expect(await pick('De portier liet de gasten binnen.', 'portier')).toBe(0);

        expect(await pick('Zij voelen zich vandaag niet zo goed.', 'voelen')).toBe(1);
        expect(await pick('De spreker moest zich richten tot het publiek.', 'richten')).toBe(2);
        expect(await pick('Hij wil zich volledig richten op het nieuwe werk.', 'richten')).toBe(1);
    });

    it('applies language-aware redirect pruning and obsolete demotion in analyzeWords', async () => {
        const source = memorySource([
            row(
                'zou',
                ['verleden tijd van zullen', ['zullen', ['singular past indicative']], ['gaan', ['conditional']]],
                'v'
            ),
            row('zullen', ['hulpwerkwoord'], 'v'),
            row(
                'doet',
                [
                    ['dood', ['obsolete', 'alt-of']],
                    ['doen', ['third-person singular present indicative']],
                ],
                ''
            ),
            row('doen', ['handelen'], 'v'),
            row('vond', ['oude vondst', ['vinden', ['past indicative']]], 'obs n'),
            row('vinden', ['aantreffen'], 'v'),
        ]);
        const { fetched } = source;
        const analyses = await analyzeWords(source, ['zou', 'doet', 'vond'], ['nl-nl'], 'nl');
        expect(fetched[1]).toEqual(['zullen', 'dood', 'doen', 'vinden']);
        expect(analyses.map((a) => a.lemmas)).toEqual([['zullen'], ['doen'], ['vinden']]);
    });

    it('disambiguates Dutch closed-class function words using zero-IO context priors', async () => {
        const dictionary = memorySource([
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

            row('zijn', ['his'], 'det poss', 'nl-en'),
            row('vaak', ['often'], 'adv', 'nl-en'),
        ]);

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

        expect(await bestOf('Op het veld.', 'Op')).toEqual({ dictionary: 'nl-nl', tags: 'prep', gloss: 'bovenop' });
        expect(await bestOf('Het brood is op.', 'op')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adj',
            gloss: 'uitverkocht',
        });
        expect(await bestOf('Hij keek op.', 'op')).toEqual({ dictionary: 'nl-nl', tags: 'adv', gloss: 'omhoog' });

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

        expect(await bestOf('Hij komt vaak langs.', 'vaak')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adj',
            gloss: 'vele malen',
        });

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

        expect(await bestOf('Het is nu tijd.', 'nu')).toEqual({
            dictionary: 'nl-nl',
            tags: 'adv',
            gloss: 'op dit moment',
        });
    });

    it('disambiguates Dutch open-class morphological homographs with conditional Call-2 neighbor probes', async () => {
        const dictionary = memorySource([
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

            row('plaatsen', ['neerzetten'], 'v'),
            row('plaatsen', [['plaats', ['plural']]]),
            row('plaats', ['locatie'], 'n fem masc'),
            row('landen', ['neerkomen'], 'v'),
            row('landen', [['land', ['plural']]]),
            row('land', ['natie'], 'n neut'),
            row('reizen', ['zich verplaatsen'], 'v'),
            row('reizen', [['reis', ['plural']]]),
            row('reis', ['tocht'], 'n fem masc'),

            row('favoriet', ['meest geliefd'], 'adj'),
            row('favoriet', ['kanshebber op de winst'], 'n masc'),
            row('fout', ['verkeerd'], 'adj'),
            row('fout', ['vergissing'], 'n fem masc'),
            row('zijn', ['bestaan'], 'v'),
            row('was', ['bijenwas'], 'n masc'),
            row('was', [['zijn', ['singular past indicative']]]),
        ]);

        const pick = async (cue: string, word: string) => {
            const result = await click(dictionary, cue, word, ['nl-nl']);
            if (result.kind !== 'found') return result;
            const { candidate, sense } = result.bestMatches![0];
            const picked = result.candidates[candidate].senses[sense];
            return { headword: picked.headword, tags: picked.definitionTags };
        };

        expect(await pick('Goede vraag.', 'Goede')).toEqual({ headword: 'goed', tags: 'adj' });
        expect(await pick('De Franse krachtpatser won.', 'Franse')).toEqual({ headword: 'Frans', tags: 'adj' });
        expect(await pick('Een oudere man liep langs.', 'oudere')).toEqual({ headword: 'oud', tags: 'adj' });
        expect(await pick('De Franse zei niets.', 'Franse')).toEqual({ headword: 'Franse', tags: 'n fem' });
        expect(await pick('In de laatste paragraaf.', 'laatste')).toEqual({ headword: 'laatste', tags: 'adj indef' });

        expect(await pick('Ik heb mijn huiswerk gemaakt.', 'gemaakt')).toEqual({ headword: 'maken', tags: 'v' });
        expect(await pick('Dat werd dan ook bekend.', 'bekend')).toEqual({ headword: 'bekend', tags: 'adj' });
        expect(await pick('De afgelopen week was druk.', 'afgelopen')).toEqual({ headword: 'afgelopen', tags: 'adj' });

        expect(await pick('Zet de tafel maar klaar.', 'Zet')).toEqual({ headword: 'zetten', tags: 'v' });
        expect(await pick('Dat geef ik toe.', 'geef')).toEqual({ headword: 'geven', tags: 'v' });
        expect(await pick('Hij won de wedstrijd.', 'won')).toEqual({ headword: 'winnen', tags: 'v' });
        expect(await pick('Dat was een slimme zet.', 'zet')).toEqual({ headword: 'zet', tags: 'n masc' });
        expect(await pick('Ik zag je werk liggen.', 'werk')).toEqual({ headword: 'werk', tags: 'n neut' });
        expect(await pick('Hij kreeg een gele kaart.', 'kaart')).toEqual({ headword: 'kaart', tags: 'n fem masc' });

        expect(await pick('Er zijn 178 plaatsen vrij.', 'plaatsen')).toEqual({
            headword: 'plaats',
            tags: 'n fem masc',
        });
        expect(await pick('In andere landen werkt het anders.', 'landen')).toEqual({
            headword: 'land',
            tags: 'n neut',
        });
        expect(await pick('De werken hangen in het museum.', 'werken')).toEqual({ headword: 'werk', tags: 'n neut' });
        expect(await pick('Het werken gaat goed.', 'werken')).toEqual({ headword: 'werken', tags: 'v' });
        expect(await pick('Hij probeert om te werken.', 'werken')).toEqual({ headword: 'werken', tags: 'v' });
        expect(await pick('Zij begon met reizen.', 'reizen')).toEqual({ headword: 'reizen', tags: 'v' });

        expect(await pick('Omdat hij de favoriet was.', 'favoriet')).toEqual({ headword: 'favoriet', tags: 'n masc' });
        expect(await pick('Na een fout van de keeper.', 'fout')).toEqual({ headword: 'fout', tags: 'n fem masc' });
    });

    it('probes exact-case mid-sentence right neighbors on Call 2 without altering Call 1 or adding a Call 3', async () => {
        const source = memorySource([
            row('Oostenrijkse', ['vrouw uit Oostenrijk'], 'n fem'),
            row('Oostenrijkse', [['Oostenrijks', ['positive inflected']]], 'non-lemma'),
            row('Oostenrijks', ['van Oostenrijk'], 'adj'),
            row('Ried', ['plaats in Oostenrijk'], 'name neut'),
            row('ried', [['raden', ['singular past indicative']]], 'non-lemma'),
            row('raden', ['gissen'], 'v'),
            row('Nederlandse', ['vrouw uit Nederland'], 'n fem'),
            row('Nederlandse', [['Nederlands', ['positive inflected']]], 'non-lemma'),
            row('Nederlands', ['van Nederland'], 'adj'),
        ]);
        const { fetched } = source;
        const run = (cue: string, word: string) => {
            fetched.length = 0;
            const start = cue.indexOf(word);
            return lookup(source, {
                cue,
                span: { start, end: start + word.length },
                dictionaries: ['nl-nl'],
                language: 'nl',
            });
        };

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

    it('fetches an obsolete fallback with an unverified active target when the form has only a stub', async () => {
        const source = memorySource([
            row('form', ['past participle of missing', ['missing', ['past participle']], ['old', ['obsolete']]]),
            row('old', ['older spelling']),
        ]);
        const result = await click(source, 'form', 'form');
        expect(best(result).headword).toBe('old');
        expect(source.fetched).toEqual([['form'], ['missing', 'old']]);
        const [analysis] = await analyzeWords(source, ['form'], ['nl-nl'], 'nl');
        expect(analysis.lemmas).toEqual(['old']);

        const modern = memorySource([
            row('form', ['modern meaning', ['missing', ['past participle']], ['old', ['obsolete']]]),
        ]);
        expect(best(await click(modern, 'form', 'form')).headword).toBe('form');
        expect(modern.fetched).toEqual([['form'], ['missing']]);
    });

    it('offers the participle of luire alongside the French pronoun lui', async () => {
        const source = memorySource([
            row('lui', ['him', ['luire', ['past participle']]], 'pron', 'fr-en'),
            row('luire', ['to shine'], 'v', 'fr-en'),
        ]);
        const result = await click(source, 'Le soleil a lui', 'lui', ['fr-en'], 'fr');
        expect(result.kind === 'found' && result.candidates[0].senses.map((s) => s.headword)).toEqual(['lui', 'luire']);
    });

    it('keeps a structured own gloss with a modern meaning ahead of an inflectional redirect', async () => {
        const tag = { tag: 'span', data: { content: 'tag', category: 'archaism' }, content: 'obsolete' };
        const item = (content: unknown) => ({ tag: 'li', content });
        const list = (...items: unknown[]) =>
            ({
                type: 'structured-content',
                content: { tag: 'ol', data: { content: 'glosses' }, content: items },
            }) as const;
        const old = item([tag, 'long ago']);
        const mixed = list(old, item('today'));
        expect(extractGlossMetadata(mixed).obsolete).toBe(false);
        expect(extractGlossMetadata(list(old, item(''), item('Note: see above'))).obsolete).toBe(true);
        expect(extractGlossMetadata({ type: 'structured-content', content: [tag, 'long ago'] }).obsolete).toBe(true);
        const source = memorySource([
            row('form', [mixed, ['lemma', ['plural']]], 'n'),
            row('lemma', ['another meaning'], 'n'),
        ]);
        expect(best(await click(source, 'form', 'form')).headword).toBe('form');
        expect((await analyzeWords(source, ['form'], ['nl-nl'], 'nl'))[0].lemmas).toEqual(['form']);
    });

    it('selects waren as a noun after de and zijn after a subject', async () => {
        const source = memorySource([
            row('waren', ['goederen'], 'n'),
            row('waren', [['zijn', ['plural past indicative']]]),
            row('zijn', ['bestaan'], 'v'),
        ]);
        expect(best(await click(source, 'de waren', 'waren')).definitionTags).toBe('n');
        expect(best(await click(source, 'ze waren thuis', 'waren')).headword).toBe('zijn');
    });

    it('ranks an explicit finite redirect before generic verbs and non-finite redirects', async () => {
        const source = memorySource([
            row(
                'test',
                [
                    'een proef',
                    ['inf', ['infinitive']],
                    ['generic', ['v']],
                    ['part', ['past participle']],
                    ['testen', ['present indicative']],
                ],
                'n'
            ),
            ...['inf', 'generic', 'part', 'testen'].map((term) => row(term, ['beproeven'], 'v')),
        ]);
        expect(best(await click(source, 'hij test', 'test')).headword).toBe('testen');
    });

    it.each(['.', '!', '?'])('ranks rode first after %s while preserving Call-1 keys', async (mark) => {
        const source = memorySource([row('Rode', ['naam'], 'name'), row('rode', ['kleur'], 'adj')]);
        const result = await click(source, 'Klaar' + mark + ' Rode wijn', 'Rode');
        expect(source.fetched[0]).toEqual(['Rode', 'rode', 'Rode wijn']);
        expect(forms(result)).toEqual(['rode', 'Rode']);
    });

    it('preserves separators and limits the normalized definition prefix', () => {
        const gloss = {
            type: 'structured-content',
            content: ['past', { tag: 'br' }, 'participle   of other'],
        } as const;
        expect(leadingGlossText(gloss)).toBe('past participle of other');
        expect(leadingGlossText(gloss, 15)).toBe('past participle');
    });

    it('ignores prototype properties in definition tags', () => {
        expect([...parseDefinitionPos('constructor __proto__ adj')]).toEqual(['adj']);
    });
});
