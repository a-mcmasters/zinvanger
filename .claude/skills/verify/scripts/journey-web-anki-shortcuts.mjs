import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import {
    args,
    extensionBuild,
    fakeAnkiConnect,
    fixturesDir,
    repoRoot,
    startRun,
    waitFor,
    withBrave,
} from './harness.mjs';

const options = args();
const root = repoRoot(options);
const client = join(root, 'client');
const require = createRequire(join(client, 'package.json'));
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
const run = startRun('web-anki-shortcuts');
const firstCue = 'Goedemorgen, hoe gaat het met je?';
const rejection = 'The test deck rejected this note';

let app;
let anki;
let browser;
let ok = false;

async function checkShortcuts(context) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.addInitScript((url) => {
        localStorage.setItem('ankiConnectUrl', url);
        localStorage.setItem('deck', 'Default');
        localStorage.setItem('noteType', 'Basic');
        localStorage.setItem('sentenceField', 'Front');
    }, anki.url);
    let rejectExport = true;
    await page.route(anki.url + '/**', (route) => {
        if (rejectExport && route.request().postDataJSON()?.action === 'addNote') {
            return route.fulfill({ json: { result: null, error: rejection } });
        }
        return route.continue();
    });
    await page.goto(app.resolvedUrls.local[0]);
    await page.locator('input[type="file"]').first().setInputFiles(join(fixturesDir, 'sample.nl.vtt'));
    const row = page.getByRole('row').filter({ hasText: firstCue });
    await row.waitFor();
    await row.click();
    const position = () => page.locator('tr.Mui-selected').getAttribute('data-item-index');
    const at = (index) => waitFor(async () => (await position()) === index, { timeout: 5000 });
    assert.ok(await at('0'), 'First cue should be selected');
    const dialog = page.getByRole('dialog');
    const button = (name) => dialog.getByRole('button', { name, exact: true });
    const open = async () => {
        await row.getByRole('button').click();
        await button('Export').waitFor();
    };
    async function seekWhileOpen(action, request) {
        const response = page.waitForResponse(
            (response) => response.url() === anki.url + '/' && response.request().postDataJSON()?.action === request
        );
        await button(action).click();
        await response;
        if (action === 'Export') await page.getByText(rejection, { exact: false }).first().waitFor();
        await dialog.getByRole('button', { name: action, exact: true, disabled: false }).focus();
        const before = await position();
        await page.keyboard.press('ArrowRight');
        const moved = await waitFor(async () => (await position()) !== before, { timeout: 800, step: 25 });
        const after = await position();
        run.note(`${action} with dialog open: cue ${Number(before) + 1} to cue ${Number(after) + 1}`);
        assert.equal(await dialog.isVisible(), true);
        await page.screenshot({ path: join(run.dir, `${request}.png`) });
        return !moved;
    }
    await open();
    const failedExportHeld = await seekWhileOpen('Export', 'addNote');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    const nextAfterCancel = String(Number(await position()) + 1);
    await page.keyboard.press('ArrowRight');
    assert.ok(await at(nextAfterCancel), 'Cancel should restore seeking');

    await row.click();
    assert.ok(await at('0'));
    await open();
    const guiHeld = await seekWhileOpen('Open in Anki', 'guiAddCards');
    rejectExport = false;
    await button('Export').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(anki.requests.some((r) => r.action === 'addNote' && r.params.note.fields.Front === firstCue));
    const nextAfterExport = String(Number(await position()) + 1);
    await page.keyboard.press('ArrowRight');
    assert.ok(await at(nextAfterExport), 'Successful export should restore seeking');

    await open();
    await button('Update Last Card').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(anki.requests.some((r) => r.action === 'updateNoteFields'));
    const previousAfterUpdate = String(Number(await position()) - 1);
    await page.keyboard.press('ArrowLeft');
    assert.ok(await at(previousAfterUpdate), 'Update Last Card should restore seeking');
    run.note('Cancel, Export and Update Last Card restored subtitle seeking.');
    assert.deepEqual({ failedExportHeld, guiHeld }, { failedExportHeld: true, guiHeld: true });
}

try {
    process.chdir(client);
    app = await createServer({ server: { host: '127.0.0.1', port: 0, open: false, ws: false } });
    await app.listen(0);
    anki = await fakeAnkiConnect({
        findNotes: () => [1],
        notesInfo: () => [
            { noteId: 1, modelName: 'Basic', tags: [], fields: { Front: { value: firstCue, order: 0 } } },
        ],
    });
    if (options.brave) {
        await withBrave(extensionBuild(options), checkShortcuts);
    } else {
        browser = await chromium.launch({ channel: 'chromium' });
        await checkShortcuts(await browser.newContext());
    }
    ok = true;
} catch (error) {
    run.note(String(error.stack ?? error));
} finally {
    await browser?.close();
    anki?.close();
    await app?.close();
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
