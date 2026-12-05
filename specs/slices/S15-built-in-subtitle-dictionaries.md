# S15. Built-in subtitle dictionaries

Status: Draft spec

## Problem

To look up a subtitle word, Zinvanger sends the text to a local Python bridge. The bridge asks the Yomitan extension to query dictionaries installed in its browser profile. A learner should be able to set up dictionaries in Zinvanger and click, read, or mine a subtitle word with both Yomitan processes absent. This is a personal tool for learning Dutch, so Dutch is the target. The engine stays language-agnostic, with no per-language rules, so other subtitle languages can use the same flow later. [Current lookup setup](../../docs/docs/guides/local-whisper.md#word-lookup-on-the-video) · [Yomitan API](https://github.com/yomidevs/yomitan-api)

## User flow

1. Open **Dictionaries** in Zinvanger and import one or more Yomitan ZIPs. See each dictionary's name, source language, definition language, and import status. Enable, reorder, replace, or remove imported dictionaries there.
2. Choose **Built-in** and a subtitle language for a track. The selected language determines which dictionaries can match its words. Use the dictionary's source language when present. Ask for the language when an older ZIP omits it.
3. Click a subtitle word. See the meanings from matching dictionaries in the configured order, each labeled with its dictionary, with examples and attribution where the dictionary has them. Clicking an inflected form such as `ging` shows the meanings of `gaan`. Clicking a word inside a listed phrase such as `op zoek` also offers the phrase. Put Dutch definitions first by ordering Dutch-to-Dutch above Dutch-to-English.
4. Pick a meaning in the word card, then choose **Mine** or **Known**. Mine uses the selected meaning and the captured subtitle, surface word, and media. The existing Anki sentence translation remains independent of the dictionary. Known uses the same word-status rules as the current card, with the built-in lookup supplying the lemmas defined below.

## Scope and decisions

- Support format 3 Yomitan term dictionaries, including multiple term banks, plain text, structured content, and `[lemma, [rules]]` deinflection glosses. WTY uses all three: in `wty-nl-nl`, 77.6% of distinct terms are deinflection glosses only. Import files supplied by the learner. The dictionary data stays on the device. [Yomitan dictionary format](https://github.com/yomidevs/yomitan/blob/master/docs/making-yomitan-dictionaries.md)
- Read definition tags for part of speech. Read term tags and rank-based frequency entries when a dictionary has them, and report frequency as a capability gap otherwise. WTY has neither, so cover both with a small synthetic fixture.
- Match by source language. Definition language distinguishes dictionaries in the UI and does not determine which subtitles they match. Read the language from per-track settings rather than inferring it from short subtitle lines. Use the same dictionary ordering in the web app and on the streaming overlay.
- Report a capability gap explicitly when an existing annotation feature requires a parser or metadata the built-in provider lacks. Per-language word splitting or deinflection rules are out of scope; add them later only when a language needs them.
- Keep the existing external Yomitan provider selectable, with its stored configuration and behavior preserved. Make an explicit provider choice per track. Existing profiles retain external Yomitan until the learner switches. A built-in track never sends text to Yomitan or relies on its extension state, in every phase of this slice.
- Preserve current behavior with unknown words, missing dictionaries, and lookup failures. Distinguish a completed lookup with no entry from storage or import failure. Keep playback, Known, and Mine available. Existing profiles, review status, deck selections, and Anki mappings stay with the vocabulary store.
- Full Yomitan popups over unrelated pages, cross-device dictionary sync, automatic dictionary downloads, custom dictionary styles, media import, MeCab, and kanji-specific rendering are outside this slice. Keep the external provider for those annotation capabilities it already supplies.

### Matching rules

- **Input.** A word-card lookup passes the cue text and the clicked UTF-16 span, on the first lookup and on retry. Passing the clicked word alone hides phrases like `op zoek`.
- **Candidates.** Collect the exact clicked form, the case-folded form, and every contiguous multiword entry that covers the clicked span. Rank in three tiers, then by dictionary order: phrases with their own definitions, longest first; then the clicked word; then phrases that only redirect. This keeps `'s avonds` and `aan de hand` first, while `ging nach` (a form of `nachgehen`) and `ging na` (`nagaan`) rank below `gehen` and `gaan`. At the start of a line, the lowercase form outranks a capitalized exact match. In `wty-nl-nl`, `Het` and `De` have no entry, and `Ga`, `Kom`, and `Ja` match names. Keep the click's surface word for mining whatever entry wins.
- **Words.** Keep a leading apostrophe as part of the word, and treat `’` as `'`, so `'n`, `'t`, `'s avonds`, and `z’n` reach their entries. The current splitter turns `'s` into `s` and `'n` into `n`, which match alphabet letters. The click target and the annotation tokens use the same splitter.
- **Inflections.** Follow a deinflection gloss one step to its target and show the target's definitions. Remove duplicate targets. Ignore targets that only redirect or have no definition, and show the clicked form as a miss when nothing remains. Never follow more than one step: `wty-nl-nl` has 1,788 pairs that redirect to each other, such as `goed` and `beter`. The lemma passed to Known is the clicked form when it has its own definitions, and otherwise the targets that have definitions. Marking `goed` Known therefore does not mark `beter`. Clicking `het` also does not mark the 57 pronouns its redirect glosses list.
- **Other languages.** These rules are the same for every space-separated language and rely on the forms the dictionary lists. Keep word splitting behind one function so a language that needs its own rules can add them later without touching the rest.

## Design

The shared provider accepts a track language, the cue text, and the clicked span. It returns ordered dictionary matches with the matched span, headword, lemmas, sense groups, and optional metadata. It exposes bulk token analysis for annotations with input text and UTF-16 offsets preserved, and lemmatization for Anki field text. Model a successful miss as a result and a broken lookup as an error. Existing callers consume these results without parsing ZIPs or talking to IndexedDB.

The word card renders sense groups through a new safe structured-content renderer. The current gloss path in `common/yomitan/yomitan.ts` drops `<details>`, where WTY keeps examples and attribution. It also keeps only the first sense. The renderer allows only a fixed set of elements, never raw HTML or remote resources. The card's single text definition becomes a list of meanings with one selected. This is new card UI and needs design review.

Use browser-local indexed storage and import in batches off the playback thread. Parse one term bank at a time: in a probe on the real ZIP, memory peaked at 524 MB that way, against 814 MB when every bank was unpacked at once. The standalone web app owns its store. The extension owns the store shared by its settings, side panel, and overlays, and already requests `unlimitedStorage`. Content scripts use the existing extension messaging pattern to request lookups instead of opening a database on each streaming site's origin.

In extension-backed mode, the web app uses the built-in provider only with an extension version that ships it. Gate it on a new `ChromeExtension` capability. With an older extension, the web app gets settings from the extension and keeps dictionaries in app-local storage (`supportsDictionary` needs 1.14.0, `supportsAppIntegration` 1.0.0). In that case, hide **Built-in** and ask the learner to update the extension. Label the storage location in settings so users can tell where an import is available.

Use a small engine on the repo's existing `fflate` and `Dexie`: an importer, a term index, and the matching rules above. The 2026-11-30 spike compared it with [`yomitan-core`](https://github.com/louismollick/yomitan-core) 2.3.0 on the same dictionaries and click cases, in Node with in-memory storage.

|                                            | Small engine    | `yomitan-core` 2.3.0                                        |
| ------------------------------------------ | --------------- | ----------------------------------------------------------- |
| Right entry first, Dutch (20 cases)        | 18              | 14                                                          |
| Right entry first, German (15 cases)       | 13              | 8                                                           |
| Right entry offered at all                 | 35 of 35        | 34 of 35                                                    |
| Import time, nl-nl + nl-en / de-de + de-en | 12 s / 29 s     | 28 s / 72 s                                                 |
| Peak memory, nl / de                       | 1.3 GB / 2.4 GB | 2.2 GB / 3.5 GB                                             |
| Warm lookup p95                            | 3 ms            | 21 ms (nl)                                                  |
| Minified bundle (gzip)                     | 106 KB (36 KB)  | 2.0 MB (382 KB)                                             |
| Browser storage                            | Dexie           | none: needs a hand-written IndexedDB backend or SQLite WASM |

`yomitan-core` matches what the external Yomitan shows today, with the same errors:

- It reads the next word as a separable-verb particle: `ging naar` becomes `nagaan`, `zoek naar` becomes `nazoeken`, and `ging nach` becomes `nachgehen`.
- At the start of a line, it ranks the capitalized name entries first, as in `Ga`, `Ja`, `Kom`, and `Der`.
- It misses `z’n`.

Its advantages are Yomitan's glossary renderer and its parser, which S15.3 could still adopt behind the provider. The small engine needs its own structured-content renderer.

Keep engine types behind the provider so the engine can change without rewriting the word card or annotations.

### Import and update rules

Import into a staging revision. Publish it only after all supported banks validate and write successfully. Keep the prior usable revision on failure or cancellation. Reimporting the same dictionary revision is idempotent. An explicit replacement retains the enable and order settings. Ignore optional unsupported content while preserving usable definitions. Reject invalid metadata or malformed term banks with an actionable error.

Bound decompression by each entry's declared size, plus a total cap. fflate stops at the declared size. The caps must admit the real archive: 27.6 MB zipped, about 332 MB unpacked, a 40 MB largest bank, and a ratio up to 13.4×.

Invalidate lookup and annotation caches when the active dictionary revision, ordering, language, or provider changes. Ignore responses started under the previous selection.

## Plan

Land S15.1, then S15.2, then S15.3. S15.3 uses the status and cue contracts in [S14](S14-known-words-and-i-plus-one.md). Each step has its own check. Review the dictionary settings and word-card interaction in S15.2 before merging.

### S15.1. Import and look up dictionaries

- [ ] Add the shared importer, storage schema, matching logic, and provider types in `common/`. Wire the browser storage owners in `client/` and the extension background. Keep imported data separate from learner vocabulary records.
- [ ] Verify the real WTY Dutch-to-Dutch and Dutch-to-English ZIPs. Cover every matching rule above with the cases named there:
    - `ging` and `liep`
    - `goed`/`beter`
    - line-initial `Het`, `Ga`, and `Ja`
    - `'s avonds`, `'n`, and `z’n`
    - `op zoek` and `aan de hand`
- [ ] The spike tuned its rules on its own Dutch cases. Add a held-out set of real Dutch subtitle lines, and report first-meaning and offered rates on it before S15.2.
- [ ] Cover dictionary attribution and examples, and the synthetic term-tag and frequency fixture. Exercise interruption, replacement, duplicate import, and malformed archives. Confirm that reopening storage yields the same entries.
- [ ] Before integrating with playback, record browser import wall time, peak memory, archive size, and lookup latency for the real ZIPs in a real browser with Dexie. Use this as the import and lookup baseline for S15.2.

### S15.2. Use built-in lookup in the word card

- [ ] Add dictionary management and per-track provider and language settings through the existing local and extension-backed settings paths, with the extension version gate. Route `VideoPlayer.tsx` and extension `Binding` through the shared provider contract, passing the cue and clicked span. Adapt the existing Yomitan client to that contract. Reuse the living-subtitle controller for retry, stale-result handling, and mining, and extend its result to a sense list.
- [ ] Until S15.3 lands, render built-in tracks without annotations. Make `BuildAnnotations`, `TrackState`, and the Anki cache build skip built-in tracks, so no Yomitan request is made. Test that a built-in track with colorization enabled makes no request.
- [ ] Import Dutch-to-Dutch and Dutch-to-English in the app. With the Yomitan extension disabled and the Python bridge stopped, click a Dutch subtitle word, switch meaning, and mine it. Verify both the local-file player and the Brave streaming overlay. Test external Yomitan separately with a pre-existing profile.
- [ ] Measure click-to-definition latency on the same machine and subtitle sample with both providers. Proposed release targets are warm local lookup p95 under 100 ms and no playback stalls on the real imports. Record device, archive revision, cold and warm timings, and misses.

### S15.3. Use built-in lookup in annotations

- [ ] Route `BuildAnnotations`, `TrackState`, and the Anki cache build in `dictionary-db-anki.ts` through the provider. The Anki path covers its version check, field tokenization, and lemmatization: today it stops with `noYomitan` when Yomitan is down, which would block S14's cue on built-in tracks.
- [ ] Use the provider for tokenization, lemmas, glosses, and metadata the active backend supplies. Keep the existing Anki and local Known status resolver. Leave unresolved annotations plain when the backend cannot analyze a line. Preserve subtitle text and click offsets during progressive updates.
- [ ] Use a fixed Dutch subtitle sample with inflected verbs, compounds, multiword expressions, punctuation, repeated words, and known-word fixtures. Compare against the same installed dictionaries in Yomitan. Record lookup misses, wrong lemmas, spans, i+1 differences, and time to analyze a full episode. Resolve regressions in supported cases before making built-in the default for fresh tracks with matching dictionaries.
- [ ] Run the repo's verification and the Chrome YouTube and Netflix acceptance checks. Verify Known clears the cue and Mine keeps the chosen meaning and original media. Document import, provider selection, and the supported dictionary features in the annotation and mining guides.

## Acceptance criteria

- [ ] In Brave with Yomitan disabled and its bridge stopped, the Dutch subtitle card shows Dutch and English meanings from imported dictionaries, each labeled with its dictionary, with WTY examples and attribution. Dictionary order controls which meaning appears first. Mine uses the selected meaning after switching between sources.
- [ ] Inflected forms show their lemma's meanings. Line-initial words, apostrophe words, and listed phrases resolve as the matching rules specify. Redirect loops terminate.
- [ ] The Dutch held-out set meets the rates recorded in S15.1. Matching contains no Dutch-specific code, and a track in another language gets no matches from Dutch dictionaries. Dictionary files with missing source-language metadata can be assigned a language at import.
- [ ] Reload restores imports and their settings in the selected storage backend. A rejected or interrupted replacement leaves the preceding revision usable. Switching tracks or dictionaries during a lookup cannot display stale results.
- [ ] The web app and extension overlay both support local lookup. An older extension hides **Built-in** in extension-backed mode instead of mixing stores. Existing external Yomitan settings still work. Missing definitions or import failures leave playback and mining usable.
- [ ] No built-in track makes a Yomitan request in any phase. After S15.3, Known, i+1, and the Anki cache build use local analysis on a built-in track. Tokenization preserves the original subtitle text. Document any unsupported annotation capability and supply the comparison results before changing defaults.

## Verification log

- Spec check confirmed that the downloaded `wty-nl-nl` revision `2026.10.22` is format 3 and has 38 term banks, Dutch source and target metadata, and structured glosses.
- Test dictionaries are WTY revision `2026.10.22` from the `daxida/wty-release` Hugging Face dataset, `latest/dict/<source>/<target>/wty-<source>-<target>.zip`: nl-nl, nl-en, de-de, de-en, ar-en, ja-ja, and ja-en. There is no ar-ar. The four Dutch and German ZIPs are in Downloads.
- 2026-11-30 engine spike: the German archives `wty-de-de` and `wty-de-en` (revision `2026.10.22`, from the same WTY release) import and match through the same code. Results are in Design. The spike ran in Node; browser IndexedDB import time is still the S15.1 baseline.
- 2026-11-30 check outside Dutch and German, for later: without extra rules, Arabic got 8 of 18 cases first (clitics and vowel marks) and Japanese 1 of 15 (no spaces). Spike-only splitting rules raised them to 13 of 18 and 13 of 15. Not in scope; recorded so a future language knows where the seam is needed.
- 2026-11-30 adversarial review (Opus ×2, Codex, DeepSeek) ran probes against the real archive and the current tree. Archive findings:
    - 920,930 rows and 884,129 distinct terms, 685,828 of which only redirect.
    - 1,788 pairs of terms that redirect to each other.
    - No term tags and no frequency bank.
    - 8,960 headwords with `'` and 4 with `’`.
    - No entry for line-initial `Het`, `De`, or `Ik`.
- Tree findings, which the matching rules, design, and plan above now address:
    - The current gloss path drops examples and attribution.
    - The word card passes only the clicked word.
    - The splitter drops leading apostrophes.
    - `BuildAnnotations` and `dictionary-db-anki` still call Yomitan for every track.
    - The web app can mix an extension-backed settings store with a local dictionary store.
- Still waiting on implementation:
    - comparison against Yomitan on a fixed subtitle sample
    - the Dutch held-out set
    - browser IndexedDB speed and quota
    - `pnpm run verify`
    - browser acceptance

    The spike already checked that the German archives work.
