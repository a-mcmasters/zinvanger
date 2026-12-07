// Mine a subtitle in the extension, scrub nearby streaming frames in ImageDialog,
// verify before/after frames are distinct, Cancel preserves the original image,
// inactive-tab capture fails gracefully, Confirm exports the selected frame with
// unchanged text/audio, and paused playback position is restored.
// Run with --brave to use the installed Brave executable with a throwaway profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    args,
    extensionBuild,
    extFrame,
    fakeAnkiConnect,
    fixturesDir,
    frameWithButton,
    launchWithExtension,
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

async function readPreviewBase64(dialog) {
    return dialog.evaluate(() => {
        const media = document.querySelector('.MuiCardMedia-root');
        if (!media) return null;
        const bg = getComputedStyle(media).backgroundImage;
        const match = /data:image\/[^;]+;base64,([^"')]+)/.exec(bg);
        return match ? match[1] : null;
    });
}

async function readThumbnailBase64(field) {
    const thumbnail = field.locator('..').locator('img');
    await waitFor(() => thumbnail.evaluate((img) => img.complete && img.naturalWidth > 0), { timeout: 10000 });
    return thumbnail.evaluate((img) => {
        const match = /data:image\/[^;]+;base64,(.+)/.exec(img.src);
        return match ? match[1] : null;
    });
}

async function sampleCenterPixel(page, base64) {
    return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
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
    });

    const page = await context.newPage();
    await page.goto(server.url('video.html'));
    await page.evaluate(() => window.fixtureReady);
    await page.bringToFront();
    const zone = page.locator('.asbplayer-drag-zone-initial');
    await zone.waitFor({ state: 'attached', timeout: 20000 });

    const subtitles = await page.evaluateHandle(
        (text) => {
            const data = new DataTransfer();
            data.items.add(new File([text], 'sample.nl.vtt', { type: 'text/vtt' }));
            return data;
        },
        readFileSync(join(fixturesDir, 'sample.nl.vtt'), 'utf8')
    );
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer: subtitles });
    for (const type of ['dragenter', 'dragover', 'drop']) {
        await zone.dispatchEvent(type, { dataTransfer: subtitles });
    }
    await subtitles.dispose();
    run.note('Loaded sample.nl.vtt onto video fixture.');

    await page.evaluate(() => {
        const video = document.querySelector('video');
        video.pause();
        video.currentTime = 6;
    });
    await page.locator('.asbplayer-subtitles').getByText(cue, { exact: true }).waitFor({ timeout: 15000 });

    let dialog;
    for (let attempt = 0; attempt < 3 && !dialog; attempt++) {
        await page.mouse.move(640, 310 + 10 * attempt);
        const toolbar = await waitFor(() => extFrame(page, 'mobile-video-overlay'));
        assert.ok(toolbar, 'video toolbar did not open');
        await toolbar.locator('button').nth(1).click();
        dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 10000 });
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
    const originalBase64 = await readThumbnailBase64(imageField);
    assert.ok(originalBase64, 'Original image thumbnail missing');
    const originalSha = sha256Base64(originalBase64);

    const videoStateBefore = await page.evaluate(() => {
        const video = document.querySelector('video');
        const ranges = (tr) => Array.from({ length: tr.length }, (_, i) => [tr.start(i), tr.end(i)]);
        return {
            paused: video.paused,
            currentTime: video.currentTime,
            duration: video.duration,
            readyState: video.readyState,
            seekable: ranges(video.seekable),
            buffered: ranges(video.buffered),
        };
    });
    assert.equal(videoStateBefore.paused, true, 'Video should be paused while Anki dialog is open');
    run.note(`Dialog opened: ${JSON.stringify(videoStateBefore)} (original SHA ${originalSha.slice(0, 12)}).`);

    // 1. Open ImageDialog, scrub -1s, verify distinct frame & restored video time, then Cancel.
    await imageField.click();
    const confirmButton = dialog.getByRole('button', { name: 'Confirm', exact: true });
    const cancelButton = dialog.getByRole('button', { name: 'Cancel', exact: true });
    await confirmButton.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await confirmButton.isDisabled(), true, 'Confirm should start disabled before scrubbing');

    await dialog.getByRole('button', { name: '-1s', exact: true }).click();
    const enabledBefore = await waitFor(async () => !(await confirmButton.isDisabled()), { timeout: 10000 });
    if (!enabledBefore) {
        const dialogText = await dialog.locator('body').innerText().catch(() => '');
        run.note(`-1s capture did not enable Confirm. Dialog text: ${JSON.stringify(dialogText)}`);
    }
    assert.ok(enabledBefore, 'Confirm did not enable after -1s capture');
    const beforeBase64 = await readPreviewBase64(dialog);
    assert.ok(beforeBase64, 'Before-frame preview image missing');
    const beforeSha = sha256Base64(beforeBase64);
    const beforePixel = await sampleCenterPixel(page, beforeBase64);
    assert.notEqual(beforeSha, originalSha, 'Scrubbed -1s frame should differ from original frame');

    const videoStateAfterBefore = await page.evaluate(() => {
        const video = document.querySelector('video');
        return { paused: video.paused, currentTime: video.currentTime };
    });
    assert.equal(videoStateAfterBefore.paused, true, 'Video should remain paused after -1s capture');
    assert.ok(
        Math.abs(videoStateAfterBefore.currentTime - videoStateBefore.currentTime) < 0.25,
        `Video time was not restored after -1s capture: expected ~${videoStateBefore.currentTime}, got ${videoStateAfterBefore.currentTime}`
    );
    run.note(`Captured -1s frame (SHA ${beforeSha.slice(0, 12)}, pixel ${beforePixel}); playback restored.`);

    await cancelButton.click();
    await confirmButton.waitFor({ state: 'hidden', timeout: 5000 });
    const afterCancelBase64 = await readThumbnailBase64(imageField);
    assert.equal(sha256Base64(afterCancelBase64), originalSha, 'Cancel should preserve original card image');
    run.note('Cancel preserved the original card image.');

    // 2. Failure scenario: capture while another tab is active fails cleanly and keeps dialog/video intact.
    await imageField.click();
    await confirmButton.waitFor({ state: 'visible', timeout: 5000 });
    const otherTab = await context.newPage();
    try {
        await otherTab.goto('about:blank');
        await otherTab.bringToFront();
        await dialog.getByRole('button', { name: '-1s', exact: true }).evaluate((button) => button.click());
        await dialog.getByText('Keep the video tab active to preview another frame.').waitFor({ timeout: 10000 });
    } finally {
        await otherTab.close();
        await page.bringToFront();
    }
    assert.equal(await confirmButton.isDisabled(), true, 'Confirm should stay disabled after failed capture');
    const videoStateAfterFailure = await page.evaluate(() => {
        const video = document.querySelector('video');
        return { paused: video.paused, currentTime: video.currentTime };
    });
    assert.equal(videoStateAfterFailure.paused, true, 'Video should stay paused after failed capture');
    assert.ok(
        Math.abs(videoStateAfterFailure.currentTime - videoStateBefore.currentTime) < 0.25,
        'Video time should remain restored after failed capture'
    );
    await cancelButton.click();
    await confirmButton.waitFor({ state: 'hidden', timeout: 5000 });
    run.note('Inactive-tab capture failed gracefully with error alert and restored state.');

    // 3. Reopen, scrub +1s, verify distinct from both original and -1s, Confirm, and Export.
    await imageField.click();
    await confirmButton.waitFor({ state: 'visible', timeout: 5000 });
    await dialog.getByRole('button', { name: '+1s', exact: true }).click();
    assert.ok(
        await waitFor(async () => !(await confirmButton.isDisabled()), { timeout: 10000 }),
        'Confirm did not enable after +1s capture'
    );
    const afterBase64 = await readPreviewBase64(dialog);
    assert.ok(afterBase64, 'After-frame preview image missing');
    const afterSha = sha256Base64(afterBase64);
    const afterPixel = await sampleCenterPixel(page, afterBase64);
    assert.notEqual(afterSha, originalSha, 'Scrubbed +1s frame should differ from original frame');
    assert.notEqual(afterSha, beforeSha, 'Scrubbed +1s frame should differ from -1s frame');
    const colorDistance = Math.hypot(
        afterPixel[0] - beforePixel[0],
        afterPixel[1] - beforePixel[1],
        afterPixel[2] - beforePixel[2]
    );
    assert.ok(
        colorDistance > 15,
        `Expected distinguishable frames before/after, got pixels ${beforePixel} vs ${afterPixel}`
    );

    await page.screenshot({ path: join(run.dir, 'scrub-preview.png') });
    await confirmButton.click();
    await confirmButton.waitFor({ state: 'hidden', timeout: 5000 });

    const confirmedThumbBase64 = await readThumbnailBase64(imageField);
    assert.equal(sha256Base64(confirmedThumbBase64), afterSha, 'Confirmed frame did not update Image field thumbnail');
    assert.equal(await audioField.inputValue(), originalAudioValue, 'Audio field changed unexpectedly');

    const videoStateAfterConfirm = await page.evaluate(() => {
        const video = document.querySelector('video');
        return { paused: video.paused, currentTime: video.currentTime };
    });
    assert.equal(videoStateAfterConfirm.paused, true, 'Video should stay paused after Confirm');
    assert.ok(
        Math.abs(videoStateAfterConfirm.currentTime - videoStateBefore.currentTime) < 0.25,
        'Video time was not restored after Confirm'
    );
    run.note(
        `Confirmed +1s frame (SHA ${afterSha.slice(0, 12)}, pixel ${afterPixel}, distance ${colorDistance.toFixed(1)}).`
    );

    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = await waitFor(() => anki.requests.find(({ action }) => action === 'addNote'), { timeout: 20000 });
    assert.ok(exported, 'AnkiConnect did not receive addNote');
    const note = exported.params.note;
    assert.equal(note.fields.Sentence, cue, 'Exported sentence changed');
    assert.ok(note.audio?.[0]?.bytes > 0, 'Exported audio missing');
    assert.ok(note.audio[0].fields.includes('Audio'), 'Exported audio field mismatch');
    assert.equal(note.picture?.[0]?.sha256, afterSha, 'Exported image did not match confirmed scrubbed frame');
    assert.ok(note.picture[0].fields.includes('Image'), 'Exported image field mismatch');
    assert.ok(
        await waitFor(async () => !(await frameWithButton(page, 'Export')), { timeout: 15000 }),
        'Export did not close Anki dialog'
    );
    run.note(`Exported card with confirmed frame (SHA ${afterSha.slice(0, 12)}), unchanged sentence and audio.`);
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
