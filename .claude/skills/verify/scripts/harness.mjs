// Shared helpers for the verify journeys. Each journey owns one run directory:
//   runs/<stamp>-<journey>/            evidence (kept after cleanup)
//   runs/<stamp>-<journey>/profile/    throwaway Chromium profile (removed in cleanup)
import { chromium } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
        viewport: { width: 1280, height: 800 },
        args: [
            `--disable-extensions-except=${ext}`,
            `--load-extension=${ext}`,
            '--autoplay-policy=no-user-gesture-required',
            ...(capture ? [`--allowlisted-extension-id=${extensionId(ext)}`] : []),
        ],
    });
}

/** Runs `fn(context)` in the user's Brave on a separate test profile (`%USERPROFILE%\.zinvanger-brave-test`) over CDP,
 * and always closes that Brave afterwards, on success, failure, or Ctrl+C. Only when the user asks for Brave.
 * `capture` works as in launchWithExtension. Refuses to start if the debug port is already taken. */
export async function withBrave(extDir, fn, { capture = false, port = 9222 } = {}) {
    const exe = process.env.BRAVE_PATH ?? 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    const profile = join(homedir(), '.zinvanger-brave-test');
    const endpoint = `http://127.0.0.1:${port}`;
    const portAnswers = () =>
        fetch(`${endpoint}/json/version`).then(
            () => true,
            () => false
        );
    if (await portAnswers()) throw new Error(`port ${port} is already in use; close whatever owns it first`);
    const copy = capture ? captureTestCopy(extDir, join(profile, 'zinvanger-ext-capture')) : undefined;
    const ext = copy ?? extDir;
    const child = spawn(
        exe,
        [
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${profile}`,
            '--no-first-run',
            '--no-default-browser-check',
            `--disable-extensions-except=${ext}`,
            `--load-extension=${ext}`,
            '--autoplay-policy=no-user-gesture-required',
            ...(capture ? [`--allowlisted-extension-id=${extensionId(ext)}`] : []),
            'about:blank',
        ],
        { stdio: 'ignore' }
    );
    const exited = new Promise((r) => child.once('exit', r));
    // On an abrupt exit `finally` never runs: kill Brave and try to drop the capture copy (a later run replaces it anyway).
    const killOnExit = () => {
        if (child.exitCode === null) child.kill();
        if (copy) {
            try {
                rmSync(copy, { recursive: true, force: true });
            } catch {}
        }
    };
    process.once('exit', killOnExit);
    process.once('SIGINT', () => process.exit(130));
    let browser;
    try {
        if (!(await waitFor(portAnswers, { timeout: 20000 }))) throw new Error(`Brave did not open port ${port}`);
        browser = await chromium.connectOverCDP(endpoint);
        return await fn(browser.contexts()[0]);
    } finally {
        if (browser) await (await browser.newBrowserCDPSession()).send('Browser.close').catch(() => {});
        if (!(await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 10000))])))
            child.kill();
        process.removeListener('exit', killOnExit);
        if (copy) rmSync(copy, { recursive: true, force: true });
    }
}

/** The ID Chromium derives from the manifest `key`: sha256 of the key bytes, first 32 hex digits mapped 0-f to a-p. */
export function extensionId(extDir) {
    const { key } = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
    if (!key) throw new Error('manifest has no key; build with the production config');
    const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
    return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** Test-only copy of the build with `<all_urls>` host access, so captureVisibleTab (the card image) works without the
 * activeTab grant a toolbar-icon click gives. Audio needs only the allowlist flag. Never ship or load this copy elsewhere. */
export function captureTestCopy(extDir, dest) {
    rmSync(dest, { recursive: true, force: true });
    cpSync(extDir, dest, { recursive: true });
    const manifestPath = join(dest, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.host_permissions = [...(manifest.host_permissions ?? []), '<all_urls>'];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    return dest;
}

/** Writes settings straight into the extension's storage (no profiles, so keys are unprefixed). Setup only: the settings
 * page hides the AnkiConnect URL while an Anki is reachable and has no import button, so a user path can't set it. */
export async function setExtensionSettings(ctx, extDir, settings) {
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extensionId(extDir)}/options.html`);
    await page.evaluate((s) => chrome.storage.local.set(s), settings);
    await page.close();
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
            const { action, params = {} } = JSON.parse(body || '{}');
            // Media is logged as { filename, fields, bytes }: storeMediaFile (Update Last Card) or inline in addNote (Export).
            const media = (m) => ({
                filename: m.filename,
                fields: m.fields,
                bytes: Buffer.from(m.data ?? '', 'base64').length,
            });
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

/** The first frame holding a button with this accessible name. For UIs injected into `about:blank` iframes (the Anki
 * dialog: anki-ui-controller.ts writes its HTML in), which `extFrame` cannot find by URL. */
export async function frameWithButton(page, name) {
    for (const frame of page.frames()) {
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
