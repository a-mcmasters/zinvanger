/** @jest-environment node */
// Real WTY Dutch archives. Run with WTY_DIR set to the folder holding wty-nl-nl.zip and wty-nl-en.zip.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { asbLog } from '@project/common/util/log';
import { beforeAll, describe, expect, it } from '@jest/globals';
import { analyzeWords, lookup, splitWords } from '@project/common/term-dictionary/lookup';
import type { Candidate, LookupResult, TermRow, TermSource } from '@project/common/term-dictionary/lookup';
import { senseHtml } from '@project/common/term-dictionary/render';
import { openArchive } from '@project/common/term-dictionary/archive';
import heldOut from '@project/common/term-dictionary/fixtures/nl-held-out.json';

const dir = process.env.WTY_DIR;
const dictionaries = ['wty-nl-nl', 'wty-nl-en'];

// The spike's Dutch click cases: [line, clicked word, acceptable first lemmas].
const devCases: [string, string, string][] = [
    ['Ik ging naar huis.', 'ging', 'gaan'],
    ['Hij liep weg.', 'liep', 'lopen|weglopen'],
    ['Het is goed.', 'Het', 'het'],
    ['De kat slaapt.', 'De', 'de'],
    ['Ga je mee?', 'Ga', 'gaan|meegaan'],
    ['Ja, dat klopt.', 'Ja', 'ja'],
    ['Kom hier!', 'Kom', 'komen'],
    ["Ik werk 's avonds.", "'s", "'s avonds"],
    ["Ik heb 'n idee.", "'n", "'n"],
    ['Het is z’n eigen schuld.', 'z’n', "z'n"],
    ['Ik ben op zoek naar haar.', 'op', 'op zoek|op zoek naar'],
    ['Ik ben op zoek naar haar.', 'zoek', 'op zoek|zoek|zoeken'],
    ['Wat is er aan de hand?', 'aan', 'aan de hand'],
    ['Dat is beter.', 'beter', 'goed|beter'],
    ['Ze hebben twee handen.', 'handen', 'hand'],
    ['Ik heb het gedaan.', 'gedaan', 'doen|gedaan'],
    ['We zijn gegaan.', 'gegaan', 'gaan'],
    ['Hij zei niets.', 'zei', 'zeggen'],
    ['Ze werkten hard.', 'werkten', 'werken'],
    ['Het huisje is klein.', 'huisje', 'huis|huisje'],
];

function memorySource(rowsByTerm: Map<string, TermRow[]>): TermSource {
    return {
        async get(terms) {
            return new Map(terms.filter((t) => rowsByTerm.has(t)).map((t) => [t, rowsByTerm.get(t)!]));
        },
    };
}

const click = (source: TermSource, cue: string, word: string) => {
    const start = cue.indexOf(word);
    if (start < 0) throw new Error(`${word} is not in ${cue}`);
    return lookup(source, { cue, span: { start, end: start + word.length }, dictionaries, language: 'nl' });
};

const candidates = (result: LookupResult): readonly Candidate[] => (result.kind === 'found' ? result.candidates : []);

function score(result: LookupResult, expected: string) {
    const accepted = expected.split('|');
    const [top] = candidates(result);
    const first = top !== undefined && (accepted.includes(top.form) || accepted.includes(top.senses[0].headword));
    const offered = candidates(result).some(
        (c) => accepted.includes(c.form) || c.senses.some((s) => accepted.includes(s.headword))
    );
    return { first, offered, top: top && `${top.form} -> ${top.senses[0].headword}` };
}

async function report(source: TermSource, name: string, cases: { line: string; word: string; expected: string }[]) {
    const rows = [];
    for (const { line, word, expected } of cases) {
        rows.push({ word, expected, ...score(await click(source, line, word), expected) });
    }
    const first = rows.filter((r) => r.first).length;
    const offered = rows.filter((r) => r.offered).length;
    asbLog(
        'term-dictionary',
        `${name}: first ${first}/${rows.length}, offered ${offered}/${rows.length}\n` +
            rows
                .filter((r) => !r.first)
                .map(
                    (r) =>
                        `  ${r.offered ? 'offered' : 'MISSING'} ${r.word} (want ${r.expected}) got ${r.top ?? 'miss'}`
                )
                .join('\n')
    );
    return { first, offered, total: rows.length };
}

(dir ? describe : describe.skip)('WTY Dutch archives', () => {
    let source: TermSource;

    beforeAll(() => {
        const rowsByTerm = new Map<string, TermRow[]>();
        let peakRss = process.memoryUsage().rss;
        const timings = [];
        for (const dictionary of dictionaries) {
            const started = performance.now();
            const archive = openArchive(new Uint8Array(readFileSync(path.join(dir!, `${dictionary}.zip`))));
            let rows = 0;
            for (const bank of archive.banks()) {
                if (bank.kind !== 'terms') continue;
                for (const entry of bank.entries) {
                    const list = rowsByTerm.get(entry.term);
                    const row = { ...entry, dictionary: archive.index.title };
                    if (list) list.push(row);
                    else rowsByTerm.set(entry.term, [row]);
                }
                rows += bank.entries.length;
                peakRss = Math.max(peakRss, process.memoryUsage().rss);
            }
            timings.push(`${dictionary}: ${rows} rows in ${Math.round(performance.now() - started)} ms`);
        }
        asbLog(
            'term-dictionary',
            `${timings.join(', ')}; peak RSS ${Math.round(peakRss / 2 ** 20)} MB (sampled per bank)`
        );
        source = memorySource(rowsByTerm);
    }, 600_000);

    it('resolves the cases the spec names', async () => {
        const top = async (line: string, word: string) => candidates(await click(source, line, word))[0];
        expect((await top('Ik ging naar huis.', 'ging')).lemmas).toEqual(['gaan']);
        expect((await top('Hij liep weg.', 'liep')).lemmas).toEqual(['weglopen']); // `weg` ends the clause
        const beter = await top('Dat is beter.', 'beter');
        expect(beter.lemmas).toEqual(['beter']);
        expect(beter.senses.some((s) => s.headword === 'goed' && s.via === 'beter')).toBe(true);
        expect((await top('Het is goed.', 'goed')).lemmas).toEqual(['goed']);
        expect((await top('Het is goed.', 'Het')).form).toBe('het');
        expect((await top('Ga je mee?', 'Ga')).form).toBe('ga mee'); // lowercased at the line start, `mee` ends the clause
        expect((await top('Ga je mee?', 'Ga')).lemmas).toEqual(['meegaan']);
        expect((await top('Ga naar huis.', 'Ga')).form).toBe('ga');
        expect((await top('Ja, dat klopt.', 'Ja')).form).toBe('ja');
        expect((await top("Ik werk 's avonds.", "'s")).form).toBe("'s avonds");
        expect((await top("Ik heb 'n idee.", "'n")).form).toBe("'n");
        expect((await top('Het is z’n eigen schuld.', 'z’n')).form).toBe("z'n");
        const zoek = candidates(await click(source, 'Ik ben op zoek naar haar.', 'zoek')).map((c) => c.form);
        expect(zoek).toContain('op zoek');
        const aan = candidates(await click(source, 'Wat is er aan de hand?', 'aan')).map((c) => c.form);
        expect(aan.slice(0, 2)).toEqual(['wat is er aan de hand', 'aan de hand']);
    });

    it('reads the articles of Dutch noun senses from the WTY headwords', async () => {
        const sensesFor = async (word: string) => candidates(await click(source, word, word)).flatMap((c) => c.senses);
        expect(await sensesFor('huizen')).toContainEqual(
            expect.objectContaining({ headword: 'huis', via: 'huizen', dutchArticle: 'het' })
        );
        expect(await sensesFor('fiets')).toContainEqual(
            expect.objectContaining({ headword: 'fiets', dutchArticle: 'de' })
        );
        const portier = await sensesFor('portier');
        expect(portier).toContainEqual(
            expect.objectContaining({ headword: 'portier', definitionTags: 'n masc', dutchArticle: 'de' })
        );
        expect(portier).toContainEqual(
            expect.objectContaining({ headword: 'portier', definitionTags: 'n neut', dutchArticle: 'het' })
        );
    });

    it('keeps the modern verb meaning of beelden alongside its obsolete meaning in wty-nl-en', async () => {
        const [analysis] = await analyzeWords(source, ['beelden'], ['wty-nl-en'], 'nl');
        expect(analysis.lemmas).toEqual(['beelden']);
    });

    it('offers a separable verb split around other words first', async () => {
        const best = async (line: string, word: string) => {
            const result = await click(source, line, word);
            if (result.kind !== 'found') return 'miss';
            const { candidate, sense } = result.bestMatches![0];
            const { form, senses } = result.candidates[candidate];
            return `${form} -> ${senses[sense].headword}`;
        };
        expect(await best('Ik zoek het woord op.', 'zoek')).toBe('zoek op -> opzoeken');
        expect(await best('Wij spreken morgen af.', 'spreken')).toBe('spreken af -> afspreken');
        // `af` does not end the clause: the adjacent pair is offered, below the verb, as `ging nach Hause` needs.
        const spraken = await click(source, 'Ze spraken af om acht uur.', 'spraken');
        expect(candidates(spraken).map((c) => c.form)).toContain('spraken af');
        expect(await best('We spreken af.', 'spreken')).toBe('spreken af -> afspreken');
        expect(await best('Ik ga op vakantie.', 'ga')).not.toContain('opgaan');
    });

    it('suggests a different single WTY sense for a financial bank and a living-room couch', async () => {
        const suggested = async (cue: string) => {
            const result = await click(source, cue, 'bank');
            if (result.kind !== 'found') throw new Error('Expected bank to be found');
            expect(result.bestMatches).toHaveLength(1);
            const { candidate, sense } = result.bestMatches![0];
            expect(result.candidates[candidate].senses.length).toBeGreaterThan(1);
            return senseHtml(result.candidates[candidate].senses[sense]);
        };
        expect(await suggested('Ik moet naar de bank om geld op te nemen.')).toContain(
            'a bank (financial institution)'
        );
        expect(await suggested('Een nieuwe bank voor de woonkamer.')).toContain('couch');
        const sofa = await suggested('Ze zaten op de bank naar de tv te kijken.');
        expect(sofa).toContain('comfortabel bekleed meubelstuk');
        expect(sofa).not.toContain('harde langwerpige constructie');
    });

    it('reports the spike cases and the held-out set', async () => {
        const dev = await report(
            source,
            'spike nl cases',
            devCases.map(([line, word, expected]) => ({ line, word, expected }))
        );
        const held = await report(source, 'held-out nl', heldOut.cases);
        expect(dev.offered).toBe(dev.total);
        expect(held.total).toBe(48);
        // 32 (31 before the split-verb pair): own meanings rank above redirected ones, so `terugkeert` shows its
        // nl-en meaning before `terugkeren`.
        expect(held.first).toBeGreaterThanOrEqual(32);
        expect(held.offered).toBeGreaterThanOrEqual(47);

        const latencies = [];
        for (let i = 0; i < 5; i++) {
            for (const { line, word } of heldOut.cases) {
                const started = performance.now();
                await click(source, line, word);
                latencies.push(performance.now() - started);
            }
        }
        latencies.sort((a, b) => a - b);
        asbLog(
            'term-dictionary',
            `warm in-memory lookup p95 ${latencies[Math.floor(latencies.length * 0.95)].toFixed(2)} ms`
        );
    });

    it('analyzes subtitle words for annotations with the lemmas the word card gives', async () => {
        const lemmasOf = async (words: string[]) =>
            (await analyzeWords(source, words, dictionaries, 'nl')).map((a) => a.lemmas);
        const words = ['ging', 'Het', 'Ga', 'Kom', 'Ja', 'goed', 'beter', 'gegaan', 'zei', 'werkten', "'n", 'z’n'];
        const lemmas = Object.fromEntries((await lemmasOf(words)).map((l, i) => [words[i], l]));
        expect(lemmas).toMatchObject({
            ging: ['gaan'],
            Het: ['het'],
            Kom: ['kom'], // `kom` (bowl) has its own meanings, so the spec's rule keeps it; see the S15 log
            Ja: ['ja'],
            goed: ['goed'], // not `beter`, though the two redirect to each other
            beter: ['beter'],
            gegaan: expect.arrayContaining(['gaan']),
            zei: expect.arrayContaining(['zeggen']),
            werkten: expect.arrayContaining(['werken']),
            "'n": ["'n"],
            'z’n': ["z'n"],
        });
        expect(lemmas.Ga).toContain('gaan');

        // The held-out clicks: annotations analyze the word alone, the card also offers phrases around it.
        const cases = heldOut.cases;
        const analyzed = await lemmasOf(cases.map((c) => c.word));
        let expected = 0;
        let sameAsCard = 0;
        const differences = [];
        for (const [i, { line, word, expected: want }] of cases.entries()) {
            if (want.split('|').some((lemma) => analyzed[i].includes(lemma))) expected++;
            const card = candidates(await click(source, line, word)).find((c) => !c.form.includes(' '));
            if (JSON.stringify(card?.lemmas ?? []) === JSON.stringify(analyzed[i])) {
                sameAsCard++;
            } else {
                differences.push(
                    `  ${word}: card ${card?.lemmas.join('|') ?? 'miss'}, annotation ${analyzed[i].join('|')}`
                );
            }
        }
        const lineWords = cases.flatMap((c) => splitWords(c.line).map((w) => w.text));
        const started = performance.now();
        const lineAnalyses = await analyzeWords(source, lineWords, dictionaries, 'nl');
        const elapsed = performance.now() - started;
        const misses = lineWords.filter((_, i) => lineAnalyses[i].lemmas.length === 0);
        asbLog(
            'term-dictionary',
            `annotations held-out nl: expected lemma ${expected}/${cases.length}, same lemmas as the card ` +
                `${sameAsCard}/${cases.length}; ${lineWords.length} line words analyzed in ${elapsed.toFixed(1)} ms ` +
                `(in memory), ${misses.length} without lemmas: ${misses.join(', ')}\n${differences.join('\n')}`
        );
        expect(sameAsCard).toBe(cases.length);
        // 32: a form with its own meanings is its own lemma, so `heeft`, `staat` and `moet` miss `hebben`, `staan`, `moeten`.
        expect(expected).toBeGreaterThanOrEqual(32);
    });
});
