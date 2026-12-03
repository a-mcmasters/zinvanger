# Web app: open local files

In the web app, the user opens a local video and subtitle file; the video plays in the player with the subtitle list beside it, and the current cue is highlighted.

## Sub-features

- `app-open` the landing page takes a video and subtitle file together, by drop or by its "browse" link.
- `app-list` the subtitle list shows every cue.
- `app-sync` clicking a cue row seeks the video to it and highlights the row.

## How to get to it (user POV)

- Open `http://localhost:<port>/`, drop a video and a subtitle file onto the landing page.
- Or click "browse" on the landing page and pick both files. (There is no open button in the app bar.)

## Driving it with Playwright (`scripts/`)

Driven live 2026-12-03 (not yet a journey).

Preconditions:

- Your own dev server from the checkout under test: `pnpm --filter @project/client exec vite --port 3100 --strictPort --no-open` (the config sets `open: true`; `--open false` would open the path `/false` in the user's browser). Doctor with `--app http://localhost:3100/` shows `web app: ... (vite dev)`.
- A video file: open `fixtures/video.html` through `serveFixtures()`, await `window.fixtureReady`, and write `Buffer.from(await page.evaluate(() => window.fixtureWebm), 'base64')` to `runs/<run>/sample.webm`.
- The web app works without the extension, so use plain `chromium.launch()` unless the journey is about app ↔ extension behavior.

- **Open files.** `page.goto('http://localhost:3100/')`, then `page.locator('input[type=file]').first().setInputFiles([webm, <abs path to scripts/fixtures/sample.nl.vtt>])`. Expect the landing text ("Drag and drop subtitle and media files") to go and one `tr` per cue (`Goedemorgen`, `Utrecht`, `jammer`).
- **Seek.** The `<video>` lives in an iframe (`?video=blob:…`): wait until `page.frameLocator('iframe').first().locator('video')` has `readyState >= 2`, or the click does nothing. Then click the row `Ik heb de trein naar Utrecht gemist.`. Expect the iframe video's `currentTime` near 5 s and the row's class to contain `Mui-selected`.

## Gotchas

- In Chromium the "browse" link calls `showOpenFilePicker`, not the hidden input. `setInputFiles` on the input drives the fallback path into the same file handling; say in the report that the picker dialog was skipped.
- Port 3000 is usually the user's own dev server, possibly from a different branch. Do not drive it.
- vite's ready line has color codes inside it: strip them before matching `Local:`, or just run doctor.
- `client` scripts use POSIX env syntax: run them from Git Bash.
