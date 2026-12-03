# Streaming auto-load

On supported streaming sites (YouTube, Netflix, NPO Start and the others in `extension/src/pages.json` with `autoSync.enabled`), the extension discovers the site's subtitle tracks. With no remembered choice it opens the track picker; after a confirmed pick with "Remember these track choices" on, later videos on that site load those tracks with no picker.

## Sub-features

- `auto-first` first video on a site, nothing remembered: the picker opens on its own if the site reports at least one track; no empty tracks load.
- `auto-remembered` remembered language present: that track loads, no picker.
- `auto-missing` remembered language absent: nothing loads, no picker (unless prompt-on-failure is on).
- `auto-none` remembered "no subtitles": nothing loads.

## How to get to it (user POV)

- Open a video on a supported site with the extension installed. Nothing else: the behavior is automatic while the streaming auto-sync setting is on (the default for new profiles; a profile that saved it off keeps it off).
- In the picker, tick `Remember these track choices` and confirm a track; open the next video.

## Driving it with Playwright (`scripts/`)

Preconditions:

- Baseline preconditions from the README.
- Network access to the site. YouTube works without login; Netflix and NPO Start need an account and are reported unverified without one.
- A public YouTube video with a Dutch caption track (pick one and record its URL in the transcript).

- **First video.** Launch with `launchWithExtension`, `page.goto` the YouTube URL, reject cookie consent if shown (`button` with text `Reject all` or `Alles weigeren`). Wait up to 20 s for `extFrame(page, 'video-data-sync')`. Expect the frame to appear and `.asbplayer-subtitles` to stay empty.
- **Remember and confirm.** In the picker frame, pick the `nl` track, tick `Remember these track choices`, confirm. Expect Dutch cue text in `.asbplayer-subtitles` after seeking into speech.
- **Next video.** In the same context, open a second Dutch-captioned video. Expect no picker frame within 20 s and Dutch cue text on the overlay.
- Not yet a journey. `auto-first` was driven live 2026-12-03 on `https://www.youtube.com/watch?v=jNQXAC9IVRw` (any captioned video works for it): the picker ("Select Subtitles") opened on its own in a fresh profile. The remember and next-video steps have not been driven; unit tests cover them in `binding.test.ts` and `video-data-sync-controller.auto-sync.test.ts`.

## Gotchas

- The local fixture page is not in `pages.json`, so auto-load never runs there. Use a real site. (`pages.json` also matches any host on port `8096` (Jellyfin) or `32400` (Plex), so a local fake of that site's page API could drive it; untried.)
- The remembered choice is per site host and per profile. A fresh profile always starts at `auto-first`.
- YouTube's consent page and ads delay the `<video>`; allow 20 s before judging that no picker appeared.
