# Word card

Clicking a word in the overlay subtitle opens the word card (living-subtitle UI) with that word's dictionary entry, and the user can mark the word Known.

## Sub-features

- `card-open` clicking a word opens the card for it, with its definition (or an error line if the lookup fails).
- `card-known` `Known` saves the word as known in the extension's dictionary DB; the button turns into `✓ Marked known`, and annotated tokens for that word change highlight.

## How to get to it (user POV)

- With subtitles loaded and the video paused, click a word in the subtitle line over the video.

## Driving it with Playwright (`scripts/`)

Driven live 2026-12-03 (not yet a journey).

Preconditions:

- Subtitles loaded with the [drop journey](./extension-load-subtitles.md) steps (seek to 6 s, paused).
- Tokens are **not** needed. Annotations (`[data-asb-token-start]`) come from the track's dictionary provider (the Yomitan tokenizer, or imported dictionaries on a built-in track since #121), and annotation features start disabled, so a fresh profile shows none (seen 2026-12-03 even with the user's Yomitan running). A built-in-track recipe (imported dictionary, annotations on) is not written yet. The click falls back to the plain word under the pointer.
- Lookups go to the track's dictionary provider: by default the external Yomitan API at its default local URL. **A fresh profile reaches the user's own Yomitan** if it is running, the same way it reaches their Anki. Lookups are read-only, so that is acceptable; say in the report that the definition came from the user's Yomitan. Without one the card shows a `livingSubtitle.error.*` line instead of a definition.

Steps:

- **Open the card.** Find the word's box with a DOM `Range` over its text inside the `.asbplayer-subtitles` element and click its centre with `page.mouse.click` (the host needs a trusted click; `dispatchEvent` does nothing). Wait for `extFrame(page, 'living-subtitle')` (a real `living-subtitle.html` frame). Expect the clicked word and its definition (or the error line) in the frame text.
- **Mark Known.** Click `getByRole('button', { name: /^Known$/ })` in the card frame. Expect `✓ Marked known`. A highlight change is visible only if the line had tokens.

## Gotchas

- The card's `Mine` button exports through AnkiConnect: point the extension at `fakeAnkiConnect` first (SKILL.md) or do not press it.
- `Known` is enabled even after a failed lookup; it stays disabled only while the lookup or the save is pending.
- Click with the mouse at the word's box: `locator.click()` may hit the overlay toolbar's hover layer instead.
