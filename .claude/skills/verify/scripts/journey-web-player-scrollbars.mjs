// Open a local video with subtitles, hover the video controls at 110% browser zoom, and scroll the subtitle list.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { repoRoot, serveFixtures, startRun } from './harness.mjs';

const client = join(repoRoot(), 'client');
const require = createRequire(join(client, 'package.json'));
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
const run = startRun('web-player-scrollbars');

let app;
let fixtures;
let context;
let ok = false;
try {
    process.chdir(client);
    app = await createServer({ server: { host: '127.0.0.1', port: 0, open: false, ws: false } });
    await app.listen(0);
    const url = app.resolvedUrls.local[0];

    // CDP page scaling leaves CSS viewport dimensions unchanged. Use Chrome's tab zoom instead.
    const zoomExtension = join(run.profile, 'zoom-extension');
    mkdirSync(zoomExtension);
    writeFileSync(
        join(zoomExtension, 'manifest.json'),
        JSON.stringify({
            manifest_version: 3,
            name: 'Web player test zoom',
            version: '1.0',
            background: { service_worker: 'worker.js' },
        })
    );
    writeFileSync(join(zoomExtension, 'worker.js'), 'chrome.runtime.onInstalled.addListener(() => {});');

    context = await chromium.launchPersistentContext(join(run.profile, 'chromium'), {
        channel: 'chromium',
        viewport: { width: 1200, height: 760 },
        ignoreDefaultArgs: ['--hide-scrollbars'],
        args: [
            '--disable-features=OverlayScrollbar,FluentOverlayScrollbar',
            `--disable-extensions-except=${zoomExtension}`,
            `--load-extension=${zoomExtension}`,
        ],
    });
    const page = context.pages()[0];
    page.setDefaultTimeout(10000);
    fixtures = await serveFixtures();
    await page.goto(fixtures.url('video.html'));
    const clip = await page.evaluate(async () => {
        await window.fixtureReady;
        return window.fixtureWebm;
    });

    await page.goto(url);
    const timestamp = (i) => `00:00:${String(Math.floor(i / 10)).padStart(2, '0')}.${i % 10}00`;
    const cues = Array.from(
        { length: 80 },
        (_, i) => `${timestamp(i)} --> ${timestamp(i + 1)}\nSubtitle line ${i + 1} with several words to wrap nicely.`
    );
    await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles([
            { name: 'sample.webm', mimeType: 'video/webm', buffer: Buffer.from(clip, 'base64') },
            { name: 'sample.vtt', mimeType: 'text/vtt', buffer: Buffer.from(`WEBVTT\n\n${cues.join('\n\n')}\n`) },
        ]);
    const list = page.locator('[data-virtuoso-scroller]');
    await list.getByText('Subtitle line 1 with several words to wrap nicely.', { exact: true }).waitFor();
    const video = page.frameLocator('iframe[title="asbplayer"]');
    await video.locator('video').first().waitFor();

    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10000 }));
    const zoom = await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true });
        await chrome.tabs.setZoom(tab.id, 1.1);
        return chrome.tabs.getZoom(tab.id);
    });
    assert.ok(Math.abs(zoom - 1.1) < 0.001, `Expected 110% browser zoom, got ${zoom}`);

    const videoDocument = video.locator('html');
    await videoDocument.evaluate((element) => {
        let frame;
        let vertical = 0;
        let horizontal = 0;
        const measure = () => {
            vertical = Math.max(vertical, window.innerWidth - element.clientWidth);
            horizontal = Math.max(horizontal, window.innerHeight - element.clientHeight);
            frame = requestAnimationFrame(measure);
        };
        frame = requestAnimationFrame(measure);
        // A scrollbar can disappear once Popper reacts to the changed viewport.
        window.readVideoScrollbarGutters = () => {
            cancelAnimationFrame(frame);
            return { vertical, horizontal };
        };
    });
    await video
        .locator('.asb-token-container')
        .first()
        .hover({ position: { x: 80, y: 20 } });
    await video.getByRole('button', { name: 'Hide Subtitle List', exact: true }).hover();
    await video.getByRole('tooltip', { name: 'Hide Subtitle List', exact: true }).waitFor();
    run.note('Hovered the Hide Subtitle List control with the subtitle list open at 110% browser zoom.');

    await list.hover();
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(() => document.querySelector('[data-virtuoso-scroller]')?.scrollTop > 0);
    assert.ok(
        await list.evaluate((element) => element.clientWidth < element.offsetWidth),
        'Expected a subtitle scrollbar'
    );
    const gutters = await videoDocument.evaluate(() => window.readVideoScrollbarGutters());
    run.note(`Largest video scrollbar gutters in CSS pixels: ${JSON.stringify(gutters)}`);
    assert.deepEqual(gutters, { vertical: 0, horizontal: 0 });
    ok = true;
} catch (error) {
    run.note(String(error.stack ?? error));
} finally {
    await context?.close();
    fixtures?.close();
    await app?.close();
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
