# Lyrics and lyric sync

## Lyrics (Markdown)

Lyrics are a plain `.md` file:

- `# Title`: a leading H1 is ignored, because the title is shown already. Other headings show as
  small headers.
- `[Chorus]` or `[Verse 1, solo, claps]`: lines wrapped in square brackets show as small dim
  section labels.
- A blank line becomes a stanza gap.
- Every other line is one lyric line. `**bold**` and `*italic*` work.

Without a sync file, the lyrics pane holds at the top for the first 15% of the song, scrolls evenly
through the middle 70%, and reaches the bottom with 15% remaining, allowing for an intro and outro.

## Sync file (JSON)

A sync file gives a start time for each lyric line. The app then highlights the current line and
keeps it centred, and clicking a line seeks to it.

```json
{
  "version": 1,
  "lines": [
    { "time": 12.4, "text": "Heave, lads, heave! (Heave, lads, heave!)" },
    { "time": "0:15.2", "text": "Haul away, haul away! (Haul away!)" },
    { "time": 18.0, "line": 2 }
  ]
}
```

- `time` is either seconds (a number) or a `"m:ss.xx"` / `"h:mm:ss.xx"` string.
- Each entry is matched to a lyric line in one of three ways, checked in this order:
  1. `line`: the 0-based index among lyric lines. Section labels, headings and blank lines don't count.
  2. `text`: matched against the lyric lines, ignoring case and punctuation. The search runs forward
     from the previous match, so repeated choruses map correctly.
  3. Neither: the entry maps to the line after the previous one.
- A bare array (`[ {...}, {...} ]`) is also accepted.
- Lines that never get a time are dimmed in synced mode, but still shown.
- Two special entries bracket the song and are written by the recorder:
  - `{ "time": 0, "line": -1 }` — the intro. Nothing is highlighted from here until the first lyric
    line, so a song never opens with a line already lit.
  - `{ "time": <seconds>, "line": <number of lyric lines> }` — the outro. The last line stops being
    highlighted here, which matters when the music keeps going after the singing stops. Optional.

## Making a sync file in the browser

1. Open any song with `?sync` added to the URL, e.g. `http://localhost:8000/?sync#dn` or
   `/full?sync#a-hundred-little-fuckers`.
2. Press play. Nothing is highlighted yet — that is the intro slot. Each time a lyric line starts,
   press **Enter** or click **Mark**: the line you just marked becomes the highlighted one, exactly
   as it will look in playback. **Backspace** undoes the last mark, and the ±10s buttons help with
   retakes. After the last lyric line, one more press marks the musical outro (the counter shows
   `+outro`) and clears the highlight; skip it if the singing runs to the end.
3. Click **Download JSON**. You get `<song-id>.sync.json`.
4. Attach it to the song in either of two ways:
   - Copy it to `site/media/<song-id>/lyrics.sync.json` and set
     `"sync": "media/<song-id>/lyrics.sync.json"` on the song in `site/library.json`.
   - Give it as the sync file when adding a new song with `scripts/add_song.py`.
