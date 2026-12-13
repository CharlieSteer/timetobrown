#!/usr/bin/env python3
"""Local preview server for site/ that mirrors the production nginx config:

  * /full and every collection path (/news, /news/, ...) serve index.html
  * HTTP Range requests (needed for seeking in audio)
  * the play/download counter API, backed by .dev-data/ and scripts/ttb_counts.py:
      POST /api/play/<id>, POST /api/download/<id>  -> 204, appended to the events log
      GET  /api/plays.json                           -> aggregated on every request
    Inspect locally with:
      scripts/ttb_counts.py report --state .dev-data/state.json --library site/library.json

Usage: scripts/serve.py [port]   (default 8000)
"""

import http.server
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ttb_counts  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DATA = ROOT / ".dev-data"
EVENT = re.compile(r"^/api/(play|download)/([a-z0-9-]{1,80})$")
PAGE = re.compile(r"^/([a-z0-9-]{1,80})/?(?:[?#].*)?$")
RESERVED = {"assets", "media", "api", "stats"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(SITE), **kw)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(min(length, 65536))
        m = EVENT.match(self.path)
        if not m:
            self.send_error(404)
            return
        DATA.mkdir(exist_ok=True)
        with open(DATA / "events.log", "a") as fh:
            fh.write(f"{time.time():.3f} {m.group(1)} {m.group(2)}\n")
        self.send_response(204)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_GET(self):
        if self.path.split("?")[0] in ("/api/plays.json", "/api/stats.json", "/api/recent.json"):
            ttb_counts.aggregate(DATA / "events.log", DATA / "state.json",
                                 DATA / "public" / "plays.json", SITE / "library.json")
            name = self.path.split("?")[0].rsplit("/", 1)[-1]
            body = (DATA / "public" / name).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def translate_path(self, path):
        # /full and any collection path (/news, /news/) serve the page shell.
        if path.split("?")[0].rstrip("/") == "/stats":
            return super().translate_path("/stats/index.html")
        m = PAGE.match(path)
        if m and m.group(1) not in RESERVED:
            path = "/index.html"
        return super().translate_path(path)

    def send_head(self):
        rng = self.headers.get("Range")
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().send_head()
        m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
        size = os.path.getsize(path)
        if not m or (not m.group(1) and not m.group(2)):
            self.send_error(416)
            return None
        if m.group(1):
            start = int(m.group(1))
            end = int(m.group(2)) if m.group(2) else size - 1
        else:
            start, end = max(0, size - int(m.group(2))), size - 1
        end = min(end, size - 1)
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        self._remaining = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_remaining", None)
        if remaining is None:
            return super().copyfile(source, outputfile)
        try:
            while remaining > 0:
                chunk = source.read(min(65536, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self._remaining = None

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"TTB? preview on http://localhost:{port}/  (and /full)")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
