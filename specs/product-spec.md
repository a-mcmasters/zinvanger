# Product spec: personal asbplayer fork

Status: draft v3 (2026-11-21; v2 re-ranks the UI redesign to the top; v3, 2026-11-25, keeps the dictionary, annotations and Yomitan for known words and i+1 lines). This is a living document, and the roadmap is re-ranked after every slice.

## 1. Vision

The fork is a Chrome extension for learning Dutch from streaming video. A line you want to keep becomes a clean Anki card (sentence, audio and target word) in a few keystrokes. An agent fills in the definition later. Nothing on screen or in the settings exists unless this workflow uses it.

## 2. User and context

- Built for one user first, possibly shared with others later. The user is a Dutch beginner (A1–A2), so translations matter on most lines. Dutch is a European language, so no furigana, readings or word segmentation are needed.
- Uses the browser extension on streaming sites in Chromium (Chrome, Edge or Brave), including the side panel, and the web app's local-file player. Doesn't use Firefox or mobile.
- Sites: YouTube, Netflix, Amazon Prime, Disney+, NPO Start, and Stremio (maybe; it has little Dutch content).
- Anki through AnkiConnect. Card fields used: **sentence, audio clip, target word**. The living subtitle controls can also look up a word in context and show an English translation on request through the local lookup service. Mining can include those results when the corresponding Anki fields are configured.

## 3. Problems to solve, ranked

0. **The UI isn't the user's style, and the UX is clunky (top priority as of 2026-11-21).** It has a stock upstream look, too many options and clunky menus. See [S13](slices/S13-ui-redesign.md).
1. **The Anki dialog is cluttered and mouse-driven.** It shows too many fields and controls (image, source, URL, three track fields, tags, a timestamp slider, three export buttons), picking the target word is awkward, and exporting needs the mouse.
2. **Settings overload.** There are about 126 settings keys and 77 key binds across 9 tabs, and most serve features this user doesn't use.
3. **NPO Start isn't supported on `main`.** The work exists on `feat/npo-start-subtitles`.
4. **Codebase weight.** Firefox and mobile code, about 25 unused site integrations, WaniKani, statistics and the dictionary settings tab, the external API and 13 locales all make every change slower and riskier.

## 4. Goals and success metrics

| Goal | Metric | Baseline (measured in S0) | Target |
|---|---|---|---|
| Fast mining | Actions from "I want this line" to a card in Anki, including picking the word | measure in S0 | 3 or fewer: shortcut, pick word, Enter |
| No mouse needed | Can mine a card with the keyboard only | No | Yes |
| Calm dialog | Controls visible in the dialog by default | count in S0 | Sentence, word, audio, actions |
| Small settings | Settings shown on the default settings screen | about 126 keys over 9 tabs | 20 or fewer on one screen, the rest under Advanced |
| Dutch content works | NPO Start subtitles load and can be mined | No (not on main) | Yes |
| Lighter codebase | Lines in `extension/src` + `common` | measure in S0 | Trend down every pruning slice |

## 5. Requirements

### Must keep

- Subtitle detection and overlay on YouTube, Netflix, Amazon Prime, Disney+, NPO Start, and Stremio (Stremio pending a decision).
- Loading subtitle files manually and adjusting subtitle offset and sync.
- Mining: audio recording with padding, the sentence, the target word, and exporting or updating cards through AnkiConnect.
- Side panel and mining history (scrollable transcript + mining history beside streaming video).
- Subtitle appearance settings: font, size, position, and showing or blurring the subtitles.
- Basic playback key binds: seek to previous or next subtitle, toggle subtitles, adjust the offset.

### Change

- **Anki dialog:** by default it shows only the sentence, word and audio. Clicking a word in the sentence sets it as the target word (and optionally highlights it in the sentence field). The dialog is fully keyboard-driven, with Enter to export and Esc to cancel. Everything else sits behind a collapsed "More" section, or is deleted.
- **Settings:** superseded by S13: one screen with no Advanced screen, and most options removed. Originally: one Essentials screen (AnkiConnect URL, deck, note type, field mapping, audio padding, the mining shortcut, subtitle appearance, and per-site toggles), with an Advanced screen behind it. Settings for deleted features are deleted.

### Add

- **Known words and i+1 lines:** a Known button on the word card ([#91](https://github.com/a-mcmasters/zinvanger/issues/91)), and a dotted underline on the one new word of a qualifying line. Known words come from local Known records and the Anki vocabulary decks. See the [S14 handoff](slices/S14-known-words-and-i-plus-one.md).
- **Built-in dictionaries:** open definitions and mine subtitle words using locally imported Yomitan dictionaries. Choose the subtitle language per track and keep multiple definition languages available. See the [S15 spec](slices/S15-built-in-subtitle-dictionaries.md).
- **Agent hand-off contract (S4):** mined cards are recognizable and complete enough for the definition agent to process them. One possibility is a `needs-definition` tag plus the word in the word field. The details depend on the open questions below.

### Remove (candidates; each one is its own slice, confirmed before deleting)

- Firefox MV2 and Firefox Android builds, mobile overlay and gestures, and the Firefox audio-recorder path.
- Site integrations other than the six above.
- The docs site `docs/`. Keep the web app (`client/`, `ffmpeg/`, `common/app`) and side panel: S14 and S15 ship on the local-file player, and the side panel hosts transcript browsing and mining history.
- WebSocket and external API (`external-api/`, `common/external-commands`, `scripts/web-socket-server`).
- WaniKani, statistics and the legacy dictionary settings tab (`common/wanikani`, `dictionary-statistics`, the statistics overlays, `DictionarySettingsTab`). Keep the dictionary DB and annotation logic for word status and i+1. Keep the Yomitan adapter and its settings available for tracks that use the external provider.
- Localization other than English, and the Crowdin workflow.
- Tutorials and first-run screens, recipes, settings profiles, bulk export, animated WebP, manual recording (the last one to be confirmed).
- `plugins/anki` (the Python add-on).

## 6. Non-goals (for now)

- Renaming or rebranding the fork.
- Publishing to the Chrome Web Store. The extension is loaded unpacked.
- Building definitions or any LLM into the extension. The agent handles that outside it.
- Keeping upstream merges easy. Upstream fixes are cherry-picked by hand when wanted. **Exception:** the NPO work also has an upstream draft PR (killergerbah/asbplayer #1491). It can be finished upstream independently, and the fork doesn't wait on it.

## 7. Constraints and conventions

- AGENTS.md's upstream rules about docs updates, web-app/extension backward compatibility and Crowdin stop applying once the related code is deleted. S0 adds a "Fork conventions" section to AGENTS.md saying this.
- `pnpm run verify` stays the gate. Pruning slices update the verify scripts when they remove packages.
- Every slice leaves the extension working in Chrome on YouTube and Netflix. That's the smoke test.

## 8. Open questions

1. **Agent contract:** how does your agent find new cards? By tag, by an empty definition field, by deck, or by a list you hand it? What note type and field names does it expect? Should the extension mark the target word inside the sentence (for example `<b>word</b>`)?
2. **Mining history:** kept in the side panel (including failed-mine Retry in `ZIN-5`).
3. **Screenshots:** they're off for your cards. Should screenshots and image capture be deleted entirely, or kept in the code but disabled?
4. **Second subtitle track:** do you ever load an English track alongside the Dutch one?
5. **Stremio:** keep it or drop it?
6. **NPO upstream PR:** will you keep pursuing upstream PR #1491, or is the fork now the only place this lives?

## 9. Slice roadmap (re-ranked after each slice)

The order puts quick wins on your daily workflow first, then pruning, which shrinks the settings for free, then consolidating what's left.

| # | Slice | Value | Size |
|---|---|---|---|
| S13 | **UI redesign** ([spec](slices/S13-ui-redesign.md)). Pick a design direction from three mocks, then new design tokens, one settings screen, in-video controls and menus. Runs ahead of S2. | Fixes the top pain | L (5 sub-slices) |
| S14 | **Known words and i+1 subtitles** ([spec](slices/S14-known-words-and-i-plus-one.md)). Ship the word-card action first, then the Anki source and subtitle cue. | Click-to-mine workflow | M |
| S15 | **Built-in subtitle dictionaries** ([spec](slices/S15-built-in-subtitle-dictionaries.md)). Import Yomitan dictionaries and use them for subtitle lookups and mining without the Yomitan extension. | Local dictionary import, word card, and annotation integration | L |
| S0 | **Baseline and fork conventions.** Build, load unpacked, mine one card on YouTube and Netflix, record the metrics in section 4, add fork conventions to AGENTS.md. | Safety net, numbers to compare against | S |
| S1 | **Land NPO Start.** Merge `feat/npo-start-subtitles` into `main` after a manual check on NPO Start. | Dutch content works | S |
| S2 | **Lean Anki dialog.** The default view is sentence, word and audio. Tags, slider, source, URL, image and tracks go under "More". Actions are reduced to Export and Update last. | Fixes clutter | M |
| S3 | **Click a word to make it the target word.** Clicking or selecting a word in the sentence sets the Word field. Marking it in the sentence is optional. | Fixes word picking | M |
| S4 | **Keyboard-first dialog.** Focus starts on the sentence. Arrow keys move between words, Space picks a word, Enter exports, Shift+Enter updates the last card, Esc cancels. | No mouse | M |
| S5 | **Agent hand-off contract** (blocked on open question 1). | Definitions flow | S–M |
| S6 | **Chrome-only.** Remove the Firefox and Android targets, the mobile overlay and the Firefox recorder. | Pruning | M |
| S7 | **Prune sites.** Keep the six sites, delete the rest along with their `PageSettings`, favicons and manifest entries. | Pruning, fewer settings | M |
| S8 | **Remove WaniKani, statistics and the legacy dictionary settings tab.** Preserve the dictionary DB and annotation build. Carry forward controls for the external Yomitan provider and the built-in provider in S15. Run the i+1 measurement before removing statistics. | Pruning; DictionarySettingsTab alone is 2.4k lines | M |
| S9 | **Remove the external API and WebSocket.** | Pruning | S |
| S10 | ~~Remove the side panel~~ — **Dropped** (keeping the side panel for transcript browsing & mining history). | — | — |
| S11 | **Remove docs, plugins, and non-English locales.** Keep the web app and ffmpeg for the local-file player. | Pruning | M |
| S12 | **Settings: Essentials and Advanced** on what's left. | Fixes overload | M |
