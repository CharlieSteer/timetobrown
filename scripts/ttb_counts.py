#!/usr/bin/env python3
"""Play / download counters for TTB? - no database, just an append-only log.

The web server appends one line per event to an events log (see docs/HOSTING.md,
"Play & download counters"):

    <unix-seconds.millis> <play|download> <song-id>
    1764000000.123 play dn

Ids beginning `probe-` are ignored: the install gate uses them to prove the beacon
path without touching a real song's count.

This tool folds new log lines into a small state file and publishes the public
play counts. It is incremental (remembers its byte offset) and idempotent, so it
is cheap to run every minute. The events log is the source of truth: if the
state file is lost, the next run recounts everything from the log.

    ttb_counts.py aggregate --log events.log --state state.json \
        --public public/plays.json [--library site/library.json]

    ttb_counts.py report --state state.json [--library site/library.json]

Outputs:
  state.json          private: offsets, play/download/verified counts, recent starts
  public/plays.json   public:  {"generated": <ms>, "plays": {...}, "verified": {...}}
  public/stats.json   public:  history for the /stats page (plays per hour, listeners per day,
                      session paths). Plays only: downloads are never published. Rebuilt at
                      most every STATS_EVERY seconds, never per request.
  public/recent.json  public:  the last 50 plays, newest first, with epoch-ms times only, so
                      the page can count up locally. Rewritten on every run.

Standard library only; Python 3.8+.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import sys
import time
from pathlib import Path

# <msec> <play|download|play-start> <song-id> [<session>]
# `session` is the browser's ttb_sid cookie (32 hex), minted by nginx. It is optional so
# older lines keep parsing; a play without one simply cannot be verified.
LINE = re.compile(r"^(\d+(?:\.\d+)?) (play|download|play-start) ([a-z0-9-]{1,80})(?: ([a-fA-F0-9]{8,64}))?(?: ([m-]))?$")
KINDS = {"play": "plays", "download": "downloads"}
# A play is "verified" when a play-start for the same session and song arrived first.
# Each start vouches for at most one play, so a replay loop needs a new start every pass.
START_MAX_AGE = 1800
# stats.json is assembled on this cadence, not per request: the page revalidates a
# cached file, and nothing there needs to be fresher than a few minutes.
STATS_EVERY = 300



def melbourne_offset(ts: float) -> int:
    """Seconds Melbourne is ahead of UTC at epoch `ts`: AEDT (+11) from the first Sunday of
    October to the first Sunday of April, AEST (+10) otherwise. Written out so it needs no
    tz database on the host."""
    from datetime import datetime, timedelta, timezone
    year = datetime.fromtimestamp(ts + 36000, timezone.utc).year

    def switch(month: int) -> float:
        d = datetime(year, month, 1, tzinfo=timezone.utc)
        d += timedelta(days=(6 - d.weekday()) % 7)          # first Sunday
        return (d - timedelta(hours=8)).timestamp()         # 02:00 AEST / 03:00 AEDT, in UTC
    return 39600 if ts < switch(4) or ts >= switch(10) else 36000


def melbourne_day(ts: float) -> int:
    """The Melbourne calendar date of `ts`, as days since 1970-01-01."""
    return int((ts + melbourne_offset(ts)) // 86400)


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o644)
    tmp.replace(path)


def _load_state(path: Path) -> dict:
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        if state.get("version") == 1:
            if any(k not in state for k in ("hourly", "since", "recent", "tz")):
                # Written before history existed: recount the whole log to build it.
                state["log"] = {"inode": None, "offset": 0}
                state["plays"], state["downloads"], state["verified"], state["starts"] = {}, {}, {}, []
                state.update(_history())
            # Sessions used to be keyed by cookie alone. Re-key them to their first day so a
            # returning browser is counted once per day from here on, not twice.
            if state.get("sess"):
                state["sess"] = {
                    (k if ":" in k else f"{v['d']}:{k}"): v
                    for k, v in state["sess"].items()
                }
            return state
    except (OSError, ValueError):
        pass
    return {"version": 1, "log": {"inode": None, "offset": 0},
            "plays": {}, "downloads": {}, "verified": {}, "starts": [], **_history()}


def _history() -> dict:
    # hourly: song -> {hours since epoch: plays}; begun: song -> play-starts;
    # sess: "day:sid" -> {d: day, n: plays, f: first song, l: last song}; trans: "a>b" -> n.
    # since: epoch seconds of the first play-start ever. Plays before it were logged when
    # nothing recorded a start, so they cannot be rated and are excluded; playsSince holds
    # the per-song plays at or after it (a play already means 30 seconds were reached).
    # recent: the last plays, [[epoch, song], ...] oldest first, for the live log;
    # statsAt: epoch seconds when stats.json was last written (STATS_EVERY gate).
    return {"hourly": {}, "begun": {}, "sess": {}, "trans": {},
            "since": None, "playsSince": {}, "recent": [], "statsAt": 0,
            "tz": "Australia/Melbourne"}  # day numbers are Melbourne dates; no tz = recount


def _library_ids(path: Path | None) -> list[str] | None:
    if not path:
        return None
    try:
        lib = json.loads(path.read_text(encoding="utf-8"))
        return [s["id"] for s in lib.get("songs", []) if s.get("visibility", "public") != "hidden"]
    except (OSError, ValueError, KeyError):
        return None


def _history_play(state: dict, ts: float, song: str, sess: str | None) -> None:
    h = state["hourly"].setdefault(song, {})
    hour = str(int(ts // 3600))
    h[hour] = h.get(hour, 0) + 1
    if not sess:
        return
    # A listener is one browser on one Melbourne day, so the session key carries the day: a browser
    # that comes back tomorrow starts a new visit instead of extending yesterday's.
    day = melbourne_day(ts)
    key = f"{day}:{sess.lower()}"
    cur = state["sess"].get(key)
    if cur is None:
        state["sess"][key] = {"d": day, "n": 1, "f": song, "l": song}
        return
    trans = f"{cur['l']}>{song}"
    state["trans"][trans] = state["trans"].get(trans, 0) + 1
    cur["n"] += 1
    cur["l"] = song


def _stats(state: dict, ids: list[str] | None, generated: int) -> dict:
    keep = (lambda i: i in ids) if ids is not None else (lambda i: True)
    hourly = {i: h for i, h in state["hourly"].items() if keep(i)}
    sessions = list(state["sess"].values())
    days, sizes, first = {}, {}, {}
    for v in sessions:
        days[str(v["d"])] = days.get(str(v["d"]), 0) + 1
        sizes[str(min(v["n"], 10))] = sizes.get(str(min(v["n"], 10)), 0) + 1
        if keep(v["f"]):
            first[v["f"]] = first.get(v["f"], 0) + 1
    # Plays the sessions account for. Most of the log predates session ids, so this is
    # smaller than the all-time play total and is what "plays each" must divide by.
    session_plays = sum(v["n"] for v in sessions)
    trans = [[*k.split(">"), n] for k, n in state["trans"].items()
             if all(keep(x) for x in k.split(">"))]
    trans.sort(key=lambda t: -t[2])
    return {"generated": generated, "hourly": hourly,
            "plays": {i: n for i, n in state["plays"].items() if keep(i)},
            "verified": {i: n for i, n in state.get("verified", {}).items() if keep(i)},
            "begun": {i: n for i, n in state["begun"].items() if keep(i)},
            "listenersByDay": days, "sessionSizes": sizes, "firstSong": first,
            "sessionPlays": session_plays, "transitions": trans[:40],
            "since": int(state["since"] * 1000) if state.get("since") else None,
            "playsSince": {i: n for i, n in state.get("playsSince", {}).items() if keep(i)}}


def aggregate(log: Path, state_path: Path, public: Path, library: Path | None) -> dict:
    lock_path = state_path.with_name(state_path.name + ".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_path, "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = _load_state(state_path)
        # Everything logged before this instant is in the file and gets counted.
        generated = int(time.time() * 1000)
        try:
            fh = open(log, "rb")
        except FileNotFoundError:
            fh = None
        if fh:
            with fh:
                st = os.fstat(fh.fileno())
                pos = state["log"]
                if pos.get("inode") != st.st_ino or pos.get("offset", 0) > st.st_size:
                    # New, replaced or truncated log: it is the source of truth, so recount.
                    pos["inode"], pos["offset"] = st.st_ino, 0
                    state["plays"], state["downloads"] = {}, {}
                    state["verified"], state["starts"] = {}, []
                    state.update(_history())
                fh.seek(pos["offset"])
                chunk = fh.read(st.st_size - pos["offset"])
                end = chunk.rfind(b"\n") + 1                    # only complete lines
                state.setdefault("verified", {})
                state.setdefault("starts", [])
                state.setdefault("since", None)
                state.setdefault("playsSince", {})
                state.setdefault("recent", [])
                state.setdefault("statsAt", 0)
                starts = state["starts"]
                last_ts = 0.0
                for raw in chunk[:end].decode("utf-8", "replace").splitlines():
                    m = LINE.match(raw.strip())
                    if not m:
                        continue
                    ts, kind, song, sess = float(m.group(1)), m.group(2), m.group(3), m.group(4)
                    last_ts = max(last_ts, ts)
                    # `probe-*` ids are written by the install gate to prove the beacon
                    # path end to end. They are never plays and must never be counted.
                    if song.startswith("probe-"):
                        continue
                    if kind == "play-start":
                        if state["since"] is None or ts < state["since"]:
                            state["since"] = ts
                        state["begun"][song] = state["begun"].get(song, 0) + 1
                        # Only a session-bearing start can vouch for anything.
                        if sess:
                            starts.append([ts, sess.lower(), song])
                        continue
                    bucket = state[KINDS[kind]]
                    bucket[song] = bucket.get(song, 0) + 1
                    if kind == "play":
                        _history_play(state, ts, song, sess)
                        if state["since"] is not None and ts >= state["since"]:
                            state["playsSince"][song] = state["playsSince"].get(song, 0) + 1
                        state["recent"].append([ts, song])
                    if kind == "play" and sess:
                        # One start per play, first in, first out.
                        for k, (sts, ssess, ssong) in enumerate(starts):
                            if ssong == song and ssess == sess.lower() and 0 <= ts - sts <= START_MAX_AGE:
                                del starts[k]
                                v = state["verified"]
                                v[song] = v.get(song, 0) + 1
                                break
                # Deterministic prune: drop starts no play can reach any more.
                if last_ts:
                    state["starts"] = [s for s in starts if s[0] >= last_ts - START_MAX_AGE]
                pos["offset"] += end
        state["updated"] = generated
        recent = state["recent"][-50:]
        state["recent"] = recent

        ids = _library_ids(library)
        plays, verified = state["plays"], state.get("verified", {})
        if ids is not None:
            plays = {i: plays.get(i, 0) for i in ids}
            verified = {i: verified.get(i, 0) for i in ids}
        out = {"generated": generated, "plays": plays, "verified": verified}
        _write_json(public, out)
        # The live log: newest first, times only, so the browser can count up by itself.
        _write_json(public.with_name("recent.json"), {
            "generated": generated,
            "plays": [{"t": int(ts * 1000), "id": song} for ts, song in reversed(recent)],
        })
        # stats.json is the heavy one; it is rebuilt on a timer, never per request.
        if generated // 1000 - state.get("statsAt", 0) >= STATS_EVERY:
            state["statsAt"] = generated // 1000
            _write_json(public.with_name("stats.json"), _stats(state, ids, generated))
        _write_json(state_path, state)
        return state


def report(state_path: Path, library: Path | None) -> None:
    state = _load_state(state_path)
    titles = {}
    if library:
        try:
            titles = {s["id"]: s.get("title", s["id"])
                      for s in json.loads(library.read_text(encoding="utf-8"))["songs"]}
        except (OSError, ValueError, KeyError):
            pass
    verified = state.get("verified", {})
    ids = list(titles) + sorted((set(state["plays"]) | set(state["downloads"])) - set(titles))
    width = max([len(titles.get(i, i)) for i in ids] + [5])
    print(f"{'song':<{width}}  {'plays':>7}  {'verified':>8}  {'downloads':>9}")
    for i in ids:
        print(f"{titles.get(i, i):<{width}}  {state['plays'].get(i, 0):>7}  "
              f"{verified.get(i, 0):>8}  {state['downloads'].get(i, 0):>9}")
    total_p, total_v, total_d = (sum(state["plays"].values()), sum(verified.values()),
                                 sum(state["downloads"].values()))
    print(f"{'total':<{width}}  {total_p:>7}  {total_v:>8}  {total_d:>9}")
    if state.get("updated"):
        print(f"\nupdated {time.strftime('%Y-%m-%d %H:%M:%S %Z', time.localtime(state['updated'] / 1000))}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("aggregate", help="fold new events into the state and publish plays.json")
    a.add_argument("--log", required=True, type=Path)
    a.add_argument("--state", required=True, type=Path)
    a.add_argument("--public", required=True, type=Path)
    a.add_argument("--library", type=Path)
    r = sub.add_parser("report", help="print plays and downloads per song")
    r.add_argument("--state", required=True, type=Path)
    r.add_argument("--library", type=Path)
    args = ap.parse_args()
    if args.cmd == "aggregate":
        aggregate(args.log, args.state, args.public, args.library)
    else:
        report(args.state, args.library)
    return 0


if __name__ == "__main__":
    sys.exit(main())
