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
  serve.py             local preview server (supports /full and Range requests)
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
  "songs": [
    {
      "id": "dn",
      "title": "dn",
      "artist": "the ttb lads",
      "subtitle": "",
      "release": "",
      "visibility": "public",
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

- **Order:** songs appear in array order. Reorder the entries to reorder the list.
- **`visibility`** decides where a song is listed:

  | Value | `/` | `/full` |
  | --- | --- | --- |
  | `public` | listed | listed |
  | `private` | not listed | listed, with a "bonus" tag |
  | `hidden` | not listed | not listed (stays registered) |

  `/full` is a bonus link, not access control. Every file is still publicly fetchable.
- **`release`:** set this to group the list under EP headings. Songs without one go under "Singles".
  While no song has a release, the list is flat.
- **`introDuration`:** the minimum time, in milliseconds, the "TTB?" intro stays up before it fades.

## Preview locally

```bash
scripts/serve.py          # http://localhost:8000/  and  /full
```

## Player

- Click a track to open the full-screen player: cover art on the left, lyrics on the right.
  On phones the art is above the lyrics.
- The progress bar runs across the full width. Below it are:
  - shuffle
  - previous, −10s, play/pause, +10s, next
  - loop (repeats the current track)
  - volume
- Keyboard: **Space** plays/pauses, **←/→** skip 10s, **Esc** closes the player.
- **Lyrics:** without a sync file, the lyrics scroll with the song's progress. With one, the current
  line is highlighted and centred, and clicking a line jumps to it. If you scroll the lyrics yourself,
  auto-scroll pauses for 4 seconds. See [docs/LYRICS.md](docs/LYRICS.md), including the `?sync`
  mode for recording timings in the browser.
- The player state is in the URL (`/#dn`), so links to a song work. Shuffle, loop and volume are
  remembered per browser.

## Deploy

The site runs on the owner's existing Linode behind its Traefik edge. `slopfactory` owns the
deployment; this repo ships content only. See [docs/HOSTING.md](docs/HOSTING.md) for the host,
DNS and Cloudflare record, and `deploy/README.md` for why there is nothing executable here.

Each content deploy, from the slopfactory checkout:

```bash
./deploy/scripts/deploy-timetobrown.sh --apply
```
