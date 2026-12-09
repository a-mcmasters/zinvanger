---
sidebar_position: 1
---

import project from '@site/src/project';

# Annotation {#annotation}

asbplayer can annotate subtitles to better assist with language learning. Annotation features include:

- **Word Styling**: color/underline/outline, etc. based on a word's status
    - known status can be sourced from and synced with Anki, WaniKani, and/or tracked locally in asbplayer (includes import/export features to help seed known words)
- **Reading Annotation**: readings displayed above each word or based on status
- **Frequency Annotation**: rank-based frequency displayed below each word or based on status (requires at least on rank-based frequency dictionary)
- **Pitch Accent Annotation**: accent patterns displayed on furigana or kana words (requires at least one pitch accent dictionary)
- **Glossary Annotation**: short definitions or explanations displayed for each word
- **Statistics and Comprehension**: provides insights into your known words for the current media.
- **Adaptive Playback**: uses playback modes and annotation data to optimize your learning experience.
- **Word Browser**: manage local and view words synced from external sources.
- **Many more features for future releases!**

:::info
Annotation reads words through a configured [Yomitan](https://yomitan.wiki/) instance and the [yomitan-api](https://github.com/yomidevs/yomitan-api), or through [built-in dictionaries](#built-in-dictionaries).

If you rely on the **local word database**, installing the asbplayer browser extension is recommended so your browser is less likely to delete stored words. If you can’t install the extension, consider periodically exporting your settings and/or local words as a backup.
:::

## Setup {#setup}

1. Open asbplayer **Settings**.
2. Go to the **Annotation** section.
3. Select the track you want to configure.
4. Configure the **Yomitan URL** for that track.
    - You will need a configured [Yomitan](https://yomitan.wiki/) instance and the [yomitan-api](https://github.com/yomidevs/yomitan-api).
    - If the URL is invalid or unreachable, asbplayer will show an error next to the setting.
    - Frequency information requires at least one rank-based frequency dictionary to be available in your Yomitan instance.
5. (Anki users) Configure which cards to source known status information from
    - [`Anki decks`](../reference/settings.md#anki-decks) should typically be left blank to source from all decks, filtering by the fields is usually sufficient.
    - [`Anki word fields`](../reference/settings.md#anki-word-fields) correspond to the field on the Anki note that contains only the target word.
    - [`Anki sentence fields`](../reference/settings.md#anki-sentence-fields) should only be used for Anki notes that do not have a dedicated word field (such as sentence decks). These words are treated as a fallback if a word isn't present in the Anki word fields.
    - To populate the database, use [`Re-build Anki word database`](../reference/settings.md#re-build-anki-word-database) after configuring these fields.
6. (WaniKani users) Visit [WaniKani > Settings > API Tokens](https://www.wanikani.com/settings/personal_access_tokens) to create a token for asbplayer.
    - In the `Token Description` field enter `asbplayer`, leave all `Permissions` unchecked, asbplayer only needs read access to your WaniKani account.
    - Click `Generate token` and copy the generated token into [`WaniKani API token`](../reference/settings.md#wanikani-api-token).
    - To populate the database, use [`Re-build WaniKani word database`](../reference/settings.md#re-build-wanikani-word-database) after configuring the API token.
7. Enable your desired annotation features (styling, reading, frequency, pitch accent, etc.) for that track. Customize other settings as desired.
8. For detailed explanations of each option, see the [Annotation](../reference/settings.md#annotation) section of the settings reference. Keyboard actions are listed in the [Annotation keyboard shortcuts](../reference/settings.md#annotation-keyboard-shortcuts) group.

## Built-in dictionaries {#built-in-dictionaries}

A track set to **Built-in** in [Word lookup](word-lookup-and-translation.md) reads its words from the Yomitan dictionaries you imported, not from Yomitan. Word styling, known status from Anki and local words, i+1, statistics, frequency, and glossary annotation all work this way, and the track never sends text to Yomitan.

- Words are split at spaces and punctuation, keeping a leading apostrophe, so `'s` and `z’n` stay whole.
- When a Dutch dictionary identifies a separable verb, both parts show the status of the whole verb. For example, in `Wij spreken morgen af.`, `spreken` and `af` share the status of `afspreken`. The pair counts once for i+1 and statistics.
- On the main Dutch track with known-word decks and fields configured, i+1 can underline a whole expression such as `dol op` or the encouragement `Kom op!` when an imported dictionary defines it. Click either word to open the phrase. In `Ik kom op de fiets`, the words stay separate.
- The Dutch i+1 underline skips interjections such as `pff` and the opening `O` in `O ja,`. It avoids suggesting grammatical forms such as `dat-ie` and names identified by the dictionary or an introduction. A known name still counts toward the two known words a line needs.
- The dismissal `Laat maar!` and the expression `ook alweer` in a recall question such as `Waar woonde hij ook alweer?` can also be targets. In `Laat maar zien` and `Hij is er ook alweer geweest`, the words stay separate.
- An inflected form such as `ging` takes its lemma (`gaan`) from the dictionary. A form with meanings of its own stays its own lemma. In WTY's Dutch dictionaries, `heeft`, `staat` and `moet` have their own meanings, so a known `hebben` does not mark `heeft` as known.
- A capitalized word is read as its lowercase form first, as at the start of a sentence.
- Frequency needs a dictionary with rank-based frequencies.
- Readings, pitch accent, MeCab, and WaniKani need Yomitan. Built-in tracks skip them.

After switching a track to **Built-in**, use [`Re-build Anki word database`](../reference/settings.md#re-build-anki-word-database) so its Anki words get lemmas from the imported dictionaries.

## Troubleshooting {#troubleshooting}

Please refer to the [common issues](../common-issues.md#annotation) section of the docs for troubleshooting annotation issues. If you can't find a solution there, please submit a <a href={`${project.urls.repo}/issues/new/choose`}>bug report</a> with detailed information about your issue and steps to reproduce it.
