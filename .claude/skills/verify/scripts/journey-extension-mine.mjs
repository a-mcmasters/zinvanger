//   node journey-extension-mine.mjs [--repo <checkout>] [--ext <build dir>] [--headed]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    args,
    extensionBuild,
    fakeAnkiConnect,
    fixturesDir,
    frameWithButton,
    launchWithExtension,
    openWordCard,
    rememberCaptureTestGrant,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
} from './harness.mjs';

const CUE = 'Ik heb de trein naar Utrecht gemist.'; // 5-8 s in sample.nl.vtt
const FIELDS = ['Sentence', 'Audio', 'Image'];
const LAST_NOTE = 7;
const a = args();
const run = startRun('extension-mine');
const server = await serveFixtures();
const anki = await fakeAnkiConnect({
    decks: ['Mining', 'Mining::Other'],
    models: ['Mining'],
    fields: FIELDS,
    // Note 99 is newer but sits in the subdeck: only a search scoped to Mining (did:1) may skip it
    findNotes: (q) => (q.endsWith(' did:1') ? [LAST_NOTE] : [LAST_NOTE, 99]),
    notesInfo: (ids) =>
        ids.map((id) => ({
            noteId: id,
            modelName: 'Mining',
            tags: [],
            cards: [id * 10],
            fields: Object.fromEntries(FIELDS.map((f, order) => [f, { value: '', order }])),
        })),
});

async function mineAndPress(page, button) {
    await page.evaluate(() => {
        const v = document.querySelector('video');
        v.pause();
        v.currentTime = 6;
    });
    const cueShown = () =>
        page.evaluate(
            (cue) => [...document.querySelectorAll('.asbplayer-subtitles')].some((e) => e.textContent.includes(cue)),
            CUE
        );
    if (!(await waitFor(cueShown, { timeout: 15000 }))) throw new Error('cue never showed');
    const card = await openWordCard(page, CUE, 'trein');
    await card.getByRole('button', { name: 'Mine', exact: true }).click();
    const dialog = await waitFor(() => frameWithButton(page, button), { timeout: 20000 });
    if (!dialog) {
        await page.screenshot({ path: join(run.dir, `no-dialog-${button.replace(/ /g, '-')}.png`) });
        throw new Error('Anki dialog not found');
    }
    const values = () => dialog.locator('input, textarea').evaluateAll((es) => es.map((e) => e.value));
    if (!(await waitFor(async () => (await values()).some((v) => v.endsWith('.mp3')), { timeout: 30000 })))
        throw new Error('the dialog never showed a recorded .mp3');
    run.note(`dialog fields: ${JSON.stringify((await values()).filter(Boolean).slice(0, 5))}`);
    await page.screenshot({ path: join(run.dir, `dialog-before-${button.replace(/ /g, '-')}.png`) });
    await dialog.getByRole('button', { name: button }).click();
    run.note(`clicked "${button}"`);
}

async function openMiningFixture(context) {
    const page = await context.newPage();
    await page.goto(server.url('video.html?audio'));
    await rememberCaptureTestGrant(page);
    await page.getByRole('button', { name: 'Start audio fixture' }).click();
    await page.evaluate(() => window.fixtureReady);
    const zone = page.locator('.asbplayer-drag-zone-initial');
    await zone.waitFor({ state: 'attached', timeout: 20000 });
    const vtt = readFileSync(join(fixturesDir, 'sample.nl.vtt'), 'utf8');
    const dataTransfer = await page.evaluateHandle((text) => {
        const dt = new DataTransfer();
        dt.items.add(new File([text], 'sample.nl.vtt', { type: 'text/vtt' }));
        return dt;
    }, vtt);
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer });
    for (const type of ['dragenter', 'dragover', 'drop']) await zone.dispatchEvent(type, { dataTransfer });
    run.note('dropped sample.nl.vtt on the video');
    return page;
}

let ctx;
let ok = false;
try {
    const ext = extensionBuild(a);
    run.note(`extension: ${ext} (capture: allowlisted ID + <all_urls> test copy)`);
    ctx = await launchWithExtension(ext, run.profile, { headless: !a.headed, capture: true });
    await setExtensionSettings(ctx, ext, {
        ankiConnectUrl: anki.url,
        deck: 'Mining',
        noteType: 'Mining',
        sentenceField: 'Sentence',
        audioField: 'Audio',
        imageField: 'Image',
        streamingCleanScreenshot: false,
    });
    run.note(`settings (storage, setup only): AnkiConnect ${anki.url}, deck Mining`);

    // Export: one addNote, media inline as note.audio / note.picture.
    const exportPage = await openMiningFixture(ctx);
    await mineAndPress(exportPage, 'Export');
    const add = await waitFor(() => anki.requests.find((r) => r.action === 'addNote'), { timeout: 20000 });
    const note = add?.params.note;
    run.note(`addNote: ${JSON.stringify(note)}`);
    await exportPage.waitForTimeout(1000); // a duplicate export would show up here
    const addNotes = anki.requests.filter((r) => r.action === 'addNote').length;
    const exportOk =
        addNotes === 1 &&
        note?.deckName === 'Mining' &&
        note.fields.Sentence === CUE &&
        note.audio?.[0]?.bytes > 0 &&
        note.audio[0].fields.includes('Audio') &&
        note.picture?.[0]?.bytes > 0 &&
        note.picture[0].fields.includes('Image');
    run.note(`export: ${exportOk ? 'ok' : 'WRONG'}`);

    // Update Last Card: media uploaded with storeMediaFile, then updateNoteFields on the note findNotes returned.
    await exportPage.close();
    const updatePage = await openMiningFixture(ctx);
    const start = anki.requests.length;
    await mineAndPress(updatePage, 'Update Last Card');
    const since = () => anki.requests.slice(start);
    await waitFor(() => since().some((r) => r.action === 'updateNoteFields'), { timeout: 20000 });
    await updatePage.waitForTimeout(1000); // a duplicate update would show up here
    const media = since()
        .filter((r) => r.action === 'storeMediaFile')
        .map((r) => r.params);
    const update = since().find((r) => r.action === 'updateNoteFields')?.params.note;
    run.note(
        `findNotes: ${JSON.stringify(
            since()
                .filter((r) => r.action === 'findNotes')
                .map((r) => r.params.query)
        )}`
    );
    run.note(`storeMediaFile: ${JSON.stringify(media)}`);
    run.note(`updateNoteFields: ${JSON.stringify(update)}`);
    const audioFile = media.find((m) => m.filename?.endsWith('.mp3'))?.filename;
    const imageFile = media.find((m) => m.filename?.endsWith('.jpeg'))?.filename;
    const updateOk =
        Boolean(audioFile && imageFile) &&
        update?.id === LAST_NOTE &&
        update.fields.Sentence === CUE &&
        media.length === 2 &&
        media.every((m) => m.bytes > 0) &&
        update.fields.Audio === `[sound:${audioFile}]` &&
        update.fields.Image === `<img src="${imageFile}">`;
    run.note(`update last card: ${updateOk ? 'ok' : 'WRONG'}`);

    // Whole-run write counts, once the second dialog has closed: exactly one note created and one note updated.
    if (!(await waitFor(async () => !(await frameWithButton(updatePage, 'Update Last Card')), { timeout: 15000 })))
        throw new Error('the Update Last Card dialog never closed');
    await updatePage.waitForTimeout(1000);
    const count = (action) => anki.requests.filter((r) => r.action === action).length;
    const writesOk = count('addNote') === 1 && count('updateNoteFields') === 1;
    run.note(`writes in the whole run: addNote ${count('addNote')}, updateNoteFields ${count('updateNoteFields')}`);
    ok = exportOk && updateOk && writesOk;
} catch (error) {
    run.note(`error: ${error.stack ?? error}`);
} finally {
    // Each step runs even if an earlier one fails.
    for (const step of [() => ctx?.close(), () => server.close(), () => anki.close()])
        await Promise.resolve()
            .then(step)
            .catch((e) => run.note(`cleanup: ${e.message}`));
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
