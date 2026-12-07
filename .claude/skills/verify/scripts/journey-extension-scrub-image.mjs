// Scrub the inline streaming image while dragging, keep both dialogs visible, and export the selected frame.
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
const run = startRun('extension-scrub-image');
const ext = extensionBuild(a);
let server;
let anki;
let ok = false;

const sha256Base64 = (base64) => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

async function observeFrameVisibility(frame) {
    const element = await frame.frameElement();
    await element.evaluate((iframe) => {
        const visibility = [];
        const observer = new MutationObserver(() => {
            visibility.push(getComputedStyle(iframe).visibility);
        });
        observer.observe(iframe, { attributes: true, attributeFilter: ['class', 'style'] });
        iframe.captureVisibility = { visibility, observer };
    });
    return () =>
        element.evaluate((iframe) => {
            iframe.captureVisibility.observer.disconnect();
            return iframe.captureVisibility.visibility;
        });
}

async function displayedBase64(image) {
    return image.evaluate((element) => element.complete && element.naturalWidth > 0 && element.src.split(',')[1]);
}

async function sampleCenterPixel(page, base64) {
    return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const canvas = Object.assign(document.createElement('canvas'), {
            width: img.naturalWidth,
            height: img.naturalHeight,
        });
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const x = Math.floor(img.naturalWidth * 0.75);
        const y = Math.floor(img.naturalHeight * 0.5);
        return Array.from(ctx.getImageData(x, y, 1, 1).data);
    }, base64);
}

async function checkScrub(context) {
    await setExtensionSettings(context, ext, {
        ankiConnectUrl: anki.url,
        deck: 'Mining',
        noteType: 'Mining',
        sentenceField: 'Sentence',
        imageField: 'Image',
        audioField: 'Audio',
        streamingRecordMedia: true,
    });

    const page = await openAudioMiningFixture(context, server.url('video.html?audio'));
    await page.bringToFront();
    run.note('Loaded sample.nl.vtt onto video fixture.');

    await page.evaluate(() => {
        const video = document.querySelector('video');
        video.muted = false;
        video.pause();
        video.currentTime = 6;
    });
    await page.locator('.asbplayer-subtitles').getByText(cue, { exact: true }).waitFor({ timeout: 15000 });

    let dialog;
    for (let attempt = 0; attempt < 3 && !dialog; attempt++) {
        const card = await openWordCard(page, cue, 'trein');
        const wordCardVisibility = await observeFrameVisibility(card);
        await card.getByRole('button', { name: 'Mine', exact: true }).click();
        dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 10000 });
        const visibility = await wordCardVisibility();
        const hidden = visibility.indexOf('hidden');
        assert.ok(hidden === -1 || !visibility.slice(hidden).includes('visible'), 'Word card blinked during mining');
    }
    assert.ok(dialog, 'Anki dialog did not open');

    const audioField = dialog.getByRole('textbox', { name: 'Audio', exact: true });
    assert.ok(
        await waitFor(async () => (await audioField.inputValue()).endsWith('.mp3'), { timeout: 30000 }),
        'Audio recording did not finish'
    );
    const originalAudioValue = await audioField.inputValue();

    const imageField = dialog.getByRole('textbox', { name: 'Image', exact: true });
    assert.ok(
        await waitFor(async () => (await imageField.inputValue()).endsWith('.jpeg'), { timeout: 10000 }),
        'Initial streaming screenshot did not appear'
    );
    const image = dialog.getByRole('button', { name: 'Preview/edit' }).locator('img');
    const originalBase64 = await waitFor(() => displayedBase64(image));
    assert.ok(originalBase64, 'Inline Image field did not show the mined screenshot');
    assert.ok(
        (await image.boundingBox()).width >= (await imageField.boundingBox()).width,
        'Image did not fill its column'
    );
    const originalSha = sha256Base64(originalBase64);
    const slider = dialog.getByRole('slider', { name: 'Screenshot frame timestamp' });
    const sliderBounds = await slider.evaluate((input) => ({ min: Number(input.min), max: Number(input.max) }));
    const anchor = Number(await slider.inputValue());
    const rail = slider.locator('..').locator('..');
    const visibility = await observeFrameVisibility(dialog);
    const position = () =>
        page.locator('video').evaluate((video) => ({ time: video.currentTime, paused: video.paused }));
    const originalPosition = await position();
    async function dragFrame(target, previous) {
        await rail.scrollIntoViewIfNeeded();
        const railBox = await rail.boundingBox();
        assert.ok(railBox, 'Inline screenshot slider did not render');
        const x = (timestamp) =>
            railBox.x + (railBox.width * (timestamp - sliderBounds.min)) / (sliderBounds.max - sliderBounds.min);
        const y = railBox.y + railBox.height / 2;
        await page.mouse.move(x(Number(await slider.inputValue())), y);
        await page.mouse.down();
        try {
            await page.mouse.move(x(target), y, { steps: 4 });
            const next = await waitFor(async () => {
                if (Math.abs(Number(await slider.inputValue()) - target) > 200) return false;
                if (await dialog.getByRole('progressbar', { name: 'Capturing frame…' }).count()) return false;
                const current = await displayedBase64(image);
                return current !== previous && current;
            });
            assert.ok(
                next,
                `Image did not update while dragging to ${target} ms (slider: ${await slider.inputValue()})`
            );
            return next;
        } finally {
            await page.mouse.up();
        }
    }
    const beforeBase64 = await dragFrame(anchor - 1000, originalBase64);
    const beforePixel = await sampleCenterPixel(page, beforeBase64);
    assert.ok((await position()).paused);
    assert.ok(Math.abs((await position()).time - originalPosition.time) < 0.25);

    const [worker] = context.serviceWorkers();
    const otherTabId = await worker.evaluate(async (url) => {
        const [sourceTab] = await chrome.tabs.query({ url });
        const otherTab = await chrome.tabs.create({ windowId: sourceTab.windowId, url: 'about:blank', active: true });
        return otherTab.id;
    }, page.url());
    try {
        await slider.evaluate((input, target) => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(target));
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }, anchor);
        assert.ok(
            await waitFor(() => dialog.getByText('Keep the video tab active to preview another frame.').count()),
            'Inactive tab did not report a capture error'
        );
    } finally {
        await worker.evaluate((tabId) => chrome.tabs.remove(tabId), otherTabId);
        await page.bringToFront();
    }
    assert.equal(await displayedBase64(image), beforeBase64, 'Failed capture changed the card image');
    run.note('Inactive-tab failure preserved the displayed frame.');

    const afterBase64 = await dragFrame(anchor + 1000, beforeBase64);
    const afterSha = sha256Base64(afterBase64);
    const afterPixel = await sampleCenterPixel(page, afterBase64);
    assert.notEqual(afterSha, originalSha);
    const colorDistance = Math.hypot(
        afterPixel[0] - beforePixel[0],
        afterPixel[1] - beforePixel[1],
        afterPixel[2] - beforePixel[2]
    );
    assert.ok(colorDistance > 15, 'Expected visibly different frames before and after the mining timestamp');
    assert.ok(!(await visibility()).includes('hidden'), 'Anki dialog blinked while scrubbing');
    assert.equal(await audioField.inputValue(), originalAudioValue, 'Audio field changed unexpectedly');
    assert.ok((await position()).paused);
    assert.ok(Math.abs((await position()).time - originalPosition.time) < 0.25);
    await page.screenshot({ path: join(run.dir, 'scrub-preview.png') });
    run.note(
        `Moving the slider changed the image while held down. Visible color distance: ${colorDistance.toFixed(1)}.`
    );

    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = await waitFor(() => anki.requests.find(({ action }) => action === 'addNote'), { timeout: 20000 });
    assert.ok(exported, 'AnkiConnect did not receive addNote');
    const note = exported.params.note;
    assert.equal(note.fields.Sentence, cue, 'Exported sentence changed');
    assert.ok(note.audio?.[0]?.bytes > 0, 'Exported audio missing');
    assert.ok(note.audio[0].fields.includes('Audio'), 'Exported audio field mismatch');
    assert.equal(note.picture?.[0]?.sha256, afterSha, 'Exported image did not match the displayed frame');
    assert.ok(note.picture[0].fields.includes('Image'), 'Exported image field mismatch');
    assert.ok(
        await waitFor(async () => !(await frameWithButton(page, 'Export')), { timeout: 15000 }),
        'Export did not close Anki dialog'
    );
    run.note(`Exported card with displayed frame (SHA ${afterSha.slice(0, 12)}), unchanged sentence and audio.`);
}

try {
    server = await serveFixtures();
    anki = await fakeAnkiConnect({ decks: ['Mining'], models: ['Mining'], fields: ['Sentence', 'Audio', 'Image'] });
    if (a.brave) {
        await withBrave(ext, checkScrub, { capture: true });
    } else {
        const context = await launchWithExtension(ext, run.profile, { headless: !a.headed, capture: true });
        try {
            await checkScrub(context);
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
