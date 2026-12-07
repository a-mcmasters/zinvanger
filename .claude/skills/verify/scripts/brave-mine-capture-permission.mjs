import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
const PROMPT = 'Enable audio recording';
const run = startRun('brave-mine-capture-permission');
const fixtures = await serveFixtures();
const anki = await fakeAnkiConnect({ decks: ['Mining'], models: ['Mining'], fields: ['Sentence', 'Audio'] });

async function promptIn(page) {
    for (const frame of page.frames().filter((frame) => frame !== page.mainFrame())) {
        if (await frame.getByText(PROMPT, { exact: true }).isVisible()) {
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

async function openVideo(context, scenario) {
    const page = await context.newPage();
    await page.goto(fixtures.url('video.html?audio&scenario=' + scenario));
    await page.getByRole('button', { name: 'Start audio fixture' }).click();
    await page.evaluate(() => window.fixtureReady);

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

        await expectBadge(page, '');
        await mine(page);
        const prompt = await waitFor(() => promptIn(page));
        if (!prompt) throw new Error('Mine without a grant did not show the permission prompt');
        await expectBadge(page, '!');
        await prompt.getByRole('button', { name: 'OK' }).click();
        await (await prompt.frameElement()).waitForElementState('hidden');
        await expectBadge(page, '');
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

        const dialog = await waitFor(() => frameWithButton(page, 'Export'));
        if (!dialog) throw new Error('Granting capture did not resume the mine and open the Anki dialog');
        const fields = await dialog.locator('input, textarea').evaluateAll((elements) => elements.map((e) => e.value));
        if (!fields.includes(CUE)) throw new Error('The dialog did not open for the second cue');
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
    });
    ok = true;
} catch (error) {
    run.note(error.stack ?? error.message);
} finally {
    await Promise.allSettled([fixtures.close(), anki.close()]);
    run.finish(ok);
    process.exitCode = ok ? 0 : 1;
}
