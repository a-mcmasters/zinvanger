# S14: Known words and i+1 subtitles

Status: In progress (code done, manual check pending)

Issue [#91](https://github.com/a-mcmasters/zinvanger/issues/91) tracks the Known action. This slice is the handoff for that action and the i+1 cue. See the [approved interactive mockup](S14-i-plus-one-mockup.html) and the [current word-card behavior](S13-u3-living-subtitle.md#verification-log).

## Problem

While watching Dutch video, the learner wants to spot a sentence worth mining and tell Zinvanger when a word is already familiar. The clicked-word card already pauses and shows the meaning and Mine. The old hover shortcut for marking a word known depends on annotations being enabled, and the settings redesign removed the panel that exposed those controls.

## User flow

1. In the existing Anki settings, choose **Known-word decks** and **Word fields**. For the owner's collection, select **Dutch** (includes its subdecks) and **Word**. These are separate from the export destination and its field mappings.
2. Watch as usual. A qualifying main-track subtitle shows a dotted amber underline on its one new word. Playback continues.
3. Click the word. Playback pauses and opens the existing word card. Clicking a regular subtitle word still opens the same card.
4. Choose **Known** to save the word locally for the active profile. While saving, disable that action. On confirmation, show **Marked known**, leave the card open and remove the underline once the line's statuses update. On failure, leave the card open and offer Retry. Mine stays available.
5. Choose **Mine** to use the existing export flow for the selected word and captured subtitle. Direct export reports success after Anki confirms the save. If configured to open the Anki dialog, keep that behavior. The line ceases to qualify once the new Anki card's status is available.
6. Dismiss the word card and resume playback manually.

## Scope and decisions

- Ship the Known action first on both the extension desktop overlay and the web app's word card. It works with annotations off, Anki closed, and Yomitan unavailable. Reopening a card can offer Known again. Repeated writes are safe.
- Ship the Anki source and i+1 cue second. Cue analysis is active on the main track when both Known-word decks and Word fields are configured. A fresh profile leaves those inputs empty. The default Yomitan URL alone does not activate the feature. Clearing either input turns the cue off. Preserve any pre-existing annotation or status settings.
- Reuse the current tokenizer and status resolver. The tokenizer is the track's dictionary provider: external Yomitan today, or the built-in provider once [S15](S15-built-in-subtitle-dictionaries.md) S15.3 lands. A qualifying line has exactly one distinct **Uncollected** word, at least two distinct known words, and zero **Unknown** words. Use the existing `isTokenStatusKnown` threshold (Learning or higher). **Unknown** includes an Anki card that has been created but has yet to be studied. A local Known record uses the fully known status and takes precedence through the existing resolver.
- Count repeated occurrences of the same case-normalized surface form once and underline its first occurrence. Use the status resolver's supported form and lemma matching. Exclude punctuation, numbers without letters, and explicitly ignored tokens from the count. Leave proper names in the count for v1.
- Show a cue only when tokenization and status collection for the whole line are ready. Treat a missing or failed response as unresolved, even if the available results suggest a candidate. A resolved Uncollected status is a valid result. If the track's provider fails (Yomitan for an external track, local storage or analysis for a built-in one) or the configured Anki source has never completed a cache load for this profile, render a plain subtitle for this feature. A successfully loaded cache can be used while Anki is offline.
- The cue is for the main video subtitle. Keep the current selected-word styling and its click target. Automatic pauses, playback recipes, statistics changes, a bulk Known action, an undo button and persistent status display on reopened cards are outside this slice.

## Plan

### 1. Save Known from the word card

- In `common/living-subtitle/living-subtitle-controller.ts` and `common/components/LivingSubtitleCard.tsx`, add the Known action and its idle, pending, confirmed and retry states. Use a request guard independent of lookup and mining. Invalidate the UI result on close, word change, profile change or teardown. A definition retry preserves Known state.
- Route the action through `LivingSubtitleUi.tsx`, `living-subtitle-host.ts` and `Binding._createLivingSubtitleHost` in the extension. In the web app, pass the `DictionaryProvider` from `App.tsx` to the word card actions in `VideoPlayer.tsx`. Use the existing dictionary storage implementations and bulk-save RPC. Preserve compatibility with older extensions.
- Capture the profile at click time, request storage persistence and write through `DictionaryProvider.saveRecordLocalBulk` using `getFullyKnownTokenStatus()` and `ApplyStrategy.ADD`. Wait for the word's lookup, as Mine does, and save its usable lemmas, including alternatives. Storage handles a save without lemmas: it keeps an existing record's lemmas and falls back to the clicked surface form for a new record. Do not offer Known for tokens with no letters.
- Show success only if the returned `savedTokens` contains the clicked token. Bound the wait (about 10 seconds) and allow Retry. Keep the existing hover shortcut path intact. Refresh current annotations when enabled, and avoid queueing refresh work when every track is disabled.

### 2. Wire the Anki vocabulary source and draw the cue

- Put the two controls in `common/components/AnkiSettingsTab.tsx`. Reuse the main track's `dictionaryAnkiDecks` and `dictionaryAnkiWordFields`, and update the nested track settings without overwriting unrelated fields. Use the usual settings persistence and profile routing. Reuse the current Anki cache in `common/dictionary-db/dictionary-db-anki.ts`, including its subdeck matching. Changing the source must invalidate or rebuild the relevant cache before the new results can drive cues. Keep existing sentence-field settings available to the legacy annotation paths. The i+1 vocabulary source uses the selected word fields.
- Use one shared activation predicate for i+1 in `common/settings/settings-dictionary.ts`. Wire it into annotation building and status collection on the main track. Carry the activation and status-readiness information to rendering. Reuse the existing build, cache invalidation and refresh paths for saves and Anki changes. Do not enable unrelated visual annotations or surface an annotation failure decoration solely because the cue could not be computed.
- Evaluate the line in `common/annotations/render-annotations.ts` using the resolved tokens available to `computeRichText`. Apply the cue to the existing actionable word span, without changing the text or its offsets. Bound work to the existing subtitle analysis window and handle progressive subtitle updates.
- Add strings to `common/locales/en.json` and run the locale merge. Document setup and the click flow in the mining guide. The shared app changes need client and extension compilation.

### Collection preparation

Use a plain `Word` field containing the Dutch targets the card teaches. Keep sample sentences, prompts, translations and audio tags out. Include explicit inflected forms where useful, such as `zijn was waren geweest`.

The owner's desktop Anki sync succeeded with no changes. The phone's latest reviews still need verification before editing the collection schema. Prepare a separate dry run of the collection changes, particularly extracting only the highlighted target from B1 sentence cards and stripping sound tags from vocabulary fronts. Keep any existing populated `Word` values. Collection writes and any one-way full sync are separate from implementing this slice.

## Acceptance criteria

- [ ] With default annotation settings and Anki closed, clicking a Dutch word and choosing Known saves it to the active profile. A lookup outage still permits a surface-form save. Mine remains available.
- [x] A rejected or timed-out write offers Retry. Double-clicks and stale results after close, word change or profile change do not apply a confirmation to the wrong card. A successful retry shows one confirmation. Saving with annotations off does not start a refresh loop.
- [ ] The feature reads existing notes from the selected decks and subdecks using the selected word fields. Changing the vocabulary source updates the cue and leaves the mining destination intact.
- [x] A line with two distinct known words and one distinct Uncollected word underlines its first occurrence. Test repeated words, zero or two new words, an Unknown word, a partial result, and unavailable external Yomitan. After S15.3, also test a built-in track with Yomitan stopped. No cue appears on secondary tracks.
- [ ] Clicking the cue opens the existing word card. Known clears the cue after the write is confirmed and the status refreshed. Mine still uses the captured word, subtitle and original audio through the configured export flow.
- [ ] Cover the shared controller and candidate rule in tests, plus the extension and web app save paths. Run `pnpm run verify` and manually check the Chrome overlay on YouTube and Netflix, plus the web app's local-file player.

## Verification log

- One-episode check: use a Dutch subtitle file from an episode the learner would watch and the configured Anki vocabulary source. Record the qualifying share and inspect a sample for false cues from names, repeated words and Dutch forms. Use the result to inform tuning before S8 removes statistics. This is an evaluation, not a preset coverage target.
- `pnpm run verify` passed on 2026-11-25 after the round-two fixes. The run passed 2,598 common, 26 client, 559 extension, 51 script and 203 FFmpeg tests. FFmpeg skipped 13 platform-gated tests on Windows. Git Bash ran the full command with a `jq` wrapper that stripped CR from native Windows output for `loc-keys-match` and `page-file-references-are-correct`.
- The extension binding and web player tests switch the active profile while a Known save is pending and verify that the old result cannot confirm or refresh the current card. Tests also cover lookup and save deadlines, Retry, double-clicks, saving with default settings, retaining a local record after an invalid clipboard import, and resolving a Known surface-form save after Yomitan recovers.
- The Anki cache records the rebuild inputs of the last completed build for each profile and track. Those inputs include the Anki endpoint, decks, word fields, effective sentence fields, Yomitan parser settings and maturity cutoff. Completion is written in a transaction that checks build ownership. Tests cover rejected ownership, cache builds for inactive profiles and the requested profile's active recipe.
- Annotation polling retries incomplete builds even when the recent-card set is empty. A settings reset invalidates results from its previous polling generation. The builder republishes subtitles after a source change and reloads statuses when the replacement stamp arrives. Rendering compares the published source with the current source. The tests cover deck, endpoint and sentence-field changes and a plain subtitle during a Yomitan outage.
- Legacy annotations still use sentence-field matches when configured. A token whose resolved status comes only from a sentence field counts as Uncollected for i+1. The integration test verifies both behaviors on the same subtitle.
- The extension is 1.26.0. Compatibility tests cover the settings controls and cache-source request on versions 1.25.9 and 1.26.0.
- 2026-11-25, automated browser checks at `3ae6f074`, using the owner's Anki `Dutch` deck with `Word` and Yomitan:
    - **Web app:** selected the deck and field in Anki settings. In a local file, marked "Ik", "kom" and "terug" Known from the word card. Each save confirmed, and "straks" then got the dotted underline. Clicking it opened the card.
    - **YouTube overlay:** used the unpacked extension in Playwright Chromium. The site's caption fetch returned empty files in the anonymous headless session, so the video's Dutch captions were loaded through Open Files. Clicking "wist" opened the card with "wist → wissen", and Known confirmed.
    - **Not tested:** Netflix (needs login and DRM) and Mine on a cued word (writes to the collection).
- One-episode check, Adventure Time S01E01 (Dutch dub subtitles, 213 lines): every line tokenized, the Anki cache completed for the source, and no line qualified (0%). Only 70 cards in the source have a `Word` value (43 cached tokens), so lines rarely hold two known words. Revisit after the collection preparation below.
- Collection preparation, 2026-11-25: a scheduled backup of `Dutch` was exported first. A `Word` field was added to seven note types and filled on 1,829 notes, so 1,864 of 1,916 notes have one (2,091 cards). The 52 English-to-Dutch production notes were left empty, and existing mined `Word` values were kept.
- One-episode check rerun on the same episode after preparation: 39 of 213 lines qualified (18.3%).
    - About 25 cues are useful targets, for example `huisarrest`, `schatje`, `paniek`, `hoogheid`, `waarheid`, `beiden`, `vanuit` and `definitieve`.
    - Yomitan multi-word expressions cue as one target, for example `kom op`, `of zo`, `dol op` and `Wat is er`.
    - About 9 cues are interjections or particles: `Oh` three times, `hoor` three times, `Wow`, `Oké` and `Hé`. Two are fragments of split names: `Bubbeli` from Bubbelien and `Blok` from Blokkado.
    - Marking a noise word Known removes it for later lines. Consider an interjection exclusion if that proves tedious.

### Built-in Dutch target selection, 2026-12-06

The main Dutch track can group five dictionary-confirmed expressions for i+1, namely `dol op`, the encouragement `kom op`, utterance-final `of zo`, the formula `graag gedaan`, and `aan de hand` in contexts such as `wat is er aan de hand?`. The word card opens the full underlined span. Anki cache builds use the same segmentation. An unreviewed word still blocks a cue. Interjections provide no known-word credit, and a dictionary-identified proper name can contribute known context once learned.

The evaluation froze one local Dutch Anki `Word` profile and the Dutch–Dutch and Dutch–English WTY dictionaries. Codex labeled the exact useful span or no target, using the frozen profile's word statuses. Each score compares the starting revision (`04300882`) and the changed renderer on the same cues. A wrong span counts as an incorrect underline and a miss when a useful target exists.

| Sample | Cues | Useful targets | Correct / all underlines, before → after | Missed targets, before → after |
| --- | ---: | ---: | --- | --- |
| Development · Bluey and Adventure Time, S01E02 of each | 290 | 53 | 43/73 → 50/56 | 10 → 3 |
| Held out · Gravity Falls S01E02 | 86 | 13 | 10/16 → 12/16 | 3 → 1 |

Development labels were checked for whole-word offsets and the two-known-words minimum outside the target span. The held-out labels were recorded after the rules were frozen and before either system's predictions were inspected. On 12 additional authored phrase cases, exact cue decisions improved from 8/12 to 12/12. Those cases are separate from the episode samples.

The four remaining held-out false positives were `Grobbelzomper`, `Mabel`, `nou` and `Huh`. The missed target was `bever` beside `Cool`. These results cover one vocabulary profile and one held-out episode sample.

### Five-attempt Dutch hillclimb

The continuation started at `c14a300e`. Before tuning, we froze the learner profile, the full Dutch WTY archives, exact-span labels, and scoring code. The development sample kept the original 290 cues and added 130 from *Over the Garden Wall* S01E04. The goal was at least 30% fewer incorrect underlines across these 420 cues, preserving each previously correct target, with a minimum of five measured attempts. Each accepted change also had to pass the focused regression suite and all 12 authored phrase controls. The original *Gravity Falls* holdout was retired.

| Development experiment | Correct underlines | Incorrect underlines | Missed targets |
| --- | ---: | ---: | ---: |
| Starting commit | 71 | 16 | 8 |
| 1. Treat breath interjections such as `pff` and `oeh` as asides | 71 | 14 | 8 |
| 2. Suppress uncollected grammatical forms such as `dat-ie` and `is-ie` | 71 | 12 | 8 |
| 3. Skip the `O` in punctuation-delimited `O ja` and `O nee` openers | 72 | 11 | 7 |
| 4. Group the dictionary-defined dismissal `laat maar` at utterance boundaries | 73 | 11 | 6 |
| 5. Recognize dictionary-defined `ook alweer` in direct recall questions | 73 | 10 | 6 |

All five changes were kept. The last change prevented an incorrect underline on `nou`. The sentence still contained two uncollected items, so the renderer abstained and the intended phrase remained a miss. Subsequent cache and token-boundary fixes preserved every development prediction. On the full dictionary, `verkeerde` was known in one authored control. Its label was corrected before the freeze.

After the final code was frozen at `6c197aaf`, the blind command verified the input hashes, attempt log, and development target. It ran the baseline and final renderer once on two independently Codex-labeled samples. The exact underline or abstention was identical for every cue.

| Blind sample | Cues | Correct underlines, before → after | Incorrect underlines, before → after | Missed targets, before → after |
| --- | ---: | ---: | ---: | ---: |
| *Avatar* S01E04 | 140 | 21 → 21 | 7 → 7 | 3 → 3 |
| *Boer zoekt Vrouw*, unscripted special | 140 | 33 → 33 | 7 → 7 | 6 → 6 |

The 37.5% reduction in incorrect development underlines did not repeat on these fresh subtitles. Names and titles accounted for six of the 14 incorrect blind underlines, including three occurrences of the same title. Eight of nine missed targets spanned multiple words. Another run should test contextual name and title recognition with fresh episodes and an additional learner profile.

### Deviations and limits

- The cue appears on the first annotation build after the cache marks the source, which can lag a completed cache build by up to the 10-second refresh interval when no tokens changed.
- The Anki tab writes the whole `dictionaryTracks` array with track 0 changed, as the dictionary tab already does. The settings form has no partial update, so a concurrent edit to another track from a second view can be overwritten.
- With a lookup outage, an older extension rejects a Known save without lemmas, and the card offers Retry.
