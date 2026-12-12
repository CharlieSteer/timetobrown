#!/usr/bin/env python3
"""Decide whether a pull request only adds or updates songs.

A "song-only" PR may change exactly:
  * site/library.json, and only in song-shaped ways (no site settings, no removals,
    no id renames, no duplicate ids, valid media paths)
  * site/media/<id>/<file> for an <id> that exists in the library, with an allowed
    extension and under the size cap

Anything else — app code, styles, the shell page, scripts, workflows, docs — is not
song-only and must be reviewed by a human.

Two modes:

  # against the GitHub API (used by .github/workflows/pr-song-review.yml)
  song-only-pr.py --repo OWNER/REPO --pr 12 --base BASE_SHA --head HEAD_SHA

  # offline, no network; exercises the classifier against built-in fixtures
  song-only-pr.py --self-test

Exit status: 0 allowed, 1 refused, 2 usage/API error.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request

LIBRARY = "site/library.json"
VISIBILITIES = {"public", "private", "hidden"}
REQUIRED = ("id", "title", "artist", "visibility", "audio", "duration")

MEDIA_RE = re.compile(r"^site/media/([a-z0-9-]+)/([A-Za-z0-9._-]+\.(?:mp3|jpg|jpeg|png|webp|md|json))$")

# Generous ceilings: an mp3 single is ~10 MB, artwork a few MB.
SIZE_CAP = {
    ".mp3": 30 * 1024 * 1024,
    ".jpg": 10 * 1024 * 1024,
    ".jpeg": 10 * 1024 * 1024,
    ".png": 10 * 1024 * 1024,
    ".webp": 10 * 1024 * 1024,
    ".md": 2 * 1024 * 1024,
    ".json": 2 * 1024 * 1024,
}


# ── the classifier (pure: no network, no filesystem) ─────────────────────────
def classify(files, base_lib, head_lib, sizes=None):
    """files: [{filename, status}]; libs: parsed dicts or None; sizes: {path: bytes}.

    Returns (allowed: bool, reasons: [str], summary: dict).
    """
    sizes = sizes or {}
    reasons = []
    summary = {"songs_added": [], "songs_updated": [], "media": 0, "library_changed": False}

    # 1. paths
    media_paths = []
    for f in files:
        path, status = f["filename"], f.get("status", "modified")
        if path == LIBRARY:
            summary["library_changed"] = True
            if status == "removed":
                reasons.append(f"{LIBRARY} was deleted")
            continue
        m = MEDIA_RE.match(path)
        if not m:
            reasons.append(f"not a song path: {path}")
            continue
        if status == "removed":
            reasons.append(f"media removed (deleting a song is not a song update): {path}")
            continue
        media_paths.append((path, m.group(1)))

    # 2. library shape
    if head_lib is None:
        reasons.append(f"{LIBRARY} is missing or not valid JSON in the pull request")
    elif base_lib is None:
        reasons.append(f"{LIBRARY} is missing or not valid JSON on the base branch")
    else:
        reasons.extend(_library_problems(base_lib, head_lib, summary))

    # 3. media must belong to a song that exists
    known = set()
    if head_lib:
        known |= {s.get("id") for s in head_lib.get("songs", []) if isinstance(s, dict)}
    if base_lib:
        known |= {s.get("id") for s in base_lib.get("songs", []) if isinstance(s, dict)}
    for path, song_id in media_paths:
        summary["media"] += 1
        if song_id not in known:
            reasons.append(f"media for unknown song id '{song_id}': {path}")
        ext = os.path.splitext(path)[1].lower()
        cap = SIZE_CAP.get(ext)
        size = sizes.get(path)
        if cap is None:
            reasons.append(f"media type not allowed: {path}")
        elif size is not None and size > cap:
            reasons.append(f"{path} is {size // (1024 * 1024)} MB, over the {cap // (1024 * 1024)} MB cap")

    return (not reasons, reasons, summary)


def _library_problems(base_lib, head_lib, summary):
    problems = []

    # site settings are structural: intro text and timing are app behaviour.
    if base_lib.get("site") != head_lib.get("site"):
        problems.append("site settings changed (site.intro / site.introDuration are app behaviour)")

    base_songs = [s for s in base_lib.get("songs", []) if isinstance(s, dict)]
    head_songs = [s for s in head_lib.get("songs", []) if isinstance(s, dict)]

    base_ids = [s.get("id") for s in base_songs]
    head_ids = [s.get("id") for s in head_songs]

    if len(head_songs) < len(base_songs):
        problems.append("songs were removed from the library")
    missing = [i for i in base_ids if i not in head_ids]
    if missing:
        problems.append("song ids disappeared (removal or rename): " + ", ".join(map(str, missing)))

    dupes = sorted({i for i in head_ids if head_ids.count(i) > 1})
    if dupes:
        problems.append("duplicate song ids: " + ", ".join(map(str, dupes)))

    base_by_id = {s.get("id"): s for s in base_songs}
    for song in head_songs:
        sid = song.get("id")
        if not isinstance(sid, str) or not re.fullmatch(r"[a-z0-9-]{1,80}", sid):
            problems.append(f"song id not URL-safe: {sid!r}")
            continue
        absent = [k for k in REQUIRED if k not in song]
        if absent:
            problems.append(f"song '{sid}' is missing {', '.join(absent)}")
        if song.get("visibility") not in VISIBILITIES:
            problems.append(f"song '{sid}' has visibility {song.get('visibility')!r}")
        if not isinstance(song.get("duration"), (int, float)):
            problems.append(f"song '{sid}' duration is not a number")
        for key in ("audio", "cover", "thumb", "lyrics", "sync"):
            value = song.get(key)
            if value in (None, ""):
                continue
            if not isinstance(value, str) or not value.startswith(f"media/{sid}/"):
                problems.append(f"song '{sid}' field {key} points outside media/{sid}/: {value!r}")
        if sid in base_by_id:
            if base_by_id[sid] != song:
                summary["songs_updated"].append(sid)
        else:
            summary["songs_added"].append(sid)

    return problems


# ── GitHub API (thin) ────────────────────────────────────────────────────────
def api(path, token, method="GET", body=None):
    url = "https://api.github.com" + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "slop-song-only-pr",
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"API {method} {path} failed: {e.code} {e.read()[:300]!r}")


def pr_files(repo, pr, token):
    out, page = [], 1
    while True:
        batch = api(f"/repos/{repo}/pulls/{pr}/files?per_page=100&page={page}", token)
        out.extend(batch)
        if len(batch) < 100:
            break
        page += 1
        if page > 30:
            raise SystemExit("too many changed files for a song-only PR")
    return out


def library_at(repo, ref, token):
    try:
        blob = api(f"/repos/{repo}/contents/{LIBRARY}?ref={ref}", token)
    except SystemExit:
        return None
    if blob.get("encoding") != "base64" or not blob.get("content"):
        return None
    try:
        return json.loads(base64.b64decode(blob["content"]).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None


def file_size(repo, path, ref, token):
    try:
        blob = api(f"/repos/{repo}/contents/{path}?ref={ref}", token)
        return blob.get("size")
    except SystemExit:
        return None


def merge_base(repo, base, head, token):
    cmp = api(f"/repos/{repo}/compare/{base}...{head}", token)
    return cmp.get("merge_base_commit", {}).get("sha") or base


# ── fixtures ─────────────────────────────────────────────────────────────────
def _lib(songs, site=None):
    return {"site": site or {"intro": "TTB?", "introDuration": 1800}, "songs": songs}


def _song(sid, **over):
    s = {"id": sid, "title": sid, "artist": "x", "subtitle": "", "release": "",
         "visibility": "public", "duration": 100.0, "audio": f"media/{sid}/{sid}.mp3",
         "cover": f"media/{sid}/cover.jpg", "thumb": f"media/{sid}/thumb.jpg",
         "lyrics": f"media/{sid}/lyrics.md", "sync": None}
    s.update(over)
    return s


def self_test():
    base = _lib([_song("dn")])
    cases = []

    def case(name, files, base_lib, head_lib, sizes, want):
        cases.append((name, files, base_lib, head_lib, sizes, want))

    new_song = _lib([_song("dn"), _song("new-one")])
    case("adds a song", [
        {"filename": LIBRARY, "status": "modified"},
        {"filename": "site/media/new-one/new-one.mp3", "status": "added"},
        {"filename": "site/media/new-one/cover.jpg", "status": "added"},
    ], base, new_song, {}, True)

    case("updates song metadata", [
        {"filename": LIBRARY, "status": "modified"},
    ], base, _lib([_song("dn", title="dn (remaster)")]), {}, True)

    case("replaces media only", [
        {"filename": "site/media/dn/cover.jpg", "status": "modified"},
    ], base, base, {}, True)

    case("touches app code", [
        {"filename": "site/assets/app.js", "status": "modified"},
    ], base, base, {}, False)

    case("touches the shell page", [
        {"filename": "site/index.html", "status": "modified"},
    ], base, base, {}, False)

    case("changes site settings", [
        {"filename": LIBRARY, "status": "modified"},
    ], base, _lib([_song("dn")], site={"intro": "SOLD OUT", "introDuration": 1800}), {}, False)

    case("removes a song", [
        {"filename": LIBRARY, "status": "modified"},
    ], _lib([_song("dn"), _song("old")]), base, {}, False)

    case("renames a song id", [
        {"filename": LIBRARY, "status": "modified"},
    ], base, _lib([_song("dn-2")]), {}, False)

    case("deletes media", [
        {"filename": "site/media/dn/cover.jpg", "status": "removed"},
    ], base, base, {}, False)

    case("media for an unknown song", [
        {"filename": "site/media/ghost/ghost.mp3", "status": "added"},
    ], base, base, {}, False)

    case("oversized mp3", [
        {"filename": LIBRARY, "status": "modified"},
        {"filename": "site/media/new-one/new-one.mp3", "status": "added"},
    ], base, new_song, {"site/media/new-one/new-one.mp3": 40 * 1024 * 1024}, False)

    case("duplicate ids", [
        {"filename": LIBRARY, "status": "modified"},
    ], base, _lib([_song("dn"), _song("dn")]), {}, False)

    case("workflow edit", [
        {"filename": ".github/workflows/pr-song-review.yml", "status": "modified"},
    ], base, base, {}, False)

    failures = 0
    for name, files, b, h, sizes, want in cases:
        allowed, reasons, summary = classify(files, b, h, sizes)
        ok = allowed == want
        failures += 0 if ok else 1
        flag = "ok  " if ok else "FAIL"
        print(f"{flag} {name}: allowed={allowed} (want {want})"
              + ("" if ok else f" — {'; '.join(reasons)}"))
    print(f"\n{len(cases) - failures}/{len(cases)} cases pass")
    return 0 if failures == 0 else 1


# ── CLI ──────────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo")
    ap.add_argument("--pr", type=int)
    ap.add_argument("--base")
    ap.add_argument("--head")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--summary-out")
    a = ap.parse_args()

    if a.self_test:
        return self_test()

    if not (a.repo and a.pr and a.base and a.head):
        ap.error("--repo, --pr, --base and --head are required (or --self-test)")
    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        return 2

    files = pr_files(a.repo, a.pr, token)
    mb = merge_base(a.repo, a.base, a.head, token)
    base_lib = library_at(a.repo, mb, token)
    head_lib = library_at(a.repo, a.head, token)
    sizes = {}
    for f in files:
        if MEDIA_RE.match(f["filename"]) and f.get("status") != "removed":
            sizes[f["filename"]] = file_size(a.repo, f["filename"], a.head, token)

    allowed, reasons, summary = classify(files, base_lib, head_lib, sizes)

    lines = []
    if allowed:
        lines.append("**Song-only change** — no app code. A human must approve and merge.")
        if summary["songs_added"]:
            lines.append(f"- added: {', '.join('`' + s + '`' for s in summary['songs_added'])}")
        if summary["songs_updated"]:
            lines.append(f"- updated: {', '.join('`' + s + '`' for s in summary['songs_updated'])}")
        lines.append(f"- media files: {summary['media']}")
    else:
        lines.append("**Not song-only** — this needs a human review.")
        lines.append("")
        for r in reasons[:20]:
            lines.append(f"- {r}")
        if len(reasons) > 20:
            lines.append(f"- … and {len(reasons) - 20} more")

    body = "\n".join(lines)
    print(body)
    if a.summary_out:
        with open(a.summary_out, "w", encoding="utf-8") as fh:
            fh.write(body + "\n")
        with open(a.summary_out + ".verdict", "w", encoding="utf-8") as fh:
            fh.write("allowed" if allowed else "refused")
    return 0 if allowed else 1


if __name__ == "__main__":
    sys.exit(main())
