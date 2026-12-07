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
    rememberCaptureTestGrant,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
    withBrave,
} from './harness.mjs';

const cue = 'Ik heb de trein naar Utrecht gemist.';
const fields = ['Sentence', 'Audio', 'Image'];
const options = args();
const ext = extensionBuild(options);
const run = startRun('extension-trim-audio');

async function preview(dialog) {
    await dialog.evaluate(() => {
        window.playedPreview = new Promise((resolve, reject) => {
            const play = HTMLMediaElement.prototype.play;
            const timeout = setTimeout(() => {
                HTMLMediaElement.prototype.play = play;
                reject(new Error('Audio preview did not start'));
            }, 5000);
            HTMLMediaElement.prototype.play = function () {
                clearTimeout(timeout);
                HTMLMediaElement.prototype.play = play;
                const src = this.currentSrc || this.src;
                const started = play.call(this);
                resolve(
                    started.then(async () => {
                        const bytes = await (await fetch(src)).arrayBuffer();
                        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
                        const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
                        const context = new AudioContext();
                        try {
                            const decoded = await context.decodeAudioData(bytes);
                            const samples = decoded.getChannelData(0);
                            const dominantTone = (position) => {
                                const start = Math.round(position * decoded.sampleRate);
                                const width = Math.floor(decoded.sampleRate * 0.06);
                                const powers = [320, 630, 940].map((frequency) => {
                                    let cosine = 0;
                                    let sine = 0;
                                    for (let i = 0; i < width; i++) {
                                        const angle = (2 * Math.PI * frequency * i) / decoded.sampleRate;
                                        cosine += samples[start + i] * Math.cos(angle);
                                        sine += samples[start + i] * Math.sin(angle);
                                    }
                                    return cosine ** 2 + sine ** 2;
                                });
                                const strongest = Math.max(...powers);
                                return strongest > 0.1 ? [320, 630, 940][powers.indexOf(strongest)] : null;
                            };
                            return {
                                sha256,
                                duration: decoded.duration,
                                tones: [
                                    dominantTone(0.13),
                                    dominantTone(decoded.duration / 2),
                                    dominantTone(decoded.duration - 0.24),
                                ],
                            };
                        } finally {
                            await context.close();
                        }
                    })
                );
                return started;
            };
        });
    });
    await dialog.getByRole('textbox', { name: 'Audio', exact: true }).click();
    return dialog.evaluate(() => window.playedPreview);
}

async function checkTrim(context, server, anki) {
    await setExtensionSettings(context, ext, {
        ankiConnectUrl: anki.url,
        deck: 'Mining',
        noteType: 'Mining',
        sentenceField: 'Sentence',
        audioField: 'Audio',
        imageField: 'Image',
        streamingRecordMedia: true,
        audioPaddingStart: 0,
        audioPaddingEnd: 0,
        preferMp3: true,
    });
    const page = await context.newPage();
    await page.goto(server.url('video.html?audio'));
    await rememberCaptureTestGrant(page);
    await page.getByRole('button', { name: 'Start audio fixture' }).click();
    await page.evaluate(() => window.fixtureReady);
    const zone = page.locator('.asbplayer-drag-zone-initial');
    await zone.waitFor({ state: 'attached' });
    const subtitles = await page.evaluateHandle(
        (text) => {
            const data = new DataTransfer();
            data.items.add(new File([text], 'sample.nl.vtt', { type: 'text/vtt' }));
            return data;
        },
        readFileSync(join(fixturesDir, 'sample.nl.vtt'), 'utf8')
    );
    try {
        await page.locator('body').dispatchEvent('dragenter', { dataTransfer: subtitles });
        for (const event of ['dragenter', 'dragover', 'drop']) {
            await zone.dispatchEvent(event, { dataTransfer: subtitles });
        }
    } finally {
        await subtitles.dispose();
    }

    await page.locator('video').evaluate((video) => {
        video.muted = false;
        video.currentTime = 6;
    });
    await page.locator('.asbplayer-subtitles').getByText(cue, { exact: true }).waitFor();
    let dialog;
    for (let attempt = 0; attempt < 3 && !dialog; attempt++) {
        await page.mouse.move(640, 310 + 10 * attempt);
        const toolbar = await waitFor(() => extFrame(page, 'mobile-video-overlay'));
        assert.ok(toolbar, 'Video toolbar did not open');
        await toolbar.locator('button').nth(1).click();
        dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 10000 });
    }
    assert.ok(dialog, 'Anki dialog did not open');
    const image = dialog.getByRole('textbox', { name: 'Image', exact: true }).locator('..').locator('img');
    const originalImage = await image.getAttribute('src');
    const videoEvents = () => page.evaluate(() => window.sourceVideoEvents);
    await page.locator('video').evaluate((video) => {
        window.sourceVideoEvents = [];
        for (const event of ['play', 'seeking']) {
            video.addEventListener(event, () => window.sourceVideoEvents.push(event));
        }
    });

    const original = await preview(dialog);
    run.note(`Original preview: ${original.duration.toFixed(2)} s, ${original.tones.join(', ')} Hz.`);
    assert.deepEqual(original.tones, [320, 630, 940]);
    const timeline = dialog.getByRole('group', { name: 'Subtitle range', exact: true });
    const start = timeline.getByRole('slider', { name: 'Subtitle range start' });
    const end = timeline.getByRole('slider', { name: 'Subtitle range end' });
    const reset = timeline.getByRole('button', { name: 'Reset', exact: true });
    const rerecord = dialog.getByRole('button', { name: 'Record selected time range' });
    const recordHint = dialog.getByText('Re-record to include the full selection.', { exact: true });
    const sentence = dialog.getByRole('textbox', { name: 'Sentence', exact: true });
    const audioActions = () =>
        Promise.all([
            dialog.getByRole('button', { name: /(?:Play|Pause) audio/i }).boundingBox(),
            dialog.getByRole('button', { name: 'Download Audio', exact: true }).boundingBox(),
        ]);
    await start.waitFor({ timeout: 3000 });
    const audioFieldId = await dialog.getByRole('textbox', { name: 'Audio', exact: true }).getAttribute('id');
    assert.equal(
        await timeline.evaluate((group) => group.previousElementSibling.querySelector('input')?.id),
        audioFieldId,
        'The timeline should directly follow the Audio field'
    );
    assert.equal(await dialog.getByRole('slider').count(), 2, 'The dialog should have only one two-handle timeline');
    assert.equal(await start.inputValue(), '5000');
    assert.ok(Math.abs(Number(await end.inputValue()) - 8000) <= 80);
    assert.equal(await rerecord.count(), 0);
    const trimStart = async () => {
        for (let i = 0; i < 11; i++) await start.press('PageUp');
    };
    const trimEnd = async () => {
        for (let i = 0; i < 11; i++) await end.press('PageDown');
    };
    await trimStart();
    const startOnly = await preview(dialog);
    assert.deepEqual([startOnly.tones[0], startOnly.tones[2]], [630, 940], 'Start trim changed the end');
    await trimEnd();
    const cut = await preview(dialog);
    assert.ok(cut.duration > 0.25 && cut.duration < original.duration - 1.5, 'Trimmed clip has the wrong duration');
    assert.deepEqual(cut.tones, [630, 630, 630]);
    run.note(`Trimmed preview: ${cut.duration.toFixed(2)} s, ${cut.tones.join(', ')} Hz.`);
    assert.equal(await rerecord.count(), 0);
    await reset.click();
    const restored = await preview(dialog);
    assert.equal(restored.sha256, original.sha256, 'Reset did not restore the original take');
    const initialAudioActions = await audioActions();
    await start.press('ArrowLeft');
    await rerecord.waitFor();
    assert.deepEqual(await audioActions(), initialAudioActions, 'Showing Record moved Play or Download');
    await recordHint.waitFor();
    await start.press('ArrowRight');
    await rerecord.waitFor({ state: 'hidden' });
    await recordHint.waitFor({ state: 'hidden' });
    await end.press('ArrowRight');
    await rerecord.waitFor();
    await end.press('ArrowLeft');
    await rerecord.waitFor({ state: 'hidden' });
    assert.deepEqual(await audioActions(), initialAudioActions, 'Hiding Record moved Play or Download');
    run.note('Either handle reveals Record and its hint only outside the capture. Play and Download stay in place.');
    await end.press('End');
    assert.equal(await sentence.inputValue(), `${cue}\nDat is jammer, maar morgen gaat er weer een.`);
    await reset.click();
    assert.equal(await sentence.inputValue(), cue);
    await end.press('End');
    await sentence.fill(cue);
    await reset.click();
    await end.press('End');
    assert.equal(await sentence.inputValue(), cue, 'Widening restored a caption the learner had deleted');
    await reset.click();
    run.note('The subtitle range updates the sentence automatically and preserves edits.');
    await trimEnd();
    const endOnly = await preview(dialog);
    assert.deepEqual([endOnly.tones[0], endOnly.tones[2]], [320, 630], 'End trim changed the start');
    await trimStart();
    const final = await preview(dialog);
    assert.equal(final.sha256, cut.sha256);
    assert.deepEqual(await videoEvents(), [], 'Trimming moved or replayed the source video');
    assert.equal(await image.getAttribute('src'), originalImage);
    await page.screenshot({ path: join(run.dir, 'trimmed-preview.png') });

    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = await waitFor(() => anki.requests.find(({ action }) => action === 'addNote'));
    assert.equal(exported?.params.note.fields.Sentence, cue);
    const [picture] = exported.params.note.picture;
    assert.deepEqual(picture.fields, ['Image']);
    assert.equal(
        picture.sha256,
        createHash('sha256')
            .update(Buffer.from(originalImage.split(',')[1], 'base64'))
            .digest('hex')
    );
    const [audio] = exported.params.note.audio;
    assert.deepEqual(audio.fields, ['Audio']);
    assert.ok(audio.filename.endsWith('.mp3'));
    assert.equal(audio.sha256, final.sha256, 'Anki received different audio from the preview');
    run.note(
        `Reset restored the original. Neither trim replayed the video. Preview and export matched (SHA-256 ${audio.sha256}).`
    );
}

let server;
let anki;
let ok = false;
try {
    server = await serveFixtures();
    anki = await fakeAnkiConnect({ decks: ['Mining'], models: ['Mining'], fields });
    const check = (context) => checkTrim(context, server, anki);
    if (options.brave) {
        await withBrave(ext, check, { capture: true });
    } else {
        const context = await launchWithExtension(ext, run.profile, { capture: true, headless: !options.headed });
        try {
            await check(context);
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
