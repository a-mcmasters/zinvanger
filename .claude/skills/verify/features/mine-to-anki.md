# Mine a card to Anki

The user mines the current subtitle line into an Anki note through AnkiConnect: the Anki dialog opens prefilled (sentence, word, audio, image), and exporting creates the note in the configured deck.

## Sub-features

- `mine-dialog` the mine action opens the Anki dialog iframe with the current cue as the sentence.
- `mine-export` Export creates a note whose fields hold the sentence, audio and image.
- `mine-update-last` "Update last card" writes the sentence, audio and image into the newest note in the configured deck.

## How to get to it (user POV)

- The toolbar's mine button over the video (second toolbar icon). By default it opens the Anki dialog, which has `Export`, `Update Last Card` and `Open in Anki`.
- `Ctrl+Shift+X` (mine and open dialog) and `Ctrl+Shift+U` (update last card): browser commands, not drivable.

## Driving it with Playwright (`scripts/`)

Preconditions:

- `launchWithExtension(ext, profile, { capture: true })` so audio and image are captured (SKILL.md "Media capture").
- `fakeAnkiConnect(...)` on a free port, and `setExtensionSettings` pointing `ankiConnectUrl`, `deck`, `noteType` and the fields at it, before any mining step (SKILL.md "Pointing the extension at a fake Anki"). Shape the fake's `findNotes`/`notesInfo` to the case under test, for example a newer note in another deck.
- Subtitles loaded by dropping `sample.nl.vtt` on the video ([drop journey](./extension-load-subtitles.md)).

Steps:

- **Open the dialog.** Pause on the 6 s cue (the mine button is disabled between cues), hover the video, click toolbar button 2 in `extFrame(page, 'mobile-video-overlay')`. Find the dialog with `frameWithButton(page, 'Export')`. Wait until an input value ends in `.mp3` (audio recorded) before acting.
- **Export / Update Last Card.** Click the button by name. Read the result from `anki.requests`: `addNote` or `updateNoteFields` with the Sentence equal to the cue, `[sound:….mp3]`, `<img src="….jpeg">`, and `storeMediaFile` entries with non-zero `bytes`.
- Not yet scripted.

## Gotchas

- The success toast is not proof. Read the recorded AnkiConnect payload.
- Without `capture: true` the page shows "Enable audio recording" and the image shows "Image capture failed"; the image copy adds `<all_urls>`, so report that the icon-click permission step itself was not exercised.
- The dialog's height changes once the audio row appears; locate buttons by name, never by position.
- Never point the extension at the user's real AnkiConnect during verification.
