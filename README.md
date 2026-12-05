<p align="center">
    <img src="./extension/public/icon/icon128.png" width="75" height="75" style="border-radius: 16px" alt="Zinvanger" />
</p>

<div align="center">

[![GitHub Workflow Status](https://img.shields.io/github/actions/workflow/status/a-mcmasters/zinvanger/verify.yml)](https://github.com/a-mcmasters/zinvanger/actions/workflows/verify.yml)
[![GitHub License](https://img.shields.io/github/license/a-mcmasters/zinvanger)](LICENSE)

</div>

# Zinvanger

Zinvanger is a hard fork of [asbplayer](https://github.com/asbplayer/asbplayer) built for learning Dutch from streaming video and local video files. It turns a Dutch subtitle line into an Anki card with the sentence, audio clip, target word, and optional meaning and English translation.

Zinvanger targets Chromium browsers (Chrome, Brave, and Edge) with an unpacked extension, plus the [Zinvanger web app](https://a-mcmasters.github.io/zinvanger/) for local files.

## What it does

- **Click-to-mine word cards.** Click a subtitle word or underlined phrase to see its meaning, mark it **Known**, or **Mine** it to Anki through AnkiConnect. When a word card is open, <kbd>Ctrl + Shift + X</kbd> mines that word directly.
- **Built-in Yomitan dictionaries.** Import format-3 Yomitan dictionary ZIP files in Zinvanger settings with no separate Yomitan extension or Python bridge. Lookups handle Dutch inflections, multi-word phrases, Dutch separable verbs, and contextual meaning selection. External Yomitan remains selectable per track.
- **Known words and i+1 cues.** Mark words **Known** from the word card and configure **Known-word decks** and **Word fields** from Anki. Subtitle lines with one unknown word underline that word.
- **Sentence translation.** Add a **DeepL API key** in settings to translate the sentence into English in the Anki dialog. The key stays in your browser and goes only to DeepL.
- **Dutch streaming sites and subtitle controls.** Auto-detect subtitles on YouTube, Netflix, Amazon Prime, Disney+, NPO Start, and Videoland, alongside other asbplayer integrations and drag-and-drop subtitle files. Zinvanger remembers subtitle track choices and per-video subtitle offsets, and keeps keyboard shortcuts and playback modes such as auto-pause, condensed playback, fast-forward, and repeat.
- **Local-file web app.** Drop local video and subtitle files into the [Zinvanger web app](https://a-mcmasters.github.io/zinvanger/) to use the same word cards, known words, i+1 cues, audio track selection, and Anki mining outside streaming sites.

## Project direction

Zinvanger is reshaped in small vertical slices around this Dutch mining workflow rather than staying synced with upstream asbplayer. See [`specs/product-spec.md`](specs/product-spec.md) for the product spec and [`specs/README.md`](specs/README.md) for the slice status.

## Install the Chromium extension

Zinvanger is not published on the Chrome Web Store. Build the extension and load it unpacked.

1. Clone this repository and install dependencies with the Node.js and pnpm versions in [`project.json`](project.json).

```sh
pnpm install
```

2. Build the Chromium extension from the repository root.

```sh
pnpm --filter @project/extension build
```

3. Open `chrome://extensions` in Chrome (`brave://extensions` in Brave, or `edge://extensions` in Edge).
4. Turn on **Developer mode**, click **Load unpacked**, and select `extension/.output/chrome-mv3`.

## Getting started

1. For streaming video, [install the Chromium extension](#install-the-chromium-extension). For local files, open the [Zinvanger web app](https://a-mcmasters.github.io/zinvanger/).
2. Install [Anki](https://apps.ankiweb.net/) and the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on.
3. Open Zinvanger settings and configure your AnkiConnect URL, deck, note type, and card fields.
4. Set up a dictionary for subtitle lookups in settings.
    - To use built-in dictionaries, import one or more format-3 Yomitan dictionary ZIP files, choose **Built-in dictionaries**, and set **Subtitle language** (for example, `nl`).
    - To use an existing [Yomitan](https://yomitan.wiki/) setup, select **External Yomitan**.
5. Optional: set **Known-word decks** and **Word fields** to enable i+1 underlines, and add a **DeepL API key** for English sentence translations.
6. Play a video on a supported streaming site, or drop a video and subtitle file into the web app. If subtitles do not load automatically, drop a subtitle file onto the video.
7. Click a word in the subtitle to inspect its meaning, mark it **Known**, or click **Mine**. Press <kbd>Ctrl + Shift + X</kbd> to open the Anki dialog for the current line or open word card.

## Docs and contributing

- Read [`specs/product-spec.md`](specs/product-spec.md) for Zinvanger's goals and roadmap.
- Read [`docs/docs/intro.md`](docs/docs/intro.md) for the upstream-derived user guide.
- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a pull request.
- Report bugs or request features on the [Zinvanger issue tracker](https://github.com/a-mcmasters/zinvanger/issues/new/choose).

## License

asbplayer is licensed under the GNU Affero General Public License version 3 or later (AGPL-3.0-or-later). Portions of this software are licensed under the MIT License.

Zinvanger is a modified fork of [asbplayer](https://github.com/asbplayer/asbplayer) by R-J Lim and contributors, modified by Alex McMasters since 2026. Modifications are distributed under the same AGPL-3.0-or-later license. See the git history for the full list of changes, and see the [asbplayer repository](https://github.com/asbplayer/asbplayer) for upstream contributors, sponsors, and translators.
