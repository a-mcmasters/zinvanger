---
name: verify
description: Drive zinvanger the way a user does to prove a change works. Loads the built Chromium extension (asbplayer fork) into Playwright's own Chromium on a local video page, and drives the Vite web app (common/app via client). Use after changing the extension, the overlay, subtitle loading, the track picker, the word card, or the web app, before saying it works or before merging.
---

# Verify zinvanger

zinvanger has two user surfaces. The primary one is the **browser extension**: a content script binds to every `<video>`, draws the subtitle overlay and a toolbar, and opens extension UIs (track picker, word card, Anki dialog) in `chrome-extension://` iframes. The second is the **web app** (`client/`, a Vite shell around `common/app`) at `http://localhost:3000`. Pick the feature in [features/README.md](features/README.md) and follow its recipe.

The harness is `scripts/`: Playwright (`playwright-core` 1.65.0, installed with npm, outside the pnpm workspace) driving Playwright's bundled Chromium. It never touches the user's Brave, its profile, or `D:\src\github\a-mcmasters\zinvanger-main` (the folder Brave loads; that is the "test extension before merge" step, not this skill).

All commands below are Git Bash. pnpm comes from `corepack`; if `pnpm` is not on PATH, run `corepack enable --install-directory <scratch>/bin` and prepend that dir.

## Launch

One-time per machine (from the repo root):

```bash
cd .claude/skills/verify/scripts && npm i --no-audit --no-fund && npx playwright-core install chromium
```

Per change, build the checkout under test (a PR worktree or the main checkout). The unpacked production build lands in `<checkout>/extension/.output/chrome-mv3`:

```bash
pnpm --filter @project/extension build      # ~1 min; writes only extension/.output (gitignored)
```

Each journey launches its own headless Chromium with a fresh profile under `runs/<stamp>-<journey>/profile`, loads the build with `--load-extension`, and serves `scripts/fixtures/` on a random `127.0.0.1` port. Ready = the fixture page's `window.fixtureReady` resolved (it records a 12 s canvas video, so no binary fixture exists) **and** `.asbplayer-drag-zone-initial` is attached (the content script bound to the video). Teardown is in each journey's `finally`.

Web app: the user usually has a dev server on port 3000. Never start, restart, or kill that one. For a web-app journey against a checkout, start your own on another port from that checkout and stop it yourself. Keep `--no-open`: the vite config sets `open: true`, and `--open false` opens the path `/false` in the user's browser.

```bash
pnpm --filter @project/client exec vite --port 3100 --strictPort --no-open   # ready when it prints "Local:   http://localhost:3100/" (color codes inside; strip them or run doctor)
```

## Doctor

Run first, and again whenever anything looks off. Read-only; exits 1 if a required check fails.

```bash
node .claude/skills/verify/scripts/doctor.mjs [--repo <checkout>] [--ext <build dir>] [--app http://localhost:3100/]
```

It checks Node against `project.json`, the Playwright Chromium binary, that the extension build exists and its `manifest.json` version equals `project.json` `version` (and prints its build time: rebuild if it predates your change), and whether a Vite dev server answers at the web-app URL (a warning only).

## Drive

Proven journeys (run from anywhere inside the checkout under test, or pass `--repo`):

```bash
node .claude/skills/verify/scripts/journey-extension-drop-subtitles.mjs [--repo <checkout>] [--ext <build dir>] [--headed]
node .claude/skills/verify/scripts/journey-extension-mine.mjs           [--repo <checkout>] [--ext <build dir>] [--headed]
```

The second shows the capture, fake-Anki and Anki-dialog helpers together. To write a new journey, copy the closest one and reuse `scripts/harness.mjs`:

- `launchWithExtension(extDir, profile, { capture })`: persistent Chromium context with only this extension. `capture: true` makes audio and image capture work (see Media capture).
- `serveFixtures()`: `url('video.html')` is a page with one bound-able `<video>`; `window.fixtureWebm` holds the clip as base64 if a journey needs a video file (web app).
- `extFrame(page, part)`: the extension iframe whose URL contains `part`: `video-data-sync` (track picker), `mobile-video-overlay` (toolbar), `living-subtitle` (word card).
- `frameWithButton(page, name)`: the frame holding a button with that name. Use it for the **Anki dialog**: it is an `about:blank` iframe the content script writes into (`anki-ui-controller.ts`), so `extFrame(page, 'anki-ui')` never matches.
- `fakeAnkiConnect({ decks, models, fields, findNotes, notesInfo })`: AnkiConnect on a free port. `requests` records every call; media (`storeMediaFile`, or inline `addNote` `note.audio`/`note.picture`) is logged as `{ filename, fields, bytes }`.
- `setExtensionSettings(ctx, extDir, settings)`: writes settings to extension storage from an inert extension page (the bundled icon) and reads them back. Setup only, for what no user path can set (below). Fails if a named settings profile is active.
- `withBrave(extDir, fn, { capture })`: runs `fn(context)` in Brave on a throwaway profile and always closes it (see Real Brave).
- `startRun(name)`: evidence dir, `note()` transcript lines, `finish(ok)` writes `transcript.txt` and deletes only the profile.

Stable handles: overlay cue text is `.asbplayer-subtitles`; word tokens are `[data-asb-token-start]`; the drop target is `.asbplayer-drag-zone-initial`; picker buttons by visible text (`Open Files`). The toolbar (`extFrame(page, 'mobile-video-overlay')`) exists only once subtitles are loaded and shows while the video is paused. Its buttons are unlabeled icons (names exist only as hover tooltips): in order, load subtitles, mine, toggle subtitles, playback mode. The mine button is disabled unless a cue is on screen, so pause on a cue before clicking it. Anki dialog buttons by name (`Export`, `Update Last Card`, `Open in Anki`); its field values are `input`/`textarea` values, not text. Strings are the `en` locale.

### Pointing the extension at a fake Anki

The settings page shows the AnkiConnect URL field only while no Anki answers, and the user's real Anki usually answers on 8765. This fork's settings page also has no Import Settings button. So no user path can point the extension at a fake, and a fresh profile would otherwise reach the real Anki: call `setExtensionSettings` with `ankiConnectUrl` (plus deck, note type and fields) right after launch, **before** opening any extension page or mining step (the settings page probes the configured Anki as it opens), and say in the report that settings were set through storage.

The same goes for Yomitan: a fresh profile looks words up through the user's local Yomitan API if it is running. Lookups are read-only, so word-card runs may use it; report where the definition came from.

### Media capture

Audio (`chrome.tabCapture`) and the card image (`chrome.tabs.captureVisibleTab`) need the activeTab grant that a click on the extension's toolbar icon gives. That icon is browser chrome, so Playwright cannot click it, and without the grant the page shows "Enable audio recording" and the image field shows "Image capture failed". `capture: true` works around both:

- `--allowlisted-extension-id=<id>` (ID derived from the manifest `key`) lets tabCapture run: audio works with the real build.
- The image needs host access, so it loads a **test-only copy** of the build with `<all_urls>` added to `host_permissions` (inside the run's profile, deleted with it).

What this proves: the media is captured, sent to Anki with non-zero bytes and aimed at the right fields. What it does not prove: the icon-click permission step itself. Say so in the report. Without `capture`, set `streamingRecordMedia: false` so mining does not stop at the recording prompt.

Not drivable from Playwright: the manifest `commands` shortcuts (`Ctrl+Shift+F` track picker, `Ctrl+Shift+X` mine, `Ctrl+Shift+U` update last card). Chrome handles those in the browser process, so a synthetic key press never reaches them. Pressing `Ctrl+Shift+F` on the page was tried and does nothing. Use the toolbar button instead, and say in the report which entry point you used.

## Evidence

Each run writes `.claude/skills/verify/runs/<stamp>-<journey>/` (gitignored): `transcript.txt` (every step, the observed overlay text, and `RESULT: PASS|FAIL`) plus screenshots. Cite that path in the report.

Proof standards:

- Go through a user path: a drop on the video, a toolbar click, a picker button, a file chooser. Never call `binding.loadSubtitles`, post extension messages, or set settings storage to skip a step the user would take. The one exception is the fake-Anki setup above, which no user path can reach.
- Prove the journey can fail: run it once with `--ext` on a build without the change (for example the user's `zinvanger-main` build, read-only) and show it fails there.
- Capture the action and the resulting state: the transcript records each action; the screenshot shows the result in place (cue over the video at the stated time).
- Assert the specific content (the exact cue for the timestamp), not just that "something rendered".
- Side effects: for mining, read the note back from AnkiConnect, not the success toast. For settings, reopen the settings UI and read the value.
- Mocks: only at an existing boundary (a fake AnkiConnect HTTP server, a fake Yomitan API). Streaming sites are not mocked: those journeys need the real site and are reported as unreachable when it is unavailable.

## Cleanup

Journeys clean up after themselves: close the browser context they launched, close their fixture server, delete their `profile/`. Evidence stays in `runs/`. If a journey was killed mid-run, delete only that run's `profile/` and close the Chromium whose command line contains that profile path; never kill `chrome`/`brave`/`node` by name. Stop a `vite --port 3100` you started with Ctrl+C (or kill its PID), never the user's port-3000 server. Anything a drive starts (a browser, a dev server, a fake service) is stopped by that drive when it is done with it, not left for the user. Delete old `runs/` directories only when the user asks.

## Real Brave (only when the user asks)

The journeys above never touch the user's Brave. If the user asks to see a run in their own browser, use `withBrave`. Do not launch Brave by hand: the helper is what guarantees it closes.

```js
await withBrave(
    extensionBuild(a),
    async (ctx) => {
        const page = await ctx.newPage();
        // drive as in any journey (fakeAnkiConnect + setExtensionSettings first if mining)
    },
    { capture: true }
);
```

It starts Brave on a fresh throwaway profile (never the user's own profile) and lets Brave pick a free debug port on `127.0.0.1`. It attaches through that profile's `DevToolsActivePort` file, so it can only ever attach to, and close, the Brave it launched. When your function returns or throws, or the process exits (Ctrl+C, `process.exit`), it closes that Brave, kills its process tree if it lingers, and deletes the profile. An open debug port lets any local program control that browser, so nothing may leave it running. Set `BRAVE_PATH` if Brave is not in the default location. A force-kill of Node (Task Manager) skips all cleanup; check for leftover `zinvanger-brave-*` folders in the temp directory after one.

Brave 158 still honors `--load-extension`. Load the build from the PR worktree, not `zinvanger-main\extension\.output` (other sessions rebuild that folder). Downloads and `filechooser` events do not reach Playwright over CDP. The same fake-Anki and media-capture rules apply.

## Isolation

Runs are independent: each has its own profile and random fixture port, so several can run in parallel. The only shared resource is a web-app port; give each its own `--port`.
