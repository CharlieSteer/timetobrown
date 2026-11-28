#!/usr/bin/env python3
"""Add a song to the TTB? library.

Interactive by default: prompts for the song details and file paths, copies the
files into site/media/<id>/ and registers the song in site/library.json.

Every prompt can also be given as a flag for non-interactive use, e.g.

    scripts/add_song.py --title "dn" --artist "the ttb lads" \
        --mp3 ~/dn.mp3 --cover ~/dn.jpg --lyrics ~/dn.md --yes

Only the title and the MP3 are required. Pillow (python3-pil) is optional: when
it is installed, cover art is resized to web-friendly sizes; otherwise the
original image is copied as-is.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
MEDIA = SITE / "media"
LIBRARY = SITE / "library.json"

VISIBILITIES = ("public", "private", "unlisted", "hidden")
COVER_SIZE = 1200
THUMB_SIZE = 320


# --------------------------------------------------------------------------- #
# MP3 inspection (no third-party dependencies)
# --------------------------------------------------------------------------- #

def _synchsafe(b: bytes) -> int:
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def id3_size(data: bytes) -> int:
    """Total size of a leading ID3v2 tag (0 if none)."""
    if len(data) >= 10 and data[:3] == b"ID3":
        size = 10 + _synchsafe(data[6:10])
        if data[5] & 0x10:  # footer present
            size += 10
        return size
    return 0


def read_id3_text(path: Path) -> dict[str, str]:
    """Read the basic text frames (TIT2, TPE1, TALB, ...) of an ID3v2 tag."""
    with open(path, "rb") as fh:
        head = fh.read(10)
        if len(head) < 10 or head[:3] != b"ID3":
            return {}
        major = head[3]
        body = fh.read(_synchsafe(head[6:10]))
    out: dict[str, str] = {}
    pos = 0
    while pos + 10 <= len(body):
        fid = body[pos:pos + 4]
        if not re.fullmatch(rb"[A-Z0-9]{4}", fid):
            break
        raw = body[pos + 4:pos + 8]
        size = _synchsafe(raw) if major == 4 else int.from_bytes(raw, "big")
        frame = body[pos + 10:pos + 10 + size]
        pos += 10 + size
        if fid.startswith(b"T") and fid != b"TXXX" and frame:
            enc = {0: "latin-1", 1: "utf-16", 2: "utf-16-be", 3: "utf-8"}.get(frame[0], "latin-1")
            try:
                out[fid.decode()] = frame[1:].decode(enc).strip("\x00").strip()
            except UnicodeDecodeError:
                pass
    return out


_BITRATES = {
    # (mpeg1?, layer) -> kbps table
    (True, 1): [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    (True, 2): [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    (True, 3): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    (False, 1): [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    (False, 2): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    (False, 3): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
_RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def _frame_header(data: bytes, i: int):
    """Parse an MPEG audio frame header at i; return (length, samples, rate, mpeg1, mono) or None."""
    if i + 4 > len(data) or data[i] != 0xFF or (data[i + 1] & 0xE0) != 0xE0:
        return None
    version = (data[i + 1] >> 3) & 3          # 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    layer = 4 - ((data[i + 1] >> 1) & 3)      # 1, 2, 3
    br_idx = (data[i + 2] >> 4) & 0xF
    sr_idx = (data[i + 2] >> 2) & 3
    if version == 1 or layer == 4 or br_idx in (0, 15) or sr_idx == 3:
        return None
    mpeg1 = version == 3
    bitrate = _BITRATES[(mpeg1, layer)][br_idx] * 1000
    rate = _RATES[version][sr_idx]
    padding = (data[i + 2] >> 1) & 1
    mono = ((data[i + 3] >> 6) & 3) == 3
    if layer == 1:
        samples = 384
        length = (12 * bitrate // rate + padding) * 4
    else:
        samples = 1152 if (layer == 2 or mpeg1) else 576
        length = samples // 8 * bitrate // rate + padding
    return length, samples, rate, mpeg1, mono


def mp3_duration(path: Path) -> float | None:
    """Duration in seconds, from a Xing/Info/VBRI header or by counting frames."""
    data = path.read_bytes()
    i = id3_size(data)
    # Find the first valid frame (two consecutive headers to avoid false syncs).
    while i < len(data) - 4:
        h = _frame_header(data, i)
        if h and _frame_header(data, i + h[0]):
            break
        i += 1
    else:
        return None
    length, samples, rate, mpeg1, mono = h
    # Xing / Info header
    side = (17 if mono else 32) if mpeg1 else (9 if mono else 17)
    x = i + 4 + side
    if data[x:x + 4] in (b"Xing", b"Info") and data[x + 7] & 1:
        frames = int.from_bytes(data[x + 8:x + 12], "big")
        if frames:
            return frames * samples / rate
    # VBRI header (Fraunhofer)
    v = i + 36
    if data[v:v + 4] == b"VBRI":
        frames = int.from_bytes(data[v + 14:v + 18], "big")
        if frames:
            return frames * samples / rate
    # Count frames.
    total = 0
    while True:
        h = _frame_header(data, i)
        if not h:
            break
        total += h[1] / h[2]
        i += h[0]
    return total or None


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #

def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text or "song"


def clean_path(raw: str) -> str:
    """Accept paths pasted/dragged into a terminal (quotes, escaped spaces, ~)."""
    raw = raw.strip()
    if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "'\"":
        raw = raw[1:-1]
    else:
        raw = raw.replace("\\ ", " ")
    return os.path.expanduser(raw)


def load_library() -> dict:
    if LIBRARY.exists():
        return json.loads(LIBRARY.read_text(encoding="utf-8"))
    return {"site": {"intro": "TTB?", "introDuration": 1800}, "songs": []}


def save_library(lib: dict) -> None:
    tmp = LIBRARY.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(lib, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(LIBRARY)


def ask(label: str, default: str = "", required: bool = False) -> str:
    hint = f" [{default}]" if default else ""
    hint += "" if required else (" (optional)" if not default else "")
    while True:
        try:
            value = input(f"  {label}{hint}: ").strip()
        except EOFError:
            print()
            sys.exit(1)
        value = value or default
        if value or not required:
            return value
        print("    ! required")


def ask_path(label: str, required: bool, exts: tuple[str, ...]) -> Path | None:
    while True:
        raw = ask(label, required=required)
        if not raw:
            return None
        p = Path(clean_path(raw))
        err = check_file(p, exts)
        if not err:
            return p
        print(f"    ! {err}")


def check_file(p: Path, exts: tuple[str, ...]) -> str | None:
    if not p.is_file():
        return f"not a file: {p}"
    if p.suffix.lower() not in exts:
        return f"expected one of {', '.join(exts)}: {p.name}"
    return None


def validate_sync(p: Path) -> str | None:
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return f"invalid JSON: {exc}"
    lines = data.get("lines") if isinstance(data, dict) else data
    if not isinstance(lines, list) or not lines:
        return 'sync file needs a non-empty "lines" array'
    for n, entry in enumerate(lines):
        if not isinstance(entry, dict) or "time" not in entry:
            return f'lines[{n}] needs a "time"'
    return None


def write_cover(src: Path, dest_dir: Path) -> tuple[str, str]:
    """Write cover.jpg and thumb.jpg; returns their filenames."""
    try:
        from PIL import Image, ImageOps  # type: ignore
    except ImportError:
        name = "cover" + src.suffix.lower()
        shutil.copyfile(src, dest_dir / name)
        print("    (Pillow not installed - cover copied without resizing)")
        return name, name
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        for name, size, quality in (("cover.jpg", COVER_SIZE, 85), ("thumb.jpg", THUMB_SIZE, 80)):
            out = im.copy()
            out.thumbnail((size, size), Image.LANCZOS)
            out.save(dest_dir / name, "JPEG", quality=quality, optimize=True, progressive=True)
    return "cover.jpg", "thumb.jpg"


def _split_desc(body: bytes, enc: int) -> int:
    """Index just past a null-terminated string in the given ID3 text encoding."""
    if enc in (1, 2):
        i = 0
        while i + 1 < len(body):
            if body[i] == 0 and body[i + 1] == 0:
                return i + 2
            i += 2
        return -1
    i = body.find(b"\x00")
    return -1 if i < 0 else i + 1


def write_audio(src: Path, dest: Path, max_art: int = 400_000) -> None:
    """Copy the MP3, shrinking any large embedded cover art.

    Browsers must download the whole ID3 tag before playback starts, so a 4 MB
    embedded image means a 4 MB wait. The art is re-encoded at 800px so that
    downloaded files still carry a cover. Falls back to a plain copy whenever
    the tag isn't something we can safely rewrite.
    """
    data = src.read_bytes()
    try:
        from PIL import Image  # type: ignore
        import io
    except ImportError:
        dest.write_bytes(data)
        return
    if data[:3] != b"ID3" or data[3] not in (3, 4) or data[5] & 0xC0:  # unsync / ext header
        dest.write_bytes(data)
        return
    major = data[3]
    tag_end = id3_size(data)
    body = data[10:10 + _synchsafe(data[6:10])]
    enc_size = (lambda n: bytes([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127])) \
        if major == 4 else (lambda n: n.to_bytes(4, "big"))
    frames, pos, changed = [], 0, False
    while pos + 10 <= len(body):
        fid = body[pos:pos + 4]
        if not re.fullmatch(rb"[A-Z0-9]{4}", fid):
            break
        raw = body[pos + 4:pos + 8]
        size = _synchsafe(raw) if major == 4 else int.from_bytes(raw, "big")
        flags = body[pos + 8:pos + 10]
        frame = body[pos + 10:pos + 10 + size]
        pos += 10 + size
        if fid == b"APIC" and size > max_art and flags == b"\x00\x00":
            enc = frame[0]
            mime_end = frame.find(b"\x00", 1)
            desc_end = _split_desc(frame[mime_end + 2:], enc) if mime_end > 0 else -1
            if desc_end >= 0:
                img_start = mime_end + 2 + desc_end
                try:
                    with Image.open(io.BytesIO(frame[img_start:])) as im:
                        im = im.convert("RGB")
                        im.thumbnail((800, 800), Image.LANCZOS)
                        buf = io.BytesIO()
                        im.save(buf, "JPEG", quality=82, optimize=True)
                    frame = (bytes([enc]) + b"image/jpeg\x00" + frame[mime_end + 1:img_start]
                             + buf.getvalue())
                    changed = True
                except Exception:
                    pass
        frames.append(fid + enc_size(len(frame)) + flags + frame)
    if not changed:
        dest.write_bytes(data)
        return
    new_body = b"".join(frames) + b"\x00" * 1024  # a little padding
    n = len(new_body)
    header = b"ID3" + bytes([major, 0, data[5] & ~0x10 & 0xFF]) + \
        bytes([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127])
    dest.write_bytes(header + new_body + data[tag_end:])


def fmt_time(sec: float | None) -> str:
    if not sec:
        return "?"
    return f"{int(sec // 60)}:{int(sec % 60):02d}"


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

def main() -> int:
    ap = argparse.ArgumentParser(description="Add a song to the TTB? library.")
    ap.add_argument("--mp3")
    ap.add_argument("--title")
    ap.add_argument("--artist")
    ap.add_argument("--subtitle")
    ap.add_argument("--release", help="EP / release name the song belongs to")
    ap.add_argument("--visibility", choices=VISIBILITIES,
                    help="public: main page; private: also /full; unlisted: only its "
                         "collections; hidden: nowhere")
    ap.add_argument("--collection", action="append", default=None, metavar="ID",
                    help="add to a collection from library.json, e.g. news (repeatable)")
    ap.add_argument("--cover")
    ap.add_argument("--lyrics", help="lyrics in Markdown")
    ap.add_argument("--sync", help="lyrics timing JSON (see docs/LYRICS.md)")
    ap.add_argument("--id", help="URL id / folder name (default: from title)")
    ap.add_argument("-y", "--yes", action="store_true",
                    help="don't prompt; use flags and defaults only")
    args = ap.parse_args()
    interactive = not args.yes

    lib = load_library()
    songs = lib.setdefault("songs", [])

    print("\nTTB? - add a song\n")

    # MP3 first so its ID3 tags can pre-fill the other prompts.
    mp3_exts = (".mp3",)
    if args.mp3:
        mp3 = Path(clean_path(args.mp3))
        if err := check_file(mp3, mp3_exts):
            sys.exit(f"error: {err}")
    elif interactive:
        mp3 = ask_path("MP3 path", True, mp3_exts)
    else:
        sys.exit("error: --mp3 is required with --yes")
    tags = read_id3_text(mp3)

    def field(name: str, label: str, default: str = "", required: bool = False) -> str:
        given = getattr(args, name)
        if given is not None:
            return given.strip()
        if interactive:
            return ask(label, default, required)
        return default

    title = field("title", "Title", tags.get("TIT2", ""), required=True)
    if not title:
        sys.exit("error: a title is required")
    artist = field("artist", "Artist", tags.get("TPE1", ""))
    subtitle = field("subtitle", "Subtitle / featuring")
    release = field("release", "EP / release")
    while True:
        visibility = field("visibility", "Visibility (public/private/unlisted/hidden)", "public").lower()
        if visibility in VISIBILITIES:
            break
        print(f"    ! choose one of {', '.join(VISIBILITIES)}")
        if not interactive:
            sys.exit(1)

    known = [c["id"] for c in lib.get("collections", [])]
    if args.collection is not None:
        chosen = [c.strip() for c in args.collection if c.strip()]
    elif interactive and known:
        while True:
            raw = ask(f"Collections ({', '.join(known)}; comma-separated)")
            chosen = [c.strip() for c in raw.split(",") if c.strip()]
            bad = [c for c in chosen if c not in known]
            if not bad:
                break
            print(f"    ! unknown collection: {', '.join(bad)}")
    else:
        chosen = []
    if unknown := [c for c in chosen if c not in known]:
        sys.exit(f"error: unknown collection: {', '.join(unknown)} "
                 f"(known: {', '.join(known) or 'none'})")

    def path_field(name: str, label: str, exts: tuple[str, ...]) -> Path | None:
        given = getattr(args, name)
        if given:
            p = Path(clean_path(given))
            if err := check_file(p, exts):
                sys.exit(f"error: {err}")
            return p
        return ask_path(label, False, exts) if interactive else None

    cover = path_field("cover", "Cover art path", (".jpg", ".jpeg", ".png", ".webp"))
    lyrics = path_field("lyrics", "Lyrics (.md) path", (".md", ".markdown", ".txt"))
    sync = None
    if lyrics:
        while True:
            sync = path_field("sync", "Lyrics sync (.json) path", (".json",))
            err = sync and validate_sync(sync)
            if not err:
                break
            print(f"    ! {err}")
            if not interactive or args.sync:
                sys.exit(1)

    existing = {s["id"] for s in songs}
    song_id = slugify(args.id or title)
    base, n = song_id, 2
    while song_id in existing:
        song_id, n = f"{base}-{n}", n + 1

    duration = mp3_duration(mp3)

    print("\n  ---")
    print(f"  id          {song_id}")
    print(f"  title       {title}")
    for label, value in (("artist", artist), ("subtitle", subtitle), ("release", release)):
        if value:
            print(f"  {label:<11} {value}")
    print(f"  visibility  {visibility}")
    if chosen:
        print(f"  collections {', '.join(chosen)}")
    print(f"  duration    {fmt_time(duration)}")
    print(f"  cover       {cover or '-'}")
    print(f"  lyrics      {lyrics or '-'}{'  (+ sync)' if sync else ''}")
    if interactive and ask("Add this song? (y/n)", "y").lower() not in ("y", "yes"):
        print("  cancelled")
        return 1

    dest = MEDIA / song_id
    dest.mkdir(parents=True, exist_ok=False)
    rel = f"media/{song_id}"
    try:
        audio_name = f"{song_id}.mp3"
        write_audio(mp3, dest / audio_name)
        entry: dict = {
            "id": song_id,
            "title": title,
            "artist": artist,
            "subtitle": subtitle,
            "release": release,
            "visibility": visibility,
            "added": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "duration": round(duration, 2) if duration else None,
            "audio": f"{rel}/{audio_name}",
            "cover": None,
            "thumb": None,
            "lyrics": None,
            "sync": None,
        }
        if cover:
            c, t = write_cover(cover, dest)
            entry["cover"], entry["thumb"] = f"{rel}/{c}", f"{rel}/{t}"
        if lyrics:
            shutil.copyfile(lyrics, dest / "lyrics.md")
            entry["lyrics"] = f"{rel}/lyrics.md"
        if sync:
            shutil.copyfile(sync, dest / "lyrics.sync.json")
            entry["sync"] = f"{rel}/lyrics.sync.json"
    except Exception:
        shutil.rmtree(dest, ignore_errors=True)
        raise

    songs.append(entry)
    for coll in lib.get("collections", []):
        if coll["id"] in chosen and song_id not in coll.setdefault("songs", []):
            coll["songs"].append(song_id)
    save_library(lib)
    print(f"\n  added '{title}' -> site/media/{song_id}/  (registered in site/library.json)\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
