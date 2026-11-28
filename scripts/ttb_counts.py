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
  state.json          private: offsets + play AND download counts (inspect with `report`)
  public/plays.json   public:  {"generated": <ms>, "plays": {"<id>": n, ...}}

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

LINE = re.compile(r"^(\d+(?:\.\d+)?) (play|download) ([a-z0-9-]{1,80})$")
KINDS = {"play": "plays", "download": "downloads"}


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
            return state
    except (OSError, ValueError):
        pass
    return {"version": 1, "log": {"inode": None, "offset": 0}, "plays": {}, "downloads": {}}


def _library_ids(path: Path | None) -> list[str] | None:
    if not path:
        return None
    try:
        lib = json.loads(path.read_text(encoding="utf-8"))
        return [s["id"] for s in lib.get("songs", []) if s.get("visibility", "public") != "hidden"]
    except (OSError, ValueError, KeyError):
        return None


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
                fh.seek(pos["offset"])
                chunk = fh.read(st.st_size - pos["offset"])
                end = chunk.rfind(b"\n") + 1                    # only complete lines
                for raw in chunk[:end].decode("utf-8", "replace").splitlines():
                    m = LINE.match(raw.strip())
                    if m:
                        # `probe-*` ids are written by the install gate to prove the
                        # beacon path end to end. They are never plays and must never
                        # be counted, so the gate needs no log surgery.
                        if m.group(3).startswith("probe-"):
                            continue
                        bucket = state[KINDS[m.group(2)]]
                        bucket[m.group(3)] = bucket.get(m.group(3), 0) + 1
                pos["offset"] += end
        state["updated"] = generated
        _write_json(state_path, state)

        ids = _library_ids(library)
        plays = state["plays"]
        if ids is not None:
            plays = {i: plays.get(i, 0) for i in ids}
        out = {"generated": generated, "plays": plays}
        _write_json(public, out)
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
    ids = list(titles) + sorted((set(state["plays"]) | set(state["downloads"])) - set(titles))
    width = max([len(titles.get(i, i)) for i in ids] + [5])
    print(f"{'song':<{width}}  {'plays':>7}  {'downloads':>9}")
    for i in ids:
        print(f"{titles.get(i, i):<{width}}  {state['plays'].get(i, 0):>7}  {state['downloads'].get(i, 0):>9}")
    total_p, total_d = sum(state["plays"].values()), sum(state["downloads"].values())
    print(f"{'total':<{width}}  {total_p:>7}  {total_d:>9}")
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
