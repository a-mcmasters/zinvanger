# Mine from Jellyfin Desktop on Windows

The Zinvanger plugin uses the native player in portable Jellyfin Desktop. It reads the active text subtitle, captures a still, and opens an editable Anki draft. When Jellyfin provides a playable local file and the selected audio track can be identified, FFmpeg extracts the audio for that subtitle.

## Install

Install Node.js and FFmpeg and add both to PATH. Open Anki with AnkiConnect enabled. Start portable Jellyfin Desktop once to create its default profile, then run the installer. Specify an existing Anki deck and note type, plus the folder that contains your Jellyfin media.

```powershell
pwsh -File plugins/jellyfin-desktop/install.ps1 -Deck 'Dutch::Mined' -Model 'Dutch — mined sentence' -Library 'D:\Media'
```

The installer restarts Jellyfin Desktop and adds **Zinvanger - Mine Jellyfin Subtitle** to the Start menu. It assigns **Ctrl+Alt+M** and configures a local Windows named pipe for mpv. Run it again to change the deck, note type, or fields. Set `-AudioField ''`, `-ImageField ''`, or `-SourceField ''` if your note type omits that field.

## Mine

Play a video with a text subtitle track selected. Pause with the line you want on screen and press **Ctrl+Alt+M**. Review the draft, fill in any definitions or translations, then click **Add** in Anki.

The plugin needs text subtitles. Bitmap subtitles and text rendered into the video cannot supply the sentence. Audio extraction requires Jellyfin and the media files to be available on this PC.

## Clickable subtitles

With the mining plugin installed, open Anki and run the overlay installer in PowerShell 7. It also requires Node.js 24 and Python 3. Pass the Yomitan format 3 dictionaries that match the subtitle language:

```powershell
& .\plugins\jellyfin-desktop\install-overlay.ps1 -Dictionaries @(
    "$env:USERPROFILE\Downloads\wty-nl-en.zip",
    "$env:USERPROFILE\Downloads\wty-nl-nl.zip"
)
```

In Jellyfin Desktop, select a text subtitle track and click a word. Playback pauses and the overlay shows local dictionary matches for the word and its inflection targets. Select a definition and choose **Open Anki draft**. The draft includes the clicked word and selected definition alongside the existing sentence and media fields. The desktop lookup currently handles individual words.

The Windows overlay follows Jellyfin Desktop and starts when you sign in. To close it, right-click the subtitle and choose **Exit Zinvanger subtitles**. To reopen it, search the Start menu for **Zinvanger - Clickable Jellyfin Subtitles**. Jellyfin's server dashboard lists server plugins.
