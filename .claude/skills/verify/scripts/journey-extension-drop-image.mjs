// Mine a subtitle in the extension and verify that Anki receives each replacement image.
// Run with --brave to use the installed Brave executable with a throwaway profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
    args,
    extensionBuild,
    fakeAnkiConnect,
    frameWithButton,
    launchWithExtension,
    openAudioMiningFixture,
    openWordCard,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
    withBrave,
} from './harness.mjs';

const cue = 'Ik heb de trein naar Utrecht gemist.';
const a = args();
const run = startRun('extension-drop-image');
const ext = extensionBuild(a);
let server;
let anki;
let ok = false;

async function browserImageDrag(context, fallbackUrl, pictureUrl) {
    const source = await context.newPage();
    try {
        const sourceUrl = new URL('/drag-source.html', pictureUrl).href;
        await source.route(sourceUrl, (route) =>
            route.fulfill({
                contentType: 'text/html',
                body: `<picture><source srcset="${pictureUrl}"><img src="${fallbackUrl}"></picture>`,
            })
        );
        await source.goto(sourceUrl);
        const image = source.locator('img');
        await image.evaluate((img) => img.decode());
        assert.equal(await image.evaluate((img) => img.currentSrc), pictureUrl);
        const box = await image.boundingBox();
        assert.ok(box);
        await source.evaluate(() => {
            document.addEventListener('dragstart', (event) => {
                window.dragItems = Array.from(event.dataTransfer.types, (mimeType) => ({
                    mimeType,
                    data: event.dataTransfer.getData(mimeType),
                }));
                event.preventDefault();
            });
        });
        await source.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await source.mouse.down();
        await source.mouse.move(box.x + box.width + 20, box.y + box.height + 20, { steps: 5 });
        await source.mouse.up();
        const items = await waitFor(() => source.evaluate(() => window.dragItems), { timeout: 5000 });
        assert.ok(items, 'Browser did not start an image drag');
        return { items, dragOperationsMask: 1 };
    } finally {
        await source.close();
    }
}

async function checkDrops(context) {
    await setExtensionSettings(context, ext, {
        ankiConnectUrl: anki.url,
        deck: 'Mining',
        noteType: 'Mining',
        sentenceField: 'Sentence',
        imageField: 'Image',
        audioField: 'Audio',
        streamingCleanScreenshot: false,
    });
    const fileDropPage = await openAudioMiningFixture(context, server.url('video.html?audio'));
    const pictures = await fileDropPage.evaluate(() =>
        ['red', 'blue'].map((color) => {
            const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 12 });
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            return canvas.toDataURL('image/png').split(',')[1];
        })
    );
    const pictureUrl = server.url('replacement.png');
    const fallbackUrl = server.url('fallback.png');
    const blockedUrl = server.url('blocked.png');
    await context.route(pictureUrl, (route) =>
        route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(pictures[1], 'base64') })
    );
    await context.route(fallbackUrl, (route) =>
        route.fulfill({ contentType: 'image/png', body: Buffer.from(pictures[0], 'base64') })
    );
    await context.route(blockedUrl, (route) => route.abort());
    const browserDrag = await browserImageDrag(context, fallbackUrl, pictureUrl);

    for (const [index, source] of ['file', 'browser image'].entries()) {
        const page = index === 0 ? fileDropPage : await openAudioMiningFixture(context, server.url('video.html?audio'));
        await page.bringToFront();
        await page.evaluate(() => {
            const video = document.querySelector('video');
            video.pause();
            video.currentTime = 6;
        });
        await page.locator('.asbplayer-subtitles').getByText(cue, { exact: true }).waitFor();
        const card = await openWordCard(page, cue, 'trein');
        await card.getByRole('button', { name: 'Mine', exact: true }).click();
        let dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 15000 });
        assert.ok(dialog, 'Anki dialog did not open');
        let field = dialog.getByRole('textbox', { name: 'Image', exact: true });
        const checkHighlight = async () => {
            assert.equal(
                await field.evaluate(
                    (input) => getComputedStyle(input.closest('.MuiTextField-root').parentElement).outlineStyle
                ),
                'solid',
                'Image field did not highlight during drag'
            );
        };
        const drop = async (input) => {
            const transfer = await dialog.evaluateHandle(({ file, url, link }) => {
                const data = new DataTransfer();
                if (file) {
                    const bytes = Uint8Array.from(atob(file), (character) => character.charCodeAt(0));
                    data.items.add(new File([bytes], 'replacement.png', { type: 'image/png' }));
                } else {
                    data.setData('text/html', `<a href="${link}"><img src="${url}"></a>`);
                    data.setData('text/uri-list', link);
                }
                return data;
            }, input);
            try {
                await field.dispatchEvent('dragover', { dataTransfer: transfer });
                await checkHighlight();
                await field.dispatchEvent('drop', { dataTransfer: transfer });
            } finally {
                await transfer.dispose();
            }
        };
        if (index === 0) {
            await drop({ file: pictures[0] });
        } else {
            const box = await field.boundingBox();
            assert.ok(box);
            const session = await context.newCDPSession(page);
            const location = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: browserDrag };
            await session.send('Input.dispatchDragEvent', { type: 'dragEnter', ...location });
            await session.send('Input.dispatchDragEvent', { type: 'dragOver', ...location });
            await checkHighlight();
            await session.send('Input.dispatchDragEvent', { type: 'drop', ...location });
            await session.detach();
        }
        assert.ok(
            await waitFor(async () => (await field.inputValue()).endsWith('.png')),
            `${source} did not replace the screenshot`
        );
        const filename = await field.inputValue();
        if (index === 0) {
            await dialog.getByRole('slider', { name: 'Subtitle range end' }).press('PageUp');
            await dialog.getByRole('button', { name: 'Record selected time range' }).click();
            assert.ok(
                await waitFor(async () => !(await frameWithButton(page, 'Export'))),
                'Rerecord did not close the dialog'
            );
            dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 15000 });
            assert.ok(dialog, 'Rerecord did not reopen the dialog');
            await dialog.getByRole('button', { name: 'Record selected time range' }).waitFor({ state: 'hidden' });
            field = dialog.getByRole('textbox', { name: 'Image', exact: true });
            assert.equal(await field.inputValue(), filename);
            run.note('Re-recording audio retained the replacement image.');
        }
        const thumbnail = dialog.getByRole('button', { name: 'Preview/edit' }).locator('img');
        assert.ok(
            await waitFor(() => thumbnail.evaluate((image) => image.complete && image.naturalWidth === 16)),
            `${source} preview did not load`
        );
        if (index === 1) {
            await drop({ url: blockedUrl, link: server.url('video.html') });
            await dialog.getByText('Could not load that image. Try dragging an image file.').waitFor();
            assert.equal(await field.inputValue(), filename);
            run.note('Blocked image request showed an error and retained the preview.');
        }
        const preview = await thumbnail.evaluate((image) => {
            const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 12 });
            const ctx = canvas.getContext('2d');
            ctx.drawImage(image, 0, 0);
            return { data: image.src.split(',')[1], pixel: Array.from(ctx.getImageData(0, 0, 1, 1).data) };
        });
        const expectedColor = index === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255];
        // Brave's canvas fingerprinting protection can shift a color channel by a few values.
        assert.ok(
            preview.pixel.every((channel, i) => Math.abs(channel - expectedColor[i]) <= 4),
            `${source} preview had unexpected pixel ${preview.pixel}`
        );
        await page.screenshot({ path: join(run.dir, `preview-${index}.png`) });
        await dialog.getByRole('button', { name: 'Export', exact: true }).click();
        const exported = await waitFor(() => anki.requests.filter(({ action }) => action === 'addNote')[index]);
        const note = exported?.params.note;
        const sha256 = createHash('sha256').update(Buffer.from(preview.data, 'base64')).digest('hex');
        assert.equal(note?.fields.Sentence, cue);
        assert.deepEqual(
            note.picture.map(({ filename, fields, sha256 }) => ({ filename, fields, sha256 })),
            [{ filename: `asbp_${filename}`, fields: ['Image'], sha256 }]
        );
        assert.ok(
            await waitFor(async () => !(await frameWithButton(page, 'Export'))),
            'Export did not close the dialog'
        );
        run.note(`The ${source} preview matched the PNG sent to Anki (SHA-256 ${sha256}).`);
        await page.close();
    }
}

try {
    server = await serveFixtures();
    anki = await fakeAnkiConnect({ decks: ['Mining'], models: ['Mining'], fields: ['Sentence', 'Audio', 'Image'] });
    if (a.brave) {
        await withBrave(ext, checkDrops, { capture: true });
    } else {
        const context = await launchWithExtension(ext, run.profile, { capture: true });
        try {
            await checkDrops(context);
        } finally {
            await context.close();
        }
    }
    ok = true;
} catch (error) {
    run.note(error.stack ?? String(error));
} finally {
    server?.close();
    anki?.close();
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
