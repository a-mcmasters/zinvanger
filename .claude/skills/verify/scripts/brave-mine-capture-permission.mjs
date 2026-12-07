import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
    extensionBuild,
    extensionId,
    extFrame,
    fakeAnkiConnect,
    fixturesDir,
    frameWithButton,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
    withBrave,
} from './harness.mjs';

const CUE = 'Ik heb de trein naar Utrecht gemist.';
const DISMISSED_CUE = 'Goedemorgen, hoe gaat het met je?';
const PROMPT = 'Enable audio recording to mine';
const NOTICE = 'Click Zinvanger in your browser toolbar or Extensions menu to enable audio recording for this tab.';
const contextMenu = process.argv.includes('--context-menu');
const wordCard = process.argv.includes('--word-card');
const run = startRun(
    contextMenu ? 'brave-mine-context-menu' : wordCard ? 'brave-mine-word-card' : 'brave-mine-capture-permission'
);
const fixtures = await serveFixtures();
const anki = await fakeAnkiConnect({ decks: ['Mining'], models: ['Mining'], fields: ['Sentence', 'Audio'] });

async function promptIn(page) {
    for (const frame of page.frames().filter((frame) => frame !== page.mainFrame())) {
        if (frame.url().includes('living-subtitle')) continue;
        if (await frame.getByRole('dialog', { name: PROMPT, exact: true }).isVisible()) {
            const element = await frame.frameElement();
            if (await element.isVisible()) return frame;
        }
    }
}

async function invokeToolbarAction(context, page, ext) {
    const session = await context.browser().newBrowserCDPSession();
    try {
        const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
        const target = targetInfos.find(({ url }) => url === page.url());
        if (!target) throw new Error('Brave tab target not found');
        await session.send('Extensions.triggerAction', { id: extensionId(ext), targetId: target.targetId });
    } finally {
        await session.detach();
    }
}

async function browserProcessId(context) {
    const session = await context.browser().newBrowserCDPSession();
    try {
        const { processInfo } = await session.send('SystemInfo.getProcessInfo');
        const browser = processInfo.find(({ type }) => type === 'browser');
        if (!browser) throw new Error('Brave process not found');
        return String(browser.id);
    } finally {
        await session.detach();
    }
}

async function useNativeMenu(context) {
    if (process.platform !== 'linux' || !process.env.XAUTHORITY?.includes('/xvfb-run.')) {
        throw new Error('Run the native menu check in a dedicated Linux Xvfb display');
    }

    const pid = await browserProcessId(context);
    const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    if (!command.includes('--user-data-dir=/tmp/zinvanger-brave-')) {
        throw new Error('Expected the disposable Brave process started by withBrave');
    }

    const options = { encoding: 'utf8', timeout: 5000 };
    const xdotool = (...args) => execFileSync('xdotool', args, options).trim();
    const windows = xdotool('search', '--onlyvisible', '--pid', pid).split('\n');
    if (windows.length !== 1) throw new Error('Expected one visible window for the Brave fixture');

    const [window] = windows;
    const geometry = Object.fromEntries(
        xdotool('getwindowgeometry', '--shell', window)
            .split('\n')
            .map((line) => line.split('='))
    );
    const x = String(Math.floor(Number(geometry.WIDTH) / 2));
    const y = String(Math.floor(Number(geometry.HEIGHT) / 3));
    xdotool('windowfocus', '--sync', window);
    xdotool('mousemove', '--window', window, x, y);
    xdotool('click', '3');
    await delay(350);
    xdotool('key', 'z'); // Open the Zinvanger submenu by its first letter.
    await delay(350);
    execFileSync('import', ['-window', 'root', join(run.dir, 'native-context-menu.png')], options);
    xdotool('key', 'm'); // Select Mine Subtitle in the submenu.
    run.note('Selected Zinvanger > Mine Subtitle in the native Brave context menu');
}

async function openVideo(context, scenario) {
    const page = await context.newPage();
    await page.goto(fixtures.url('video.html?audio&scenario=' + scenario));
    await page.bringToFront();
    await page.getByRole('button', { name: 'Start audio fixture' }).click();
    await page.evaluate(() => window.fixtureReady);
    await page.bringToFront();
    await page.locator('.asbplayer-notification').getByText(NOTICE, { exact: true }).waitFor({ timeout: 10000 });
    run.note('The audio-access notice appeared before subtitles were loaded or Mine was clicked');

    const zone = page.locator('.asbplayer-drag-zone-initial');
    await zone.waitFor({ state: 'attached' });
    const vtt = readFileSync(join(fixturesDir, 'sample.nl.vtt'), 'utf8');
    const dataTransfer = await page.evaluateHandle((text) => {
        const dt = new DataTransfer();
        dt.items.add(new File([text], 'sample.nl.vtt', { type: 'text/vtt' }));
        return dt;
    }, vtt);
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer });
    for (const type of ['dragenter', 'dragover', 'drop']) await zone.dispatchEvent(type, { dataTransfer });
    await dataTransfer.dispose();
    return page;
}

async function selectCue(page, time, cue) {
    await page.evaluate((timestamp) => {
        const video = document.querySelector('video');
        video.pause();
        video.currentTime = timestamp;
    }, time);
    await page.locator('.asbplayer-subtitles').filter({ hasText: cue }).first().waitFor();
}

async function exportCue(page) {
    const dialog = await waitFor(() => frameWithButton(page, 'Export'));
    if (!dialog) throw new Error('The Anki dialog did not open');
    const fields = await dialog.locator('input, textarea').evaluateAll((elements) => elements.map((e) => e.value));
    if (!fields.includes(CUE)) throw new Error('The dialog did not open for the expected cue');
    await dialog.getByRole('button', { name: 'Export' }).click();

    const exports = () => anki.requests.filter(({ action }) => action === 'addNote');
    await waitFor(() => exports().length > 0);
    await page.waitForTimeout(1000); // Allow a duplicate export to reach the fake server.
    const note = exports()[0]?.params.note;
    const audio = note?.audio?.[0];
    run.note(`Exports: ${exports().length}. Audio bytes: ${audio?.bytes ?? 0}.`);
    if (exports().length !== 1 || note.fields.Sentence !== CUE || !(audio?.bytes > 0)) {
        throw new Error('Expected exactly one export of the fixture cue with recorded audio');
    }
}

let ok = false;
try {
    const ext = extensionBuild();
    await withBrave(ext, async (context) => {
        await setExtensionSettings(context, ext, {
            ankiConnectUrl: anki.url,
            deck: 'Mining',
            noteType: 'Mining',
            sentenceField: 'Sentence',
            audioField: 'Audio',
            streamingRecordMedia: true,
            streamingTakeScreenshot: false,
        });

        const page = await openVideo(context, 'retry');
        if (contextMenu) {
            await selectCue(page, 6, CUE);
            await page.bringToFront();
            await useNativeMenu(context);
            await exportCue(page);
            return;
        }
        await selectCue(page, 2, DISMISSED_CUE);

        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
        const badge = (page) =>
            worker.evaluate(async (url) => {
                const [tab] = await chrome.tabs.query({ url });
                if (tab?.id === undefined) throw new Error('Fixture tab not found for badge check');
                return chrome.action.getBadgeText({ tabId: tab.id });
            }, page.url());
        const expectBadge = async (page, text) => {
            if (!(await waitFor(async () => (await badge(page)) === text, { timeout: 5000 }))) {
                throw new Error(`Expected toolbar badge ${JSON.stringify(text)}`);
            }
        };
        const mine = async (page) => {
            await page.mouse.move(640, 300);
            const toolbar = await waitFor(() => extFrame(page, 'mobile-video-overlay'));
            if (!toolbar) throw new Error('Video toolbar not found');
            await toolbar.locator('button').nth(1).click({ timeout: 5000 });
        };

        if (wordCard) {
            await selectCue(page, 6, CUE);
            await expectBadge(page, '!');
            const point = await page
                .locator('.asbplayer-subtitles')
                .getByText(CUE, { exact: true })
                .first()
                .evaluate((cue) => {
                    const text = document.createTreeWalker(cue, NodeFilter.SHOW_TEXT);
                    for (let node = text.nextNode(); node; node = text.nextNode()) {
                        const start = node.textContent.indexOf('trein');
                        if (start < 0) continue;
                        const range = document.createRange();
                        range.setStart(node, start);
                        range.setEnd(node, start + 'trein'.length);
                        const rect = range.getBoundingClientRect();
                        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                    }
                    throw new Error('Word not found in fixture cue');
                });
            await page.mouse.click(point.x, point.y);
            const card = await waitFor(() => extFrame(page, 'living-subtitle'));
            if (!card) throw new Error('Word card did not open');
            await card.getByText(PROMPT, { exact: true }).waitFor();
            const mineWord = card.getByRole('button', { name: 'Mine', exact: true });
            if (!(await mineWord.isDisabled())) {
                throw new Error('Word-card Mine was enabled without audio access');
            }
            // A streaming player can take time to start playback. Permission help must appear while it is still paused.
            await page.evaluate(() => {
                document.dispatchEvent(new CustomEvent('asbplayer-netflix-enabled', { detail: true }));
            });
            await mine(page);
            const prompt = await waitFor(() => promptIn(page), { timeout: 5000 });
            if (!prompt)
                throw new Error('Video toolbar Mine did not open the permission prompt with the word card open');
            if (await card.getByRole('button', { name: PROMPT, exact: true }).count()) {
                throw new Error('The word-card warning was still clickable');
            }
            await page.evaluate(() => {
                document.dispatchEvent(new CustomEvent('asbplayer-netflix-enabled', { detail: false }));
            });
            await page.bringToFront();
            await invokeToolbarAction(context, page, ext);
            await expectBadge(page, '');
            await page.bringToFront();
            await card.getByRole('dialog', { name: 'trein' }).waitFor();
            await card.getByText(PROMPT, { exact: true }).waitFor({ state: 'hidden' });
            if (!(await waitFor(() => mineWord.isEnabled({ timeout: 500 }).catch(() => false), { timeout: 4000 }))) {
                throw new Error('Word-card Mine stayed busy after the browser grant');
            }
            await mineWord.click();
            await exportCue(page);
            run.note('Word-card Mine stayed disabled until the grant, then exported with audio');
            return;
        }

        await expectBadge(page, '!');
        await page.evaluate(async () => {
            const video = document.querySelector('video');
            const seeked = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
            video.currentTime = 4.5;
            await seeked;
        });
        await mine(page);
        const betweenCuesPrompt = await waitFor(() => promptIn(page), { timeout: 5000 });
        if (!betweenCuesPrompt) throw new Error('Overlay Mine between subtitles did not show how to enable audio');
        await betweenCuesPrompt.getByRole('button', { name: 'Close' }).click({ timeout: 5000 });
        await (await betweenCuesPrompt.frameElement()).waitForElementState('hidden');
        run.note('Overlay Mine between subtitles opened the permission prompt');
        await selectCue(page, 2, DISMISSED_CUE);
        await mine(page);
        const prompt = await waitFor(() => promptIn(page));
        if (!prompt) throw new Error('Mine without a grant did not show the permission prompt');
        await expectBadge(page, '!');
        await page.locator('.asbplayer-notification').getByText(NOTICE, { exact: true }).waitFor({ state: 'hidden' });
        await page.screenshot({ path: join(run.dir, 'enable-audio-recording.png') });
        await prompt.getByRole('dialog', { name: PROMPT }).getByRole('button', { name: 'Close' }).click();
        await (await prompt.frameElement()).waitForElementState('hidden');
        await expectBadge(page, '!');
        await selectCue(page, 6, CUE);
        await mine(page);
        const repeatedPrompt = await waitFor(() => promptIn(page));
        if (!repeatedPrompt) throw new Error('Mine did not respond after dismissing the permission prompt');
        await expectBadge(page, '!');
        run.note('Mine opened the prompt again after dismissal');

        const otherTab = await openVideo(context, 'second-tab');
        await selectCue(otherTab, 2, DISMISSED_CUE);
        await mine(otherTab);
        await expectBadge(otherTab, '!');
        await expectBadge(page, '!');

        const permissionOverlay = await repeatedPrompt.frameElement();
        await page.bringToFront();
        await invokeToolbarAction(context, page, ext);
        await permissionOverlay.waitForElementState('hidden', { timeout: 5000 });
        await expectBadge(page, '');
        await expectBadge(otherTab, '!');
        run.note('The browser grant cleared only the badge for the granted tab');

        await exportCue(page);
    });
    ok = true;
} catch (error) {
    run.note(error.stack ?? error.message);
} finally {
    await Promise.allSettled([fixtures.close(), anki.close()]);
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
