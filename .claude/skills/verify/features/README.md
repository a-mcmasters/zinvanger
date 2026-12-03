# zinvanger verification map

The maintained source for verifying zinvanger's user-facing behavior. Read this index, then use the matching feature file as the recipe. Launch, doctor, harness helpers and cleanup are in [../SKILL.md](../SKILL.md).

## Baseline preconditions

- The checkout under test is built: `pnpm --filter @project/extension build` produced `<checkout>/extension/.output/chrome-mv3` after your last change.
- `node .claude/skills/verify/scripts/doctor.mjs --repo <checkout>` passes.
- Each journey runs in a fresh Chromium profile, so every setting starts at its default (`common/settings/settings-provider.ts` `defaultSettings`).
- Never drive the user's Brave, the `zinvanger-main` folder, or the user's port-3000 dev server. When the user asks to see a run in Brave, use a separate debug profile (SKILL.md "Real Brave").
- Never let a run reach the user's real Anki: point the extension at `fakeAnkiConnect` before any mining step.

## Driving conventions

- One journey script per proof under `scripts/journey-*.mjs`, built on `scripts/harness.mjs`.
- Extension UIs are iframes: find them with `extFrame(page, '<entrypoint>')`, except the Anki dialog (`frameWithButton`), then use roles and visible `en` text inside the frame.
- Prefer the user's own input: drop events on the drag zone, clicks on toolbar/picker buttons, `filechooser` for file inputs.
- Manifest `commands` shortcuts (`Ctrl+Shift+F/X/U`) cannot be pressed from Playwright. Use a clickable entry point and name it in the report.

## Proof and skip reporting

- Cite `runs/<stamp>-<journey>/transcript.txt` and its screenshots.
- Assert exact content (the cue for the timestamp, the note's field values), never only that an element exists.
- Report a path you could not reach (a streaming site that needs login, no Anki running) as unverified, with the command tried and the missing precondition. Do not count a different entry point as covering it.

## Features

- [Load subtitles in the extension](./extension-load-subtitles.md): drop a file on the video, then the toolbar's load button and the track picker's Open Files. **Proven** (drop journey); toolbar → picker driven live.
- [Streaming auto-load](./streaming-auto-load.md): the picker opening on its own or remembered tracks loading on supported sites (issue #97). First-video picker driven live on YouTube.
- [Word card](./word-card.md): click a word in the overlay to open the living-subtitle card, mark it Known. Driven live.
- [Mine a card to Anki](./mine-to-anki.md): the Anki dialog and direct export through AnkiConnect, with audio and image capture. **Proven** (mine journey: Export and Update Last Card).
- [Web app: open local files](./web-app-local-files.md): load a video and a subtitle file in the web app and play with cues. Driven live.
