# Mine a card to Anki

The user mines the current subtitle line into an Anki note through AnkiConnect: the Anki dialog opens prefilled (sentence, word, audio, image), and exporting creates the note in the configured deck.

## Sub-features

- `mine-dialog` the mine action opens the Anki dialog with the current cue as the sentence and the recorded audio and image.
- `mine-export` Export creates a note whose fields hold the sentence, audio and image.
- `mine-update-last` Update Last Card writes the sentence, audio and image into the last created note (the newest note `findNotes('added:1 did:<deck id>')` returns: the configured deck only, not its subdecks).

## How to get to it (user POV)

- The toolbar's mine button over the video (second toolbar icon; the toolbar shows once subtitles are loaded and the video is paused). By default it opens the Anki dialog, which has `Export`, `Update Last Card` and `Open in Anki`.
- `Ctrl+Shift+X` (mine and open dialog) and `Ctrl+Shift+U` (update last card): browser commands, not drivable.

## Driving it with Playwright (`scripts/`)

**Proven:** `node .claude/skills/verify/scripts/journey-extension-mine.mjs` mines the 6 s cue twice, pressing Export and then Update Last Card, with real audio and image capture against `fakeAnkiConnect`. Copy it for any mining change, and shape the fake's `findNotes`/`notesInfo` to the case under test (for example a newer note in another deck). The fake gives deck IDs by position in `decks`, starting at 1.

What it sets up:

- `launchWithExtension(ext, profile, { capture: true })` so audio and image are captured (SKILL.md "Media capture").
- `fakeAnkiConnect(...)` and `setExtensionSettings` pointing `ankiConnectUrl`, `deck`, `noteType` and the fields at it, before any mining step (SKILL.md "Pointing the extension at a fake Anki").
- Subtitles loaded by dropping `sample.nl.vtt` on the video ([drop journey](./extension-load-subtitles.md)).

What it checks:

- **Dialog.** Found with `frameWithButton(page, 'Export')`. It is ready once an input value ends in `.mp3`.
- **Export** sends one `addNote` in the configured deck. The sentence is in `note.fields`; audio and image travel **inline** as `note.audio` / `note.picture` (logged as `{ filename, fields, bytes }`). There is no `storeMediaFile` call and no `[sound:]` tag in the fields.
- **Update Last Card** sends `deckNamesAndIds`, `findNotes` (`added:1 did:<id of the configured deck>`), `storeMediaFile` for the audio and the image, `notesInfo`, then `updateNoteFields` on the highest returned ID with `[sound:….mp3]` and `<img src="….jpeg">`. `notesInfo` must return that note, or the update throws.

## Gotchas

- The success toast is not proof. Read the recorded AnkiConnect payload.
- Without `capture: true` the page shows "Enable audio recording" and the image shows "Image capture failed". The image copy adds `<all_urls>`, so report that the icon-click permission step itself was not exercised.
- The dialog's height changes once the audio row appears; locate buttons by name, never by position.
- The mine click after an Export sometimes opens nothing, even after the Export dialog has closed (5 of 14 runs on 2026-12-03, issue #124). The journey retries the click and logs `mine click N: no dialog yet`.
- Never point the extension at the user's real AnkiConnect during verification.

## Checking the first audio grant in Brave

Run `node .claude/skills/verify/scripts/brave-mine-capture-permission.mjs` for the toolbar route. It starts without capture access, checks dismissal and independent badges in two tabs, and exports one card with recorded audio to a fake AnkiConnect.

Add `--word-card` to check that the badge appears before clicking Mine and that granting access makes the word-card Mine button clickable again.

The right-click check uses Brave's native menu on an isolated Xvfb display. From the worktree root, build the extension and install the verification scripts' npm dependencies first. Then run these commands in PowerShell with Docker running.

```powershell
$verifyDir = Join-Path (Get-Location).Path '.claude/skills/verify'
$buildDir = Join-Path (Get-Location).Path 'extension/.output/chrome-mv3'
$evidenceDir = Join-Path $verifyDir 'runs'
New-Item -ItemType Directory -Force $evidenceDir | Out-Null
Get-Content -Raw (Join-Path $verifyDir 'scripts/brave-native-menu.Dockerfile') |
    docker build --tag zinvanger-brave-native-menu -
docker run --rm --init --network none --shm-size=512m `
    --mount "type=bind,source=$verifyDir,target=/verify,readonly" `
    --mount "type=bind,source=$evidenceDir,target=/verify/runs" `
    --mount "type=bind,source=$buildDir,target=/build,readonly" `
    zinvanger-brave-native-menu
```

The run saves a screenshot of the native submenu and a transcript with the number of exported notes and recorded audio bytes.
