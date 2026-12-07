// Scrub the inline streaming image while dragging, keep both dialogs visible, and export the selected frame.
// Pass --docked with a service fixture to exercise a cross-origin video that requires compositor capture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
    args,
    extensionBuild,
    extFrame,
    fakeAnkiConnect,
    fixturesDir,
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
const services = {
    netflix: ['www.netflix.com', 'watch/fixture', 'asbplayer-netflix-seek'],
    disney: ['www.disneyplus.com', 'play/fixture', 'asbplayer-disney-plus-seek'],
    crunchyroll: ['www.crunchyroll.com', 'watch/fixture', 'asbplayer-crunchyroll-seek'],
    hbo: ['www.max.com', 'video/fixture', 'asbplayer-hbo-max-seek'],
    prime: ['www.primevideo.com', 'detail/fixture'],
    npo: ['www.npo.nl', 'start/fixture'],
    youtube: ['www.youtube.com', 'watch?v=fixture'],
};
const service = a.service && services[a.service];
if (a.docked && (!service || a['tab-capture'])) throw new Error('--docked requires a service and cropped capture');
if (a.service && !service) throw new Error(`Unknown streaming fixture: ${a.service}`);
const contentOffsetMs = a.service === 'disney' ? 1500 : 0;
const run = startRun(a.service ? `extension-scrub-image-${a.service}` : 'extension-scrub-image');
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
            const style = getComputedStyle(iframe);
            visibility.push({ visibility: style.visibility, opacity: style.opacity });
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

async function sampleVideoPixel(page, base64) {
    return page.evaluate(
        async ({ base64, wholeTab }) => {
            const img = new Image();
            img.src = `data:image/jpeg;base64,${base64}`;
            await img.decode();
            const canvas = Object.assign(document.createElement('canvas'), {
                width: img.naturalWidth,
                height: img.naturalHeight,
            });
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const box = document.querySelector('video').getBoundingClientRect();
            const x = Math.floor(img.naturalWidth * (wholeTab ? (box.left + box.width * 0.75) / innerWidth : 0.75));
            const y = Math.floor(img.naturalHeight * (wholeTab ? (box.top + box.height * 0.5) / innerHeight : 0.5));
            return Array.from(ctx.getImageData(x, y, 1, 1).data);
        },
        { base64, wholeTab: Boolean(a['tab-capture']) }
    );
}

async function fixtureUrl(context) {
    if (!service) return server.url('video.html?audio');
    const [hostname, path, seekEvent] = service;
    const url = new URL(`https://${hostname}/${path}`);
    url.searchParams.set('audio', '1');
    const fixture = join(fixturesDir, 'video.html');
    if (a.docked) {
        const clipUrl = 'https://cdn.zinvanger.test/synthetic-clip.webm';
        let clip;
        await context.exposeBinding('fixtureStoreClip', (_, base64) => {
            clip = Buffer.from(base64, 'base64');
        });
        await context.route(clipUrl, (route) => {
            const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
            const headers = { 'content-type': 'video/webm', 'accept-ranges': 'bytes' };
            if (!range) return route.fulfill({ status: 200, headers, body: clip });

            const start = Number(range[1]);
            const end = Math.min(range[2] ? Number(range[2]) : clip.length - 1, clip.length - 1);
            return route.fulfill({
                status: 206,
                headers: { ...headers, 'content-range': 'bytes ' + start + '-' + end + '/' + clip.length },
                body: clip.subarray(start, end + 1),
            });
        });
        const html = (await readFile(fixture, 'utf8')).replace(
            'video.src = URL.createObjectURL(blob);',
            'await window.fixtureStoreClip(window.fixtureWebm); video.src = ' + JSON.stringify(clipUrl) + ';'
        );
        await context.route(url.href, (route) => route.fulfill({ body: html, contentType: 'text/html' }));
    } else {
        await context.route(url.href, (route) => route.fulfill({ path: fixture, contentType: 'text/html' }));
    }
    await context.addInitScript(
        ({ name, seekEvent, contentOffsetMs }) => {
            if (location.hostname !== name) return;
            window.fixtureAdapterSeeks = [];
            const publishDisneyPosition = (video) => {
                document.dispatchEvent(
                    new CustomEvent('asbplayer-disney-plus-time', {
                        detail: { timestampMs: video.currentTime * 1000 + contentOffsetMs, advancing: !video.paused },
                    })
                );
            };
            document.addEventListener(
                'DOMContentLoaded',
                () => {
                    const video = document.querySelector('video');
                    const player = document.createElement('div');
                    player.id = name === 'www.youtube.com' ? 'movie_player' : 'fixture-player';
                    video.before(player);
                    player.append(video);
                    if (name === 'www.disneyplus.com') {
                        for (const mediaEvent of ['play', 'pause', 'timeupdate']) {
                            video.addEventListener(mediaEvent, () => publishDisneyPosition(video));
                        }
                    }
                },
                { once: true }
            );
            if (!seekEvent) return;
            document.addEventListener(
                seekEvent,
                (event) => {
                    event.stopImmediatePropagation();
                    if (event.cancelable) event.preventDefault();
                    const detail = event.detail;
                    const timestamp =
                        typeof detail === 'number'
                            ? (seekEvent === 'asbplayer-crunchyroll-seek' ? 1000 : 1) * detail
                            : detail.timestampMs;
                    const video = document.querySelector('video');
                    window.fixtureAdapterSeeks.push(timestamp);
                    if (name === 'www.disneyplus.com') {
                        video.addEventListener(
                            'seeked',
                            () => {
                                publishDisneyPosition(video);
                                document.dispatchEvent(
                                    new CustomEvent('asbplayer-disney-plus-seeked', {
                                        detail: {
                                            requestId: detail.requestId,
                                            timestampMs: video.currentTime * 1000 + contentOffsetMs,
                                        },
                                    })
                                );
                            },
                            { once: true }
                        );
                    }
                    video.currentTime = (timestamp - contentOffsetMs) / 1000;
                },
                true
            );
            for (const [prefix, site] of [
                ['netflix', 'www.netflix.com'],
                ['disney-plus', 'www.disneyplus.com'],
            ]) {
                if (name !== site) continue;
                document.addEventListener(
                    `asbplayer-${prefix}-play`,
                    (event) => {
                        event.stopImmediatePropagation();
                        void document.querySelector('video').play();
                    },
                    true
                );
                document.addEventListener(
                    `asbplayer-${prefix}-pause`,
                    (event) => {
                        event.stopImmediatePropagation();
                        document.querySelector('video').pause();
                    },
                    true
                );
            }
        },
        { name: hostname, seekEvent, contentOffsetMs }
    );
    return url.href;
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
        streamingCropScreenshot: !a['tab-capture'],
    });

    const page = await openAudioMiningFixture(context, await fixtureUrl(context));
    await page.bringToFront();
    if (!a.fullscreen) await page.setViewportSize({ width: 1100, height: 700 });
    if (a.service === 'netflix') {
        await page.evaluate(() =>
            document.dispatchEvent(new CustomEvent('asbplayer-netflix-enabled', { detail: true }))
        );
    }
    if (a.fullscreen) {
        await page.evaluate(() => {
            const video = document.querySelector('video');
            const player = video.closest('#movie_player, #fixture-player') ?? document.body;
            const button = document.createElement('button');
            button.textContent = 'Enter fixture fullscreen';
            button.onclick = () => void player.requestFullscreen().then(() => button.remove());
            player.prepend(button);
            window.fixtureFullscreen = player;
        });
        await page.getByRole('button', { name: 'Enter fixture fullscreen' }).click();
        assert.ok(await waitFor(() => page.evaluate(() => document.fullscreenElement === window.fixtureFullscreen)));
    }
    run.note(`Loaded sample.nl.vtt onto ${a.service || 'generic'} video fixture.`);

    await page.evaluate(
        async ({ name, contentOffsetMs }) => {
            const video = document.querySelector('video');
            video.muted = false;
            video.pause();
            const seeked = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
            video.currentTime = 6 - contentOffsetMs / 1000;
            await seeked;
            if (name === 'disney') {
                const timestampMs = video.currentTime * 1000 + contentOffsetMs;
                document.dispatchEvent(
                    new CustomEvent('asbplayer-disney-plus-time', { detail: { timestampMs, advancing: false } })
                );
                document.dispatchEvent(new CustomEvent('asbplayer-disney-plus-seeked', { detail: { timestampMs } }));
            }
        },
        { name: a.service || '', contentOffsetMs }
    );
    const subtitle = page
        .locator(a.fullscreen ? '.asbplayer-fullscreen-subtitles' : '.asbplayer-subtitles')
        .getByText(cue, { exact: true });
    await subtitle.waitFor({ timeout: 15000 });

    let dialog;
    let wordCardBlinked = false;
    for (let attempt = 0; attempt < 3 && !dialog; attempt++) {
        let card;
        if (a.fullscreen) {
            const point = await subtitle.evaluate((element) => {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    const start = node.textContent.indexOf('trein');
                    if (start < 0) continue;
                    const range = document.createRange();
                    range.setStart(node, start);
                    range.setEnd(node, start + 'trein'.length);
                    const rect = range.getBoundingClientRect();
                    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                }
                throw new Error('Fullscreen fixture word is missing');
            });
            await page.mouse.click(point.x, point.y);
            card = await waitFor(() => extFrame(page, 'living-subtitle'));
            assert.ok(card, 'Fullscreen word card did not open');
            await card.getByRole('dialog', { name: 'trein', exact: true }).waitFor();
        } else {
            card = await openWordCard(page, cue, 'trein');
        }
        const wordCardVisibility = await observeFrameVisibility(card);
        await card.getByRole('button', { name: 'Mine', exact: true }).click();
        dialog = await waitFor(() => frameWithButton(page, 'Export'), { timeout: 10000 });
        const visibility = (await wordCardVisibility()).map((state) => state.visibility);
        const hidden = visibility.indexOf('hidden');
        wordCardBlinked ||= hidden !== -1 && visibility.slice(hidden).includes('visible');
    }
    assert.ok(dialog, 'Anki dialog did not open');
    if (a.fullscreen) {
        assert.ok(
            await page.evaluate(() => document.fullscreenElement === window.fixtureFullscreen),
            'Opening the export dialog ended fullscreen'
        );
    }
    if (a.docked) {
        const iframe = await dialog.frameElement();
        const [dialogBox, videoBox] = await Promise.all([iframe.boundingBox(), page.locator('video').boundingBox()]);
        assert.ok(dialogBox && videoBox && videoBox.x + videoBox.width <= dialogBox.x + 1, 'Dock overlaps the video');
    }
    const content = dialog.locator('.MuiDialogContent-root');
    assert.equal(await content.evaluate((element) => getComputedStyle(element).overflowY), 'scroll');
    assert.ok(
        await content.evaluate((element) => parseFloat(getComputedStyle(element, '::-webkit-scrollbar').width) > 0),
        'The export dialog did not style a visible native scrollbar'
    );
    await content.evaluate((element) => {
        element.scrollTop = 0;
    });
    const overflows = await content.evaluate((element) => element.scrollHeight > element.clientHeight);
    if (overflows) {
        assert.ok(
            await content.evaluate((element) => element.offsetWidth > element.clientWidth),
            'The scrolling export dialog did not reserve space for its native scrollbar'
        );
        await content.hover();
        await page.mouse.wheel(0, 360);
        assert.ok(
            await waitFor(() => content.evaluate((element) => element.scrollTop > 0)),
            'Mouse wheel did not scroll the export dialog'
        );
        run.note('The mouse wheel scrolled the overflowing export dialog.');
    } else {
        assert.ok(a.fullscreen, 'The reduced viewport did not exercise an overflowing export dialog');
        run.note('The fullscreen export fields fit inside the viewport.');
    }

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
    let startingImage = originalBase64;
    if (a.service === 'netflix') {
        await imageField.evaluate(async (input) => {
            const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 18 });
            const context = canvas.getContext('2d');
            context.fillStyle = '#224488';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve));
            const transfer = new DataTransfer();
            transfer.items.add(new File([blob], 'fixture.png', { type: 'image/png' }));
            input.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        });
        assert.ok(await waitFor(async () => (await imageField.inputValue()).endsWith('.png')), 'PNG drop did not load');
        startingImage = await waitFor(async () => {
            const base64 = await displayedBase64(image);
            return base64 !== originalBase64 && base64;
        });
        assert.ok(startingImage, 'PNG drop did not replace the displayed image');
        run.note('Replaced the original image with a PNG before scrubbing.');
    }
    const originalSha = sha256Base64(startingImage);
    const slider = dialog.getByRole('slider', { name: 'Screenshot frame timestamp' });
    const sliderBounds = await slider.evaluate((input) => ({ min: Number(input.min), max: Number(input.max) }));
    const anchor = Number(await slider.inputValue());
    const rail = slider.locator('..').locator('..');
    const visibility = await observeFrameVisibility(dialog);
    const position = () =>
        page.locator('video').evaluate((video) => ({ time: video.currentTime, paused: video.paused }));
    const originalPosition = await position();
    const cover = page.locator('.asbplayer-streaming-preview-cover');
    await page.evaluate(() => {
        window.fixtureSeekCoverage = [];
        document.querySelector('video').addEventListener('seeking', () => {
            window.fixtureSeekCoverage.push(
                Boolean(document.querySelector('.asbplayer-streaming-preview-cover:not([hidden])'))
            );
        });
    });
    async function dragFrame(target, previous) {
        await rail.scrollIntoViewIfNeeded();
        const railBox = await rail.boundingBox();
        assert.ok(railBox, 'Inline screenshot slider did not render');
        const x = (timestamp) =>
            railBox.x + (railBox.width * (timestamp - sliderBounds.min)) / (sliderBounds.max - sliderBounds.min);
        const y = railBox.y + railBox.height / 2;
        const seeksBeforeDrag = await page.evaluate(() => window.fixtureSeekCoverage.length);
        await page.mouse.move(x(Number(await slider.inputValue())), y);
        await page.mouse.down();
        let held = true;
        try {
            await page.mouse.move(x(target), y, { steps: 4 });
            if (a['tab-capture']) {
                await page.evaluate(
                    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
                );
                assert.equal(
                    await page.evaluate(() => window.fixtureSeekCoverage.length),
                    seeksBeforeDrag,
                    'Tab capture should not seek while the slider is held down'
                );
                assert.equal(
                    await displayedBase64(image),
                    previous,
                    'Tab capture should wait until the slider is released'
                );
                await page.mouse.up();
                held = false;
            }
            const next = await waitFor(async () => {
                if (Math.abs(Number(await slider.inputValue()) - target) > 200) return false;
                if (await cover.count()) return false;
                const current = await displayedBase64(image);
                return current !== previous && current;
            });
            assert.ok(
                next,
                `Image did not update while dragging to ${target} ms (slider: ${await slider.inputValue()})`
            );
            if (a.docked) {
                await page.mouse.up();
                held = false;
                assert.ok(
                    await waitFor(async () => Math.abs((await position()).time - originalPosition.time) < 0.25),
                    'Docked scrub did not restore the playhead on release'
                );
                return displayedBase64(image);
            }
            return next;
        } finally {
            if (held) await page.mouse.up();
        }
    }
    const beforeBase64 = await dragFrame(anchor - 1000, startingImage);
    const beforePixel = await sampleVideoPixel(page, beforeBase64);
    assert.ok((await position()).paused);
    assert.ok(Math.abs((await position()).time - originalPosition.time) < 0.25);

    if (!a['tab-capture'] && !a.fullscreen) {
        const [worker] = context.serviceWorkers();
        const otherTabId = await worker.evaluate(async (url) => {
            const [sourceTab] = await chrome.tabs.query({ url });
            const otherTab = await chrome.tabs.create({
                windowId: sourceTab.windowId,
                url: 'about:blank',
                active: true,
            });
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
    }

    const afterBase64 = await dragFrame(anchor + 1000, beforeBase64);
    const afterSha = sha256Base64(afterBase64);
    const afterPixel = await sampleVideoPixel(page, afterBase64);
    assert.notEqual(afterSha, originalSha);
    const colorDistance = Math.hypot(
        afterPixel[0] - beforePixel[0],
        afterPixel[1] - beforePixel[1],
        afterPixel[2] - beforePixel[2]
    );
    assert.ok(colorDistance > 15, 'Expected visibly different frames before and after the mining timestamp');
    const dialogVisibility = await visibility();
    assert.ok(
        dialogVisibility.every((state) => state.visibility === 'visible'),
        'Anki dialog was hidden while scrubbing'
    );
    const transparentTransitions = dialogVisibility.filter((state) => state.opacity === '0');
    assert.equal(
        transparentTransitions.length,
        a['tab-capture'] ? 2 : 0,
        'Unexpected number of visibly blank capture frames'
    );
    if (!a['tab-capture'] && !a.docked) {
        const coverage = await page.evaluate(() => window.fixtureSeekCoverage);
        assert.ok(
            coverage.length >= 2 && coverage.every(Boolean),
            'The unpaused background showed an intermediate seek'
        );
    }
    if (service?.[2]) {
        const seeks = await page.evaluate(() => window.fixtureAdapterSeeks);
        assert.ok(seeks.length >= 2, 'Scrubbing bypassed the site adapter');
        run.note(`The ${a.service} mock player received ${seeks.length} adapter seeks.`);
    }
    if (a.fullscreen) {
        assert.ok(
            await page.evaluate(() => document.fullscreenElement === window.fixtureFullscreen),
            'Scrubbing ended fullscreen'
        );
    }
    assert.equal(await audioField.inputValue(), originalAudioValue, 'Audio field changed unexpectedly');
    assert.ok((await position()).paused);
    assert.ok(Math.abs((await position()).time - originalPosition.time) < 0.25);
    await page.screenshot({ path: join(run.dir, 'scrub-preview.png') });
    run.note(
        `Moving the slider changed the image ${a['tab-capture'] ? 'once per release' : 'while held down'}. Visible color distance: ${colorDistance.toFixed(1)}.`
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
    if (a.fullscreen) {
        assert.ok(
            await page.evaluate(() => document.fullscreenElement === window.fixtureFullscreen),
            'Exporting ended fullscreen'
        );
    }
    run.note(`Exported card with displayed frame (SHA ${afterSha.slice(0, 12)}), unchanged sentence and audio.`);
    assert.ok(!wordCardBlinked, 'Word card blinked during mining');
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
