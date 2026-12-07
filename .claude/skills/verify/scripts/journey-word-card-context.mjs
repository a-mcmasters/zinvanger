// Journey: choose a meaning, show dictionary details, and mine Dutch nouns with and without their articles.
//   node journey-word-card-context.mjs [--repo <checkout>] [--ext <build dir>]
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
    args,
    extensionBuild,
    extensionId,
    extFrame,
    repoRoot,
    fakeAnkiConnect,
    launchWithExtension,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
} from './harness.mjs';

const a = args();
const repo = repoRoot(a);
const require = createRequire(join(repo, 'common/package.json'));
const { strToU8, zipSync } = require('fflate');
const extension = extensionBuild(a);
const run = startRun('contextual-word-card');
const title = 'Dutch bank fixture';
const matching = 'instelling die geld uitleent';
const alternate = 'meubel om op te zitten';
const cueText = 'Ik haal geld bij de bank.';
const nounCue = 'De portier ziet twee huizen en betaalt de volle mep.';
const takesCall = 'to pick up or answer (the phone or horn)';
const recordsSound = 'to record';
const exportCard = 3;
const gloss = {
    type: 'structured-content',
    content: [
        {
            tag: 'details',
            data: { content: 'details-entry-Grammar' },
            content: [{ tag: 'summary', content: 'Grammar' }, 'noun'],
        },
        {
            tag: 'details',
            data: { content: 'details-entry-Etymology' },
            content: [{ tag: 'summary', content: 'Etymology' }, 'word history'],
        },
        {
            tag: 'ol',
            data: { content: 'glosses' },
            content: [
                { tag: 'li', content: alternate },
                { tag: 'li', content: matching },
            ],
        },
    ],
};
const zip = zipSync({
    'index.json': strToU8(
        JSON.stringify({ title, revision: '1', format: 3, sourceLanguage: 'nl', targetLanguage: 'nl' })
    ),
    'term_bank_1.json': strToU8(
        JSON.stringify([
            ['bank', '', 'n', '', 0, [gloss], 0, ''],
            ['huizen', '', '', '', 0, [['huis', ['plural']]], 0, ''],
            ['huis', '', 'n neut', '', 0, ['house'], 0, ''],
            ['portier', '', 'n masc', '', 0, ['doorman'], 0, ''],
            ['portier', '', 'n neut', '', 0, ['car door'], 0, ''],
            ['de volle mep', '', 'n idio masc uncount', '', 0, ['the full price'], 0, ''],
            ['neemt', '', '', '', 0, [['nemen', ['v']]], 0, ''],
            ['nemen', '', 'v', '', 0, ['to take'], 0, ''],
            ['op', '', 'prep', '', 0, ['on'], 0, ''],
            ['neemt op', '', '', '', 0, [['opnemen', ['v']]], 0, ''],
            ['opnemen', '', 'v', '', 0, ['to pick up, to raise', takesCall, recordsSound], 0, ''],
            ['belt', '', '', '', 0, [['bellen', ['v']]], 0, ''],
            ['bellen', '', 'v', '', 0, ['to ring'], 0, ''],
            ['belt op', '', '', '', 0, [['opbellen', ['v']]], 0, ''],
            ['opbellen', '', 'v', '', 0, ['to call by telephone'], 0, ''],
        ])
    ),
});

const server = await serveFixtures();
const anki = await fakeAnkiConnect({ fields: ['Word', 'Sentence', 'Definition'] });
let ctx;
let ok = false;
try {
    ctx = await launchWithExtension(extension, run.profile);
    await setExtensionSettings(ctx, extension, {
        ankiConnectUrl: anki.url,
        deck: 'Default',
        noteType: 'Basic',
        wordField: 'Word',
        sentenceField: 'Sentence',
        definitionField: 'Definition',
        clickToMineDefaultAction: exportCard,
        streamingRecordMedia: false,
        streamingTakeScreenshot: false,
    });
    const settings = await ctx.newPage();
    await settings.goto('chrome-extension://' + extensionId(extension) + '/options.html');
    const lookupSettings = settings.locator('#word-lookup');
    await lookupSettings.getByRole('combobox').first().click();
    await settings.getByRole('option', { name: 'Built-in dictionaries' }).click();
    await lookupSettings.locator('input[type="file"][multiple]').setInputFiles({
        name: 'bank-context.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(zip),
    });
    await lookupSettings.getByText(title, { exact: true }).waitFor({ timeout: 15000 });
    const language = lookupSettings.locator('input[role=combobox]');
    await language.fill('nl');
    await language.press('Tab');
    await settings.reload();
    await lookupSettings.getByRole('combobox', { name: 'Built-in dictionaries' }).count();
    await lookupSettings.getByText(title, { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await lookupSettings.locator('input[role=combobox]').inputValue(), 'nl');
    run.note('Imported a fixture dictionary and selected Dutch in the extension options.');

    const page = await ctx.newPage();
    await page.goto(server.url('video.html'));
    await page.evaluate(() => window.fixtureReady);
    const zone = page.locator('.asbplayer-drag-zone-initial');
    await zone.waitFor({ state: 'attached', timeout: 20000 });
    const vtt = [
        'WEBVTT',
        '00:00:00.000 --> 00:00:00.500\nDe telefoon gaat over.',
        '00:00:00.500 --> 00:00:01.000\nHij neemt op.',
        '00:00:01.000 --> 00:00:01.500\nGoed.',
        '00:00:01.500 --> 00:00:02.000\nTest de microfoon. Eén, twee.',
        '00:00:02.000 --> 00:00:02.500\nHij neemt op.',
        '00:00:02.500 --> 00:00:02.800\nZe belt haar broer',
        '00:00:02.800 --> 00:00:03.100\nop',
        '00:00:03.100 --> 00:00:03.500\nDaarna gaat ze weg.',
        '00:00:03.500 --> 00:00:04.000\nZe belt haar broer',
        '00:00:04.000 --> 00:00:04.500\nop',
        '00:00:04.500 --> 00:00:05.000\nkantoor.',
        `00:00:05.000 --> 00:00:08.000\n${cueText}`,
        `00:00:08.000 --> 00:00:12.000\n${nounCue}\n`,
    ].join('\n\n');
    const dataTransfer = await page.evaluateHandle((vtt) => {
        const dt = new DataTransfer();
        dt.items.add(new File([vtt], 'context.nl.vtt', { type: 'text/vtt' }));
        return dt;
    }, vtt);
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer });
    for (const type of ['dragenter', 'dragover', 'drop']) await zone.dispatchEvent(type, { dataTransfer });
    const seek = (seconds) =>
        page.evaluate(async (time) => {
            const v = document.querySelector('video');
            v.pause();
            const seeked = new Promise((resolve) => v.addEventListener('seeked', resolve, { once: true }));
            v.currentTime = time;
            await seeked;
        }, seconds);
    const wordPoint = async (cue, word) => {
        const subtitle = page.locator('.asbplayer-subtitles').getByText(cue, { exact: true }).first();
        await subtitle.waitFor({ timeout: 15000 });
        return subtitle.evaluate((e, word) => {
            const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const start = node.textContent.indexOf(word);
                if (start < 0) continue;
                const range = new Range();
                range.setStart(node, start);
                range.setEnd(node, start + word.length);
                const r = range.getBoundingClientRect();
                return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
            }
            throw new Error(`No ${word} token in visible cue`);
        }, word);
    };
    const clickWord = async (cue, word) => {
        const { x, y } = await wordPoint(cue, word);
        await page.mouse.click(x, y);
    };
    await seek(6);
    await clickWord(cueText, 'bank');
    const card = await waitFor(() => extFrame(page, 'living-subtitle'));
    const selected = card.getByRole('radio');
    await selected.first().waitFor({ timeout: 10000 });
    const actual = await selected.allTextContents();
    run.note('Clicked bank in the Dutch cue. Best Matches: ' + JSON.stringify(actual));
    assert.equal(actual.length, 1);
    assert.equal(await card.getByRole('button', { name: /^(Add|Remove) ·/ }).count(), 0);
    assert.equal(await card.getByRole('button', { name: 'Show selected', exact: true }).count(), 0);
    assert.ok(actual[0].includes(matching));
    assert.ok(!actual[0].includes(alternate));
    assert.equal(await card.getByText('Etymology', { exact: true }).count(), 0);
    assert.equal(await card.getByText('Grammar', { exact: true }).count(), 0);
    await page.screenshot({ path: join(run.dir, 'best-contextual-meaning.png') });
    await card.getByRole('button', { name: 'All meanings', exact: true }).click();
    await card.getByText(alternate, { exact: true }).waitFor();
    assert.equal(await selected.count(), 2);
    run.note('All meanings retained both definitions.');
    await selected.filter({ hasText: alternate }).click();
    await card.getByRole('button', { name: 'Best matches', exact: true }).click();
    assert.equal(await selected.count(), 1);
    assert.ok((await selected.first().textContent()).includes(alternate));
    assert.equal(await selected.first().getAttribute('aria-checked'), 'true');
    run.note('Collapsing kept the explicitly selected meaning active for Mine.');
    await card.getByRole('button', { name: /close/i }).click();

    await settings.bringToFront();
    const details = lookupSettings.getByLabel(/grammar and etymology/i);
    await details.check();
    await settings.reload();
    assert.equal(await details.isChecked(), true);
    await page.bringToFront();
    await clickWord(cueText, 'bank');
    await card.getByText('Etymology', { exact: true }).waitFor();
    await card.getByText('Grammar', { exact: true }).waitFor();
    run.note('The option persisted after reload and restored both sections on the video.');
    await page.screenshot({ path: join(run.dir, 'details-enabled.png') });
    await card.getByRole('button', { name: /close/i }).click();

    const mineSelection = async (word, definition) => {
        const start = anki.requests.length;
        await card.getByRole('button', { name: 'Mine', exact: true }).click();
        const add = await waitFor(() => anki.requests.slice(start).find((r) => r.action === 'addNote'));
        assert.deepEqual(add?.params.note.fields, {
            Word: word,
            Sentence: nounCue,
            ...(definition && { Definition: definition }),
        });
        run.note(`AnkiConnect addNote received ${JSON.stringify(add.params.note.fields)}`);
        await card.getByRole('button', { name: /close/i }).click();
    };
    const clickHouses = async () => {
        await clickWord(nounCue, 'huizen');
        const houses = card.getByRole('dialog', { name: 'huizen' });
        await houses.getByText('het huis', { exact: true }).waitFor();
    };
    await settings.bringToFront();
    await details.uncheck();
    await page.bringToFront();
    await seek(9);
    await clickHouses();
    await page.screenshot({ path: join(run.dir, 'dutch-noun-article.png') });
    await mineSelection('huizen', '<i>huis</i><br>house');

    await settings.bringToFront();
    const articles = lookupSettings.getByLabel('Use Dutch articles in the Anki Word field');
    assert.equal(await articles.isChecked(), false);
    await articles.check();
    await settings.reload();
    assert.equal(await articles.isChecked(), true);
    await page.bringToFront();
    await clickHouses();
    await mineSelection('het huis', '<i>huis</i><br>house');

    await clickWord(nounCue, 'portier');
    await card.getByText('de portier', { exact: true }).waitFor();
    const heading = card.getByRole('dialog', { name: 'portier' }).locator('strong').first();
    assert.equal((await heading.textContent()).trim(), 'de portier');
    await card.getByRole('button', { name: 'All meanings', exact: true }).click();
    await selected.filter({ hasText: 'car door' }).click();
    await card.getByText('het portier', { exact: true }).waitFor();
    await mineSelection('het portier', 'car door');

    await clickWord(nounCue, 'mep');
    const idiom = card.getByRole('dialog', { name: 'mep' });
    await idiom.getByRole('radio').first().waitFor();
    assert.equal((await idiom.locator('strong').first().textContent()).trim(), 'mep → de volle mep');
    await mineSelection('de volle mep', 'the full price');

    await clickWord(nounCue, 'mep');
    await page.keyboard.down('Shift');
    try {
        await clickWord(nounCue, 'de');
    } finally {
        await page.keyboard.up('Shift');
    }
    const phrase = card.getByRole('dialog', { name: 'de volle mep', exact: true });
    await phrase.getByRole('radio').first().waitFor();
    await mineSelection('de volle mep', 'the full price');

    const from = await wordPoint(nounCue, 'twee');
    const to = await wordPoint(nounCue, 'huizen');
    await page.addStyleTag({ content: '::selection { background-color: rgb(0, 100, 255); }' });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
    const miss = card.getByRole('dialog', { name: 'twee huizen', exact: true });
    await miss.getByText('No meaning found', { exact: true }).waitFor();
    const selectionAppearance = () => {
        const selection = getSelection();
        const node = selection?.getRangeAt(0).startContainer;
        const selectedElement = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        return {
            text: selection?.toString(),
            background: selectedElement && getComputedStyle(selectedElement, '::selection').backgroundColor,
            wordHighlight: CSS.highlights.get('asbplayer-living-subtitle-word')?.size,
        };
    };
    const draggedText = await page.evaluate(selectionAppearance);
    assert.ok(draggedText.text?.trim());
    assert.ok(draggedText.wordHighlight > 0);
    assert.equal(draggedText.background, 'rgba(0, 0, 0, 0)');
    await page.evaluate(() => {
        document.addEventListener(
            'copy',
            (event) => {
                event.preventDefault();
                document.documentElement.dataset.copiedSelection = getSelection()?.toString();
            },
            { once: true }
        );
    });
    await page.keyboard.press('Control+c');
    assert.equal(await page.locator('html').getAttribute('data-copied-selection'), draggedText.text);
    assert.equal(await miss.getByRole('button', { name: 'Translate in context' }).count(), 0);
    await mineSelection('twee huizen');

    await clickWord(nounCue, 'hu');
    await card.getByRole('dialog', { name: 'huizen', exact: true }).getByRole('radio').first().waitFor();
    const firstLetters = await wordPoint(nounCue, 'por');
    const lastLetters = await wordPoint(nounCue, 'ier');
    await page.mouse.move(firstLetters.x, firstLetters.y);
    await page.mouse.down();
    await page.mouse.move(lastLetters.x, lastLetters.y, { steps: 8 });
    await page.mouse.up();
    assert.ok(await waitFor(() => page.evaluate(() => !CSS.highlights.get('asbplayer-living-subtitle-word')?.size)));
    const partial = await page.evaluate(selectionAppearance);
    assert.ok(partial.text && partial.text.length < 'portier'.length && 'portier'.includes(partial.text));
    assert.equal(partial.background, 'rgba(98, 49, 185, 0.45)');
    run.note(
        'Clicked huizen inside the previous drag, then dragged part of portier. Only the newly selected letters were highlighted.'
    );

    for (const [time, cue, clicked, expected] of [
        [0.75, 'Hij neemt op.', 'neemt', takesCall],
        [2.25, 'Hij neemt op.', 'neemt', recordsSound],
        [2.65, 'Ze belt haar broer', 'belt', 'to call by telephone'],
        [2.95, 'op', 'op', 'to call by telephone'],
        [3.75, 'Ze belt haar broer', 'belt', 'to ring'],
        [4.25, 'op', 'op', 'on'],
    ]) {
        await seek(time);
        await clickWord(cue, clicked);
        const dialog = card.getByRole('dialog', { name: clicked, exact: true });
        await dialog.getByRole('radio').getByText(expected, { exact: true }).waitFor();
        run.note(`At ${time}s, clicking ${clicked} in “${cue}” selected “${expected}”.`);
        await dialog.getByRole('button', { name: /close/i }).click();
    }

    ok = true;
} catch (error) {
    run.note(String(error.stack ?? error));
} finally {
    await ctx?.close();
    await anki.close();
    server.close();
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
