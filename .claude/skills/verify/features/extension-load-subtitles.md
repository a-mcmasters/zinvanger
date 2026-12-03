# Load subtitles in the extension

On any page with a `<video>`, the user gives the extension a subtitle file and its cues render over the video in sync with playback.

## Sub-features

- `load-drop` dropping a `.srt/.vtt/.ass/.sup/.dfxp/.ttml2` file on the video loads it.
- `load-toolbar` the overlay toolbar's load button opens the track picker. The toolbar exists only after a first load (it shows while the video is paused), so this path loads or replaces subtitles; it cannot do the first load.
- `load-picker-file` the picker's `Open Files` loads a local file.
- `load-render` the cue for the current time shows in `.asbplayer-subtitles`; the track's file name shows as a load notification in its own `.asbplayer-subtitles` element. The controller clears it on a timer (it stayed for more than 2.8 s while paused), so check it right after loading and assert the cue on its own.

## How to get to it (user POV)

- Drag a subtitle file from the file manager onto the video.
- After a first load: pause, hover the video, click the first toolbar icon (tooltip "Load Subtitles"), then `Open Files`.
- Press `Ctrl+Shift+F` (a browser command; not drivable, see Gotchas).
- Right-click the page and choose the extension's load-subtitles menu item (not drivable).

## Driving it with Playwright (`scripts/`)

Preconditions:

- Baseline preconditions from the README.
- `streamingSubsDragAndDrop` is on (default).

- **Drop a file (proven).** Run `node .claude/skills/verify/scripts/journey-extension-drop-subtitles.mjs`. It opens `fixtures/video.html`, waits for `.asbplayer-drag-zone-initial`, dispatches `dragenter` on `body` then `dragenter`/`dragover`/`drop` on the zone with `sample.nl.vtt`, seeks to 6 s and pauses. The transcript records `overlay text at 6 s: "Ik heb de trein naar Utrecht gemist.\n | sample.nl.vtt"` and `cue-at-6s.png` shows that line over the video at `6.0 s`.
- **Toolbar → picker → Open Files (driven live 2026-12-03, not yet a journey).** First load by drop (the toolbar does not exist before that), pause, `page.mouse.move` over the video, find `extFrame(page, 'mobile-video-overlay')` and click its first `button` (the icons have no accessible names, so `getByRole('button', { name: 'Load Subtitles' })` matches nothing). Wait for `extFrame(page, 'video-data-sync')`, start `page.waitForEvent('filechooser')`, click `getByText('Open Files', { exact: true })` in the picker frame and `setFiles` the `.vtt`. Seek to 6 s, pause: the cue shows within about a second.

## Gotchas

- The fixture page records its video at load (about 12 s). Await `window.fixtureReady` before looking for the drag zone, or the content script has nothing to bind to.
- `Ctrl+Shift+F` via `page.keyboard` does nothing: it is a manifest command handled by the browser process.
- The file name (`sample.nl.vtt`) is a separate `.asbplayer-subtitles` element; the journey joins all of them with a pipe and spaces. Look for the element that `includes` the cue rather than comparing the joined text.
- Seek, then pause, before reading the overlay: the clip is only 12 s, so a playing video can pass the cue window.
