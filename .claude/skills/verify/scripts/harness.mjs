// Shared helpers for the verify journeys. Each journey owns one run directory:
//   runs/<stamp>-<journey>/            evidence (kept after cleanup)
//   runs/<stamp>-<journey>/profile/    throwaway Chromium profile (removed in cleanup)
import { chromium } from 'playwright-core';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const fixturesDir = join(skillDir, 'scripts', 'fixtures');

/** `--name value` pairs from argv. */
export function args() {
    const out = {};
    const argv = process.argv.slice(2);
    for (let i = 0; i < argv.length; i++)
        if (argv[i].startsWith('--'))
            out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : (argv[++i] ?? true);
    return out;
}

/** The checkout under test: --repo, else the git toplevel of the current directory. */
export function repoRoot(a = args()) {
    return resolve(a.repo ?? execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
}

export function extensionBuild(a = args()) {
    return resolve(a.ext ?? join(repoRoot(a), 'extension', '.output', 'chrome-mv3'));
}

export function startRun(journey) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = join(skillDir, 'runs', `${stamp}-${journey}`);
    mkdirSync(join(dir, 'profile'), { recursive: true });
    const log = [];
    return {
        dir,
        profile: join(dir, 'profile'),
        note(line) {
            log.push(line);
            console.log(line);
        },
        save(name, data) {
            writeFileSync(join(dir, name), data);
            return join(dir, name);
        },
        finish(ok) {
            log.push(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
            writeFileSync(join(dir, 'transcript.txt'), log.join('\n') + '\n');
            rmSync(join(dir, 'profile'), { recursive: true, force: true });
            console.log(`${ok ? 'PASS' : 'FAIL'} — evidence in ${dir}`);
        },
    };
}

/** Serves scripts/fixtures on a free localhost port. The extension's content script matches <all_urls>, so it binds here. */
export async function serveFixtures() {
    const types = {
        '.html': 'text/html; charset=utf-8',
        '.vtt': 'text/vtt; charset=utf-8',
        '.srt': 'text/plain; charset=utf-8',
    };
    const server = createServer((req, res) => {
        const file = join(fixturesDir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (!file.startsWith(fixturesDir) || !existsSync(file)) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(
            readFileSync(file)
        );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: (path) => `http://127.0.0.1:${server.address().port}/${path}`, close: () => server.close() };
}

/** Playwright's bundled Chromium with one unpacked extension. Never the user's Brave profile or folder.
 * `capture: true` lets audio and screenshot capture run without the toolbar-icon click (see SKILL.md "Media capture"). */
export async function launchWithExtension(extDir, profile, { headless = true, capture = false } = {}) {
    if (!existsSync(join(extDir, 'manifest.json')))
        throw new Error(`No extension build at ${extDir}. Build it first (see SKILL.md Launch).`);
    // The capture copy sits inside the profile, so finish() deletes it with the profile.
    const ext = capture ? captureTestCopy(extDir, join(profile, 'zinvanger-ext-capture')) : extDir;
    return chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless,
        // Capture needs the audio stream. The fake output below keeps it off the speakers.
        ignoreDefaultArgs: capture ? ['--mute-audio'] : undefined,
        viewport: { width: 1280, height: 800 },
        args: [
            `--disable-extensions-except=${ext}`,
            `--load-extension=${ext}`,
            '--autoplay-policy=no-user-gesture-required',
            '--disable-audio-output',
            ...(capture ? [`--allowlisted-extension-id=${extensionId(ext)}`] : []),
        ],
    });
}

/** Runs `fn(context)` in the user's Brave, on a fresh throwaway profile, over CDP. Only when the user asks for Brave.
 * Brave picks its own debug port (port 0) and the helper attaches through that profile's DevToolsActivePort file, so it
 * can only ever attach to (and close) the Brave it launched. Afterwards it always closes that Brave, kills its process
 * tree if needed, and deletes the profile: on success, on an error, and on Ctrl+C or process.exit. `capture` works as
 * in launchWithExtension. Set BRAVE_PATH if Brave is not in the default location. */
export async function withBrave(extDir, fn, { capture = false } = {}) {
    const exe = process.env.BRAVE_PATH ?? 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    if (!existsSync(exe)) throw new Error(`Brave not found at ${exe}; set BRAVE_PATH`);
    const profile = mkdtempSync(join(tmpdir(), 'zinvanger-brave-'));
    let child;
    let browser;
    const running = () => Boolean(child?.pid) && child.exitCode === null && child.signalCode === null;
    // True when the process is gone or the kill command succeeded.
    const killTree = () => {
        if (!running()) return true;
        if (process.platform === 'win32')
            return spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).status === 0;
        return child.kill('SIGKILL');
    };
    const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    // On an abrupt exit `finally` never runs, so the exit handler kills Brave and, only if that worked, drops the profile.
    const onExit = () => {
        if (!killTree())
            return console.warn(`withBrave: could not kill Brave (pid ${child.pid}); profile kept: ${profile}`);
        try {
            removeProfile();
        } catch {}
    };
    const onSigint = () => process.exit(130);
    process.once('exit', onExit);
    process.once('SIGINT', onSigint);
    try {
        const ext = capture ? captureTestCopy(extDir, join(profile, 'zinvanger-ext-capture')) : extDir;
        child = spawn(
            exe,
            [
                '--remote-debugging-port=0',
                `--user-data-dir=${profile}`,
                '--no-first-run',
                '--no-default-browser-check',
                `--disable-extensions-except=${ext}`,
                `--load-extension=${ext}`,
                '--autoplay-policy=no-user-gesture-required',
                '--disable-audio-output',
                ...(capture ? [`--allowlisted-extension-id=${extensionId(ext)}`] : []),
                'about:blank',
            ],
            { stdio: 'ignore' }
        );
        let spawnError;
        child.once('error', (e) => (spawnError = e));
        const portFile = join(profile, 'DevToolsActivePort');
        const devtools = await waitFor(
            () => {
                if (spawnError) throw spawnError;
                const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').trim().split(/\r?\n/) : [];
                return lines.length === 2 && lines;
            },
            { timeout: 20000 }
        );
        if (!devtools) throw new Error('Brave did not write DevToolsActivePort');
        browser = await chromium.connectOverCDP(`ws://127.0.0.1:${devtools[0]}${devtools[1]}`);
        return await fn(browser.contexts()[0]);
    } finally {
        // Each step runs even if an earlier one fails.
        const steps = [
            async () =>
                browser &&
                withTimeout(
                    browser.newBrowserCDPSession().then((session) => session.send('Browser.close')),
                    5000
                ),
            async () => {
                if (running() && !(await exitedWithin(child, 10000))) {
                    if (!killTree()) throw new Error(`could not kill Brave (pid ${child.pid})`);
                    if (!(await exitedWithin(child, 10000))) throw new Error(`Brave (pid ${child.pid}) did not exit`);
                }
            },
            async () => {
                // Never delete a profile a live Brave still uses.
                if (running()) throw new Error(`Brave still running; profile kept: ${profile}`);
                removeProfile();
            },
        ];
        for (const step of steps) await step().catch((e) => console.warn(`withBrave cleanup: ${e.message}`));
        process.removeListener('exit', onExit);
        process.removeListener('SIGINT', onSigint);
    }
}

const withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms).unref())]);

const exitedWithin = (child, ms) =>
    child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve(true)
        : Promise.race([
              new Promise((r) => child.once('exit', () => r(true))),
              new Promise((r) => setTimeout(() => r(false), ms).unref()),
          ]);

/** The ID Chromium derives from the manifest `key`: sha256 of the key bytes, first 32 hex digits mapped 0-f to a-p. */
export function extensionId(extDir) {
    const { key } = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
    if (!key) throw new Error('manifest has no key; build with the production config');
    const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
    return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** Test-only copy of the build with `<all_urls>` host access, so captureVisibleTab (the card image) works without the
 * activeTab grant a toolbar-icon click gives. Audio needs only the allowlist flag. Never ship or load this copy elsewhere. */
function captureTestCopy(extDir, dest) {
    rmSync(dest, { recursive: true, force: true });
    cpSync(extDir, dest, { recursive: true });
    const manifestPath = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.host_permissions = [...(manifest.host_permissions ?? []), '<all_urls>'];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    return dest;
}

/** Use only with capture:true. The browser allowlist grants capture without running the extension action. */
export async function rememberCaptureTestGrant(page) {
    const context = page.context();
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10000 }));
    await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        if (tab?.id === undefined) throw new Error('The capture fixture tab was not found');
        await chrome.storage.session.set({ [`activeTabCaptureGrant:${tab.id}`]: new URL(url).origin });
    }, page.url());
}

export async function openAudioMiningFixture(context, url) {
    const page = await context.newPage();
    await page.goto(url);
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
    return page;
}

export async function openWordCard(page, cue, word) {
    const point = await page
        .locator('.asbplayer-subtitles')
        .getByText(cue, { exact: true })
        .first()
        .evaluate((element, word) => {
            const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            for (let node = text.nextNode(); node; node = text.nextNode()) {
                const start = node.textContent.indexOf(word);
                if (start < 0) continue;
                const range = document.createRange();
                range.setStart(node, start);
                range.setEnd(node, start + word.length);
                const rect = range.getBoundingClientRect();
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            }
            throw new Error(`Word not found in fixture cue: ${word}`);
        }, word);
    await page.mouse.click(point.x, point.y);
    const card = await waitFor(() => extFrame(page, 'living-subtitle'));
    if (!card) throw new Error('Word card did not open');
    await card.getByRole('dialog', { name: word, exact: true }).waitFor();
    return card;
}

/** Writes settings straight into the extension's storage, then reads them back. Setup only: the settings page hides the
 * AnkiConnect URL while an Anki is reachable and has no import button, so no user path can set it. It writes from the
 * extension's bundled icon, an inert extension-origin document: the settings page would probe the configured Anki (the
 * real one on 8765) as it opens, and the MV3 service worker may be asleep. Fails if a named settings profile is active
 * (keys would be prefixed and this write ignored). Call it right after launch, before anything that talks to Anki. */
export async function setExtensionSettings(ctx, extDir, settings) {
    const { icons } = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
    const page = await ctx.newPage();
    try {
        await page.goto(`chrome-extension://${extensionId(extDir)}/${Object.values(icons)[0]}`);
        const stored = await page.evaluate(async (s) => {
            const { activeSettingsProfile } = await chrome.storage.local.get('activeSettingsProfile');
            if (activeSettingsProfile) return { activeSettingsProfile };
            await chrome.storage.local.set(s);
            return chrome.storage.local.get(Object.keys(s));
        }, settings);
        if (stored.activeSettingsProfile)
            throw new Error(`settings profile "${stored.activeSettingsProfile}" is active; use a fresh profile`);
        for (const [key, value] of Object.entries(settings))
            if (!isDeepStrictEqual(stored[key], value)) throw new Error(`setting ${key} did not stick`);
    } finally {
        await page.close();
    }
}

/** Fake AnkiConnect on a free port. Records every request (media payloads reduced to filename + byte length).
 * `findNotes(query)` and `notesInfo(ids)` decide what the "collection" holds. */
export async function fakeAnkiConnect({
    decks = ['Default'],
    models = ['Basic'],
    fields = ['Front'],
    findNotes = () => [],
    notesInfo = () => [],
} = {}) {
    const requests = [];
    const handlers = {
        version: () => 6,
        requestPermission: () => ({ permission: 'granted', requireApikey: false, version: 6 }),
        deckNames: () => decks,
        deckNamesAndIds: () => Object.fromEntries(decks.map((d, i) => [d, i + 1])), // deck IDs are 1-based list positions
        modelNames: () => models,
        modelFieldNames: () => fields,
        findNotes: (p) => findNotes(p.query),
        notesInfo: (p) => notesInfo(p.notes),
        storeMediaFile: (p) => p.filename,
        addNote: () => Date.now(),
    };
    const server = createServer((req, res) => {
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-headers', '*');
        if (req.method !== 'POST') return res.end();
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            let request;
            try {
                request = JSON.parse(body);
            } catch {}
            const valid =
                request !== null &&
                typeof request === 'object' &&
                typeof request.action === 'string' &&
                (request.params === undefined || (request.params !== null && typeof request.params === 'object'));
            if (!valid) return res.writeHead(400).end('expected {"action": string, "params"?: object}');
            const { action, params = {} } = request;
            // Media is logged as { filename, fields, bytes }: storeMediaFile (Update Last Card) or inline in addNote (Export).
            const media = (m) => {
                const data = Buffer.from(m.data ?? '', 'base64');
                return {
                    filename: m.filename,
                    fields: m.fields,
                    bytes: data.length,
                    sha256: createHash('sha256').update(data).digest('hex'),
                };
            };
            const asList = (m) => (m ? [m].flat().map(media) : undefined);
            const logged =
                action === 'storeMediaFile'
                    ? media(params)
                    : action === 'addNote'
                      ? {
                            note: {
                                ...params.note,
                                audio: asList(params.note?.audio),
                                picture: asList(params.note?.picture),
                            },
                        }
                      : params;
            requests.push({ action, params: logged });
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ result: handlers[action]?.(params) ?? null, error: null }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() };
}

/** Extension UIs render in chrome-extension:// iframes; `part` is the entrypoint name, e.g. 'video-data-sync'. */
export function extFrame(page, part) {
    return page.frames().find((f) => f.url().startsWith('chrome-extension:') && f.url().includes(part));
}

/** The first child frame (never the page itself) holding a button with this accessible name. For UIs injected into `about:blank` iframes (the Anki
 * dialog: anki-ui-controller.ts writes its HTML in), which `extFrame` cannot find by URL. */
export async function frameWithButton(page, name) {
    for (const frame of page.frames().filter((f) => f !== page.mainFrame())) {
        if (
            await frame
                .getByRole('button', { name })
                .count()
                .catch(() => 0)
        )
            return frame;
    }
    return undefined;
}

export async function waitFor(fn, { timeout = 20000, step = 250 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await fn();
        if (value) return value;
        if (Date.now() > end) return value;
        await new Promise((r) => setTimeout(r, step));
    }
}
