import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
    args,
    extFrame,
    extensionBuild,
    extensionId,
    fakeAnkiConnect,
    launchWithExtension,
    repoRoot,
    serveFixtures,
    setExtensionSettings,
    startRun,
    waitFor,
    withBrave,
} from './harness.mjs';

const a = args();
const repo = repoRoot(a);
const extension = extensionBuild(a);
const { strToU8, zipSync } = createRequire(join(repo, 'common/package.json'))('fflate');
const cases = JSON.parse(readFileSync(join(repo, 'common/term-dictionary/fixtures/nl-split-verbs.json'), 'utf8'));
const [
    {
        sentence: splitCue,
        pairs: [{ verb, particle, lemma }],
    },
] = cases;
const plainCue = cases.find(({ standalone }) => standalone?.word === verb).sentence;
const dictionaryTitle = 'Dutch split verb fixture';
const zip = zipSync({
    'index.json': strToU8(
        JSON.stringify({
            title: dictionaryTitle,
            revision: '1',
            format: 3,
            sourceLanguage: 'nl',
            targetLanguage: 'nl',
        })
    ),
    'term_bank_1.json': strToU8(
        JSON.stringify([
            [lemma, '', 'v', '', 0, ['to make an appointment'], 0, ''],
            [verb, '', 'v', '', 0, ['to speak'], 0, ''],
            [particle, '', 'adv', '', 0, ['off'], 0, ''],
            [`${verb} ${particle}`, '', '', '', 0, [[lemma, ['v']]], 0, ''],
        ])
    ),
});
const legacySettings = JSON.parse(
    readFileSync(join(repo, 'common/settings/import-export/__fixtures__/v1.22.0-settings-export.json'), 'utf8')
);

const run = startRun('split-verb-annotations');
let fixtures;
let anki;
let ctx;
let ok = false;
try {
    fixtures = await serveFixtures();
    anki = await fakeAnkiConnect();
    const drive = async (browser) => {
        // The current options page has no controls for the legacy subtitle color settings.
        await setExtensionSettings(browser, extension, {
            ankiConnectUrl: anki.url,
            streamingRecordMedia: false,
            dictionaryTracks: [
                {
                    ...legacySettings.dictionaryTracks[0],
                    dictionaryProvider: 'builtIn',
                    dictionaryLanguage: 'nl',
                    dictionaryColorizeSubtitles: true,
                    dictionaryColorizeFullyKnownTokens: true,
                },
            ],
        });
        const settings = await browser.newPage();
        await settings.goto('chrome-extension://' + extensionId(extension) + '/options.html');
        const lookup = settings.locator('#word-lookup');
        await lookup.getByRole('combobox').first().click();
        await settings.getByRole('option', { name: 'Built-in dictionaries' }).click();
        await lookup.locator('input[type="file"][multiple]').setInputFiles({
            name: 'split-verbs.zip',
            mimeType: 'application/zip',
            buffer: Buffer.from(zip),
        });
        await lookup.getByText(dictionaryTitle, { exact: true }).waitFor({ timeout: 15000 });
        const language = lookup.locator('input[role=combobox]');
        await language.fill('nl');
        await language.press('Tab');
        await settings.reload();
        await lookup.getByText(dictionaryTitle, { exact: true }).waitFor();
        assert.equal(await lookup.locator('input[role=combobox]').inputValue(), 'nl');
        await settings.close();
        run.note('Enabled subtitle colors in fixture settings and imported the Dutch dictionary through options.');

        const page = await browser.newPage();
        await page.goto(fixtures.url('video.html'));
        await page.evaluate(() => window.fixtureReady);
        const zone = page.locator('.asbplayer-drag-zone-initial');
        await zone.waitFor({ state: 'attached', timeout: 20000 });
        const vtt = [
            'WEBVTT',
            `00:00:00.000 --> 00:00:07.000\n${splitCue}`,
            `00:00:07.000 --> 00:00:11.000\n${plainCue}\n`,
        ].join('\n\n');
        const dataTransfer = await page.evaluateHandle((text) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([text], 'split-verbs.nl.vtt', { type: 'text/vtt' }));
            return transfer;
        }, vtt);
        await page.locator('body').dispatchEvent('dragenter', { dataTransfer });
        for (const type of ['dragenter', 'dragover', 'drop']) await zone.dispatchEvent(type, { dataTransfer });

        const seek = (seconds) =>
            page.evaluate(async (time) => {
                const video = document.querySelector('video');
                video.pause();
                const seeked = new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
                video.currentTime = time;
                await seeked;
            }, seconds);
        const cue = (text) =>
            page.locator('.asbplayer-subtitles [data-asb-subtitle-index]').filter({ hasText: text }).first();
        const token = (text, word) =>
            cue(text)
                .locator('.asb-token')
                .filter({ hasText: new RegExp(`^${word}$`) });
        const expectUnderline = async (text, word, color) => {
            const part = token(text, word);
            await cue(text).waitFor({ timeout: 10000 });
            assert.equal(await cue(text).textContent(), text);
            await part.waitFor({ timeout: 10000 });
            const style = await waitFor(
                async () => {
                    const inlineStyle = await part.getAttribute('style');
                    return inlineStyle?.toLowerCase().includes(`underline ${color}`) ? inlineStyle : false;
                },
                { timeout: 6000 }
            );
            assert.ok(
                style,
                `Expected ${color} underline on ${word} in “${text}”, saw ${await part.getAttribute('style')}`
            );
            run.note(`“${text}” → ${word}: ${style}`);
        };
        await seek(5);
        await token(splitCue, verb).click({ timeout: 15000 });
        const card = await waitFor(() => extFrame(page, 'living-subtitle'));
        assert.ok(card, 'Word card did not open');
        await card.getByRole('radio').first().waitFor();
        await card.getByRole('button', { name: 'Known', exact: true }).click();
        await card.getByRole('button', { name: /Marked known/i }).waitFor();
        await card.getByRole('button', { name: /close/i }).click();
        run.note(`Clicked ${verb} in “${splitCue}” and marked the ${lemma} meaning Known.`);

        await expectUnderline(splitCue, verb, '#ffffff');
        await expectUnderline(splitCue, particle, '#ffffff');
        await page.screenshot({ path: join(run.dir, 'split-cue.png') });

        const markHovered = async (word, statusKey) => {
            await token(splitCue, word).hover();
            await page.keyboard.down('q');
            try {
                await page.keyboard.press(statusKey);
            } finally {
                await page.keyboard.up('q');
            }
        };
        await markHovered(particle, '1');
        await expectUnderline(splitCue, verb, '#ffa500');
        await expectUnderline(splitCue, particle, '#ffa500');
        await markHovered(verb, '5');
        await expectUnderline(splitCue, verb, '#ffffff');
        await expectUnderline(splitCue, particle, '#ffffff');

        await seek(8);
        await expectUnderline(plainCue, verb, '#ff0000');
        await page.screenshot({ path: join(run.dir, 'plain-cue.png') });
    };
    if (a.brave) {
        await withBrave(extension, drive);
    } else {
        ctx = await launchWithExtension(extension, run.profile, { headless: !a.headed });
        await drive(ctx);
    }
    ok = true;
} catch (error) {
    run.note(String(error.stack ?? error));
} finally {
    try {
        await ctx?.close();
    } finally {
        fixtures?.close();
        await anki?.close();
        run.finish(ok);
    }
    process.exitCode = ok ? 0 : 1;
}
