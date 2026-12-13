# TTB?

A minimal static site for streaming and downloading the TTB EPs at **www.timetobrown.men**. It has no
framework, build step, backend or login.

## Layout

```
site/                  everything that gets deployed (web root)
  index.html           page shell (also served at /full)
  library.json         central config: song registry + visibility
  assets/              app.js, style.css, favicon.svg
  media/<id>/          <id>.mp3, cover.jpg, thumb.jpg, lyrics.md, lyrics.sync.json
scripts/
  add_song.py          interactive "add a song" tool
  serve.py             local preview server (/full, Range requests, counter API)
  ttb_counts.py        folds the play/download events log into counts; `report` prints them
deploy/
  README.md            pointer only: slopfactory owns the deploy config
docs/
  HOSTING.md           hosting, DNS and Cloudflare record for this site
  LYRICS.md            lyrics Markdown + sync JSON format, and how to record sync timings
songs/                 (git-ignored) a drop folder for raw files before importing
```

## Adding a song

```bash
scripts/add_song.py
```

The script prompts for:

- the MP3 path (required)
- the title (required; pre-filled from the MP3's ID3 tags)
- artist, subtitle, EP/release and visibility
- optional cover art, lyrics `.md` and lyrics sync `.json`

Paths can be dragged into the terminal. The script then:

- copies everything into `site/media/<id>/`
- resizes the cover to `cover.jpg` (1200px) and `thumb.jpg` (320px)
- shrinks oversized artwork embedded in the MP3, so streaming starts fast while downloads still
  carry a cover
- measures the duration
- appends the song to `site/library.json`

Every prompt also has a flag, e.g. `--title`, `--mp3` or `--visibility private`. Add `--yes` to run
with no prompts. Run `scripts/add_song.py --help` for the full list. Pillow (`python3-pil`) is optional
and only used for resizing images.

## `site/library.json`

The central config file:

```json
{
  "site": { "intro": "TTB?", "introDuration": 1800 },
  "collections": [
    {
      "id": "news",
      "title": "Slop News",
      "description": "The news of the last day or two, as songs. Newest first.",
      "order": "newest",
      "songs": ["model-drop"]
    }
  ],
  "songs": [
    {
      "id": "dn",
      "title": "dn",
      "artist": "the ttb lads",
      "subtitle": "",
      "release": "",
      "visibility": "public",
      "added": "2026-11-23T12:52:11Z",
      "duration": 169.63,
      "audio": "media/dn/dn.mp3",
      "cover": "media/dn/cover.jpg",
      "thumb": "media/dn/thumb.jpg",
      "lyrics": "media/dn/lyrics.md",
      "sync": null
    }
  ]
}
```

- **Order:** on the main page, songs appear in array order, grouped by release. On `/full`, private
  songs come last, under a "Bonus" heading. Reorder the entries to reorder the list.
- **`id`:** the play and download counts are keyed by it, so don't rename it once a song is live.
- **`visibility`** decides where a song is listed:

  | Value | `/` | `/full` | its collections |
  | --- | --- | --- | --- |
  | `public` | listed | listed | listed |
  | `private` | not listed | listed, under "Bonus" | listed |
  | `unlisted` | not listed | not listed | listed |
  | `hidden` | not listed | not listed | not listed (stays registered) |

  `/full` is a bonus link, not access control. Every file is still publicly fetchable.
  To move a song so it appears *only* in its collections, e.g. only on `/news`, set it to `unlisted`.
- **`added`:** when the song was added (UTC). `add_song.py` sets it, and newest-first collections
  sort by it.
- **`release`:** set this to group the list under EP headings. Songs without one go under "Singles".
  While no song has a release, the list is flat.
- **`introDuration`:** the minimum time, in milliseconds, the "TTB?" intro stays up before it fades.

### Collections

A collection is a list of songs with its own URL: `/<id>`, e.g. `/news`. It suits playlists,
albums and the daily news feed. Songs can belong to several collections and to the main page at
the same time.

- **`id`** is the URL path: lowercase letters, digits and `-`. `full`, `assets`, `media` and `api`
  are reserved.
- **`title`** and **`description`** (optional) form the page heading.
- **`songs`** lists song ids. `add_song.py` asks which collections to add a new song to, or takes
  `--collection news`.
- **`order`**:
  - `"newest"` sorts by `added`, newest first, under day headings ("Today", "Yesterday", …).
  - `"oldest"` is the reverse.
  - Anything else, or no `order`, uses the order of `songs`. That suits playlists and albums.
- The player's next, previous, shuffle and loop-all only move within the collection that's open.
  Play counts are shared across every page.
- A new collection needs only a `library.json` edit; no server change is needed. Unknown paths show
  "Nothing here".

## Stats page

`/stats` is a page of graphs built from the play log: plays per day, listeners per day, songs ranked
by an estimated full-listen rate (plays divided by announced listens; skips lower it, replays cannot
count twice, and plays from before starts were recorded count on both sides), a weekday-by-hour
heatmap, how long visits are, first songs and song-to-song moves, how new songs pick up plays, and a
semi-live log of the last 50 plays with a clock that counts up in the browser.

Every date and time on the page is Melbourne time (AEDT/AEST), whatever the viewer's clock says. Days are Melbourne calendar days; `ttb_counts.py` buckets listeners by them, so the first run after this change recounts the log once.

It reads `/api/stats.json` and `/api/recent.json`, which `ttb_counts.py aggregate` writes next to
`plays.json`: the figures are rebuilt at most every five minutes, the live log every minute, and nginx
serves both as plain files with a short cache — no request recalculates anything. Plays only;
downloads are never published. A Stats button in the main page header links to it; the server routes `/stats`
and both APIs (slopfactory nginx, see `docs/HOSTING.md` §7).

## Preview locally

```bash
scripts/serve.py          # http://localhost:8000/  and  /full
```

The preview server also runs the counter API. Events go to `.dev-data/`, which is git-ignored.
To see local counts, including downloads:

```bash
scripts/ttb_counts.py report --state .dev-data/state.json --library site/library.json
```

## Player

- Click a track to open the full-screen player: cover art on the left, lyrics on the right.
  On phones the art is above the lyrics.
- The progress bar runs across the full width. Below it are:
  - shuffle
  - previous, −10s, play/pause, +10s, next
  - loop, which cycles through three modes:
    - **all** (the default): after the last song, the playlist starts again from the top.
    - **one**: repeats the current song.
    - **off**: stops after the last song.
  - volume
- **Order:** the queue is the page itself — Singles, then each release, then Bonus on `/full` — so
  the next track is always the one below the current one, never the order songs were added in.
- **Shuffle** picks one random order when it's switched on, and loop-all replays that same order
  every round. Every song is played once per round, so none is favoured.
- **Easter egg:** toggling shuffle 10 times during one song switches to `/full` in place, without
  reloading the page or stopping the music. The bonus tracks appear in the list and a
  "bonus tracks unlocked" notice shows briefly. Once unlocked, `/full` stays on for that visit.
- **Favourites:** tap the star on a song row or in the player. The **Favourites** button at the top
  shows only starred songs, and next, shuffle and loop-all stay within them. Stars are kept in the
  visitor's browser, so they don't follow them to another device.
- **New songs:** a song added in the last 72 hours sits in a "New" group at the top, newest first, and
  still appears in its normal release group below (and on `/full` with the bonus tracks). The window
  runs from `added` in `library.json`; nothing about it is per browser.
- Keyboard: **Space** plays/pauses, **←/→** skip 10s, **Esc** closes the player.
- **Lyrics:** a sync file may bracket the song with an intro entry (`line: -1`, nothing lit) and an
  outro entry (`line: N`, clears the last line). Without a sync file, the lyrics stay at the top for the first 5% of the song,
  scroll evenly through the middle 90%, and reach the end with 5% to go, to allow for an intro
  and outro. With a sync file, the current line is highlighted and centred, and clicking a line
  jumps to it. If you scroll the lyrics yourself,
  auto-scroll pauses for 4 seconds. See [docs/LYRICS.md](docs/LYRICS.md), including the `?sync`
  mode for recording timings in the browser.
- **Play counts** show under each track's duration and next to the loop button.
  - A play is counted after 30 s of actual listening, or half the track if it's shorter.
  - Each loop counts again; seeking around doesn't.
  - Pressing −10s so that it lands at the very start of a song also counts as a loop on the
    server. The visitor's own displayed count only goes up once that song really finishes or
    loops.
  - A visitor's own plays show up immediately, and other people's appear within about a minute.
  - Download clicks are recorded too but never shown on the site.
  - The server side and how counts survive deploys are covered in
    [docs/HOSTING.md §7](docs/HOSTING.md). Until that's live, no counts are shown.
- The player state is in the URL (`/#dn`), so links to a song work. Shuffle, loop and volume are
  remembered per browser.

## Deploy

The site runs on the owner's existing Linode behind its Traefik edge. `slopfactory` owns the
deployment; this repo ships content only. See [docs/HOSTING.md](docs/HOSTING.md) for the host,
DNS and Cloudflare record, and `deploy/README.md` for why there is nothing executable here.

**It deploys itself.** The host runs a two-minute timer that pulls `main` from this public
repo, validates `library.json`, and rsyncs the site into `/opt/ttb/site`. GitHub holds no
deployment key. Pull requests are classified but not auto-merged; a reviewer approves and
merges (the owner has a ruleset bypass). Details: `docs/HOSTING.md` §3.

For a manual deploy, or to publish something without a commit, from the slopfactory checkout:

```bash
./deploy/scripts/deploy-timetobrown.sh --apply
```
