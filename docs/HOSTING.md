# Hosting & DNS: www.timetobrown.men

This is the project's hosting request and record. The executable configuration lives in
`slopfactory` (`deploy/projects/timetobrown/`, `deploy/scripts/install-timetobrown.sh`,
`deploy/scripts/deploy-timetobrown.sh`) and the final plan is `slopfactory/docs/20-timetobrown-deployment.md`.
The project ships **content only** — no server config, no deploy script.

> **Superseded 2026-11-23.** The original version of this file specified a new Nanode 1 GB running
> host nginx. That was never built and is no longer the plan: the site runs on the owner's existing
> Linode behind its Traefik edge. The reasoning is kept in the plan (§2.3 of `docs/20`).

---

## 1. What is being hosted

- A static website: plain HTML, CSS and JS, no build step, no database, no server code, no login.
- Everything served lives in `site/`:

  ```
  site/
    index.html          page shell (also served for /full)
    library.json        song registry + visibility (the central config)
    assets/             app.js, style.css, favicon.svg
    media/<song-id>/    <song-id>.mp3, cover.jpg, thumb.jpg, lyrics.md, [lyrics.sync.json]
  ```
- 24 MB today, growing ~4–6 MB per song. Visitors stream the MP3s (seeking needs HTTP `Range`)
  and download them.

### URLs that must work

| URL | Behaviour |
| --- | --- |
| `https://www.timetobrown.men/` | Serves `site/index.html` (public songs only). |
| `https://www.timetobrown.men/full` and `/full/` | Also serves `site/index.html`; the JS then shows songs marked `private`. A bonus link, **not** access control. |
| `https://www.timetobrown.men/<collection>` and `/<collection>/` (e.g. `/news`) | Also serves `site/index.html`; the JS shows that collection from `library.json`, or "Nothing here" for unknown ids. **Requested, see §8.** |
| `https://www.timetobrown.men/#<song-id>` | Client-side deep link; the server needs nothing. |
| `https://timetobrown.men/*` | 301 to `https://www.timetobrown.men/*`. |
| `http://*` | 301 to HTTPS. |
| `/library.json`, `/assets/*`, `/media/*` | Static files. MP3s must support `Range`. |
| `POST /api/play/<id>`, `POST /api/download/<id>` | Counter events → `204`, appended to the events log. **Requested, see §7.** |
| `GET /api/plays.json` | Public play counts, `no-cache`. **Requested, see §7.** |

Any other path returns 404. There is no SPA fallback beyond `/`, `/full` and, once §8 is in,
single-segment collection paths.

**Visibility is presentation, not access control.** Every file under `site/media/` is publicly
fetchable, including the `private` song's audio and lyrics. That is intended.

---

## 2. Where it runs

| Item | Value |
| --- | --- |
| Host | Existing Linode (the SichBilden suite host; IPv4 recorded in `slopfactory`) — no new host |
| Edge | Traefik 3.7.16, container `suite-edge-traefik-1`, file provider only |
| Backend | `ttb-web`: `nginx:1.27-alpine`, compose project `ttb`, directory `/opt/ttb` |
| Network | external Docker network `suite-edge`, alias `ttb-web`; **no published host port** |
| Content | `/opt/ttb/site`, bind-mounted read-only into the container |
| TLS | Cloudflare Origin Certificate (`timetobrown.men`, `*.timetobrown.men`), valid to 2041 |
| Origin access | Traefik `ipAllowList` restricted to Cloudflare ranges — the origin answers 403 to everything else |

Request path:

```mermaid
flowchart LR
  U[Visitor] --> CF[Cloudflare proxy<br/>Full strict]
  CF --> T[suite-edge Traefik]
  T -->|Host www.timetobrown.men| N[ttb-web nginx]
  T -->|Host timetobrown.men| R[301 to www]
  N --> S[/opt/ttb/site]
```

The nginx vhost is `slopfactory/deploy/projects/timetobrown/nginx.conf`: no TLS, no redirects
(Traefik owns both), `no-cache` for `/`, `/full`, `/index.html`, `/library.json`; 1 h for
`/assets/`; 7 d for `/media/`; CSP `'self'`; `X-Robots-Tag: noindex` on `/full`.

---

## 3. Deploying

Content only — config changes are a plan change, not a deploy.

**Automatic.** The host runs `ttb-deploy.timer` every two minutes. It fetches `main` from
`https://github.com/hughyyy/timetobrown`, validates `library.json`, snapshots `/opt/ttb/site`,
rsyncs media first and the rest second, then verifies the live `library.json` and `app.js`
hashes, the home page (200) and a range request (206). **The host pulls; GitHub holds no
deployment key.** Only `main` is deployed, so a branch push cannot publish. Rollback is
untarring the newest `/opt/ttb/backups/site-<UTC>.tar.gz`. The script and timer live in
`slopfactory/deploy/projects/timetobrown/`; see slopfactory `docs/20` §10.

**By pull request.** Contributors work on a branch and open a PR. `main` is protected by the
`MainPR` ruleset: a pull request and one approval are required, and force-pushes and deletion are
blocked. The owner is on the ruleset bypass list; `ijacab` is not, so only the owner can merge
without a review. Remove the owner's bypass to require approval for owner PRs too.
`.github/workflows/pr-song-review.yml` classifies a PR: a change that only touches
`site/library.json` and `site/media/<id>/` gets a comment; anything else gets `REQUEST_CHANGES`
and `needs-review`. The workflow does **not** merge; a reviewer approves and merges (merge
commits only).

**Manual.** From the slopfactory checkout:

```bash
./deploy/scripts/deploy-timetobrown.sh            # dry run: itemised rsync
./deploy/scripts/deploy-timetobrown.sh --apply    # snapshot, rsync media, rsync the rest, verify
```

The former CI identity was retired on 2026-12-12: the `ttb` rrsync key, the four `DEPLOY_*`
repository secrets and `.github/workflows/deploy.yml` are gone. The `ttb` user remains only as
the unprivileged owner of `/opt/ttb/site` and the host-pull service; it has no SSH key and no
login shell.

The script snapshots `/opt/ttb/site` to `/opt/ttb/backups/site-<UTC>.tar.gz` (last 5 kept), rsyncs
`site/media/` first and the rest second, then checks the remote `library.json` checksum and that the
origin answers 200 through Traefik. Rollback is untarring that snapshot.

`install-timetobrown.sh --apply` is the one-time (and re-runnable) config install: `/opt/ttb`,
`compose.yaml`, `nginx.conf`, the edge routers `ttb.yml`/`ttb-tls.yml`, the first content sync,
and the host-pull script/timer.

### Adding a song

1. `scripts/add_song.py` — updates `site/library.json` and `site/media/`.
2. Commit and push to a branch, open a PR, and get it approved and merged into `main`
   (remote: `hughyyy/timetobrown`, public).
3. The host deploys `main` within about two minutes. For an immediate publish, run
   `./deploy/scripts/deploy-timetobrown.sh --apply` from the slopfactory checkout.
4. If an existing song's files were replaced in place, purge `/media/<song-id>/*` in Cloudflare.

---

## 4. Cloudflare

| Setting | Value |
| --- | --- |
| DNS | `A @ <origin IPv4>` proxied; `A www <origin IPv4>` proxied; TTL Auto |
| AAAA | none — the origin's IPv6 is SLAAC-derived and not stable enough to publish |
| SSL/TLS mode | Full (strict) |
| Always Use HTTPS | on |
| Minimum TLS | 1.2 |
| Automatic HTTPS Rewrites | on |
| HSTS | sent by the origin (`max-age=15552000`, no preload); enable at the edge only after a stable period |
| Rocket Loader | off |
| Cache Everything | off — `/` and `/library.json` must stay fresh |
| Web Analytics | off — it injects a script the origin CSP blocks |

`library.json` is not on Cloudflare's default cacheable-extension list, so it is always revalidated.
Do not add a Cache Rule for it.

---

## 5. Verification

```bash
curl -sI https://www.timetobrown.men/ | head -n1                     # HTTP/2 200
curl -sI https://www.timetobrown.men/full | head -n1                 # HTTP/2 200
curl -sI https://timetobrown.men/ | grep -i '^location'              # https://www.timetobrown.men/
curl -sI http://www.timetobrown.men/ | grep -i '^location'           # https://...
curl -s  https://www.timetobrown.men/library.json | head -c 200      # JSON
curl -sI https://www.timetobrown.men/library.json | grep -i cache-control   # no-cache
curl -s -o /dev/null -w '%{http_code}\n' -H 'Range: bytes=0-1023' \
     https://www.timetobrown.men/media/dn/dn.mp3                     # 206
curl -sI https://www.timetobrown.men/media/dn/lyrics.md | grep -i content-type  # text/markdown
curl -s -o /dev/null -w '%{http_code}\n' https://www.timetobrown.men/nope       # 404
```

Origin negative check (must be 403 — proves the Cloudflare allowlist):

```bash
curl -sk -o /dev/null -w '%{http_code}\n' \
  --resolve www.timetobrown.men:443:<origin IPv4> https://www.timetobrown.men/
```

In a browser: the "TTB?" intro fades; the track list shows; a song plays; seeking works; `/full`
additionally shows the private track; the download button saves an `.mp3`.

---

## 6. What the project does not own

- No server config, no nginx vhost, no deploy script in this repo. `deploy/` is a pointer only.
- No deployment credential in GitHub. The Cloudflare token, the origin key and the host admin key
  live with the owner / on the host. The host-pull deploy reads a public repo and needs no key.
- No CI deploy. The host pulls `main` on a timer; `slopfactory` owns the script and the timer.

---

## 7. Play & download counters (live 2026-11-24)

The site shows a play count per song and records download clicks. The server half is owned by
slopfactory and is **live**: `slopfactory/docs/20-timetobrown-deployment.md` §9. The reference
design below is kept because it is the contract the browser relies on.

### 7.1 Behaviour the browser relies on

- **`POST /api/play/<id>`** is sent once per *play pass*: 30 s of actual listening, or half the
  track if it's shorter. A loop wrap starts a new pass, so loops count, and so does −10s
  landing on the very start of a song. Other seeking doesn't.
- **`POST /api/play-start/<id>`** is sent when a play pass begins (a track loads, or a loop
  wraps), before any `play`. The origin mints a first-party `ttb.sid` cookie here (32 hex,
  HttpOnly, one day). Each start vouches for **one** play: the fold credits a play as
  `verified` only when a start for the same session and song arrived within the preceding
  30 minutes, and consumes that start. A bare `POST /api/play/<id>` still counts, but only
  as unverified. The log line is `<msec> <kind> <id> <session> <m|->`, where `m` means the
  request arrived without a cookie and minted the session.
- **`POST /api/download/<id>`** is sent when a download button is clicked. Download counts are
  **private**: they are never served, only inspected on the host.
- Both are sent as an empty-body `POST` with `fetch` (`keepalive`), falling back to
  `navigator.sendBeacon` if the request fails. `<id>` matches
  `[a-z0-9-]{1,80}`. Respond with `204` and no body.
- **`GET /api/plays.json`** returns
  `{"generated": <unix ms>, "plays": {"<id>": n, ...}, "verified": {"<id>": n, ...}}`, where
  `generated` means "includes every event logged before this instant". `plays` counts every
  pass; `verified` counts only those with a preceding start. The page shows `plays`. Serve it with
  `Cache-Control: no-cache`. The browser uses the response's `Date` header to correct for its
  own clock, then adds the visitor's own not-yet-published plays on top. It refetches every 60 s.

### 7.1b Stats page

`ttb_counts.py aggregate` also writes `public/stats.json` (same directory as `plays.json`). Serve it at
`GET /api/stats.json` with `Cache-Control: no-cache`, the same way as `plays.json`. The page is the
static file `stats/index.html`: route `/stats` and `/stats/` to it, ahead of the catch-all collection
location (and add `stats` to the reserved names there). The first aggregate run on the old state
file recounts the whole log once.

`stats.json` carries `plays`, `verified` and `begun` per song, `hourly` (song → hour → plays),
`listenersByDay`, `sessionSizes`, `firstSong`, `transitions` and `sessionPlays`. A listener is one
browser on one Melbourne day, keyed by `day:sid`, so `listenersByDay` counts a returning browser once per
day. `sessionPlays` is the play total those visits account for — smaller than `plays`, because most of
the log predates session ids — and it is what the page divides by for plays per listener. Downloads
are never published.

`since` is the first play-start ever logged and `playsSince` counts, per song, the plays at or after
it. The full-listen rate is `plays / (begun + (plays - playsSince))`: a play from before `since` has no
recorded start, so it is counted once as an announced listen and once as a full listen; skips stay in
`begun`, and the ratio is capped at 100% so a rewind cannot count twice. It is an estimate for the
early era and exact from `since` onwards.

`stats.json` is rebuilt at most every 300 s (`STATS_EVERY`) while `recent.json` is rewritten on every
fold run (about a minute). nginx aliases both with `max-age=60`, so a request costs a file read, never
a recalculation. `recent.json` holds the last 50 plays, newest first, as epoch-millisecond times only:
the page counts the elapsed time up locally and refetches once a minute while visible.

### 7.2 Design: nginx log + a once-a-minute fold (no database, no extra daemon)

1. nginx (`ttb-web`) appends one line per event to an **events log**:
   `<$msec> <play|download> <id>`, e.g. `1764000000.123 play dn`.
2. `scripts/ttb_counts.py aggregate` (in this repo; Python 3.8+ stdlib only) runs every minute.
   - It reads only the new bytes since its last run and folds them into `state.json`, which holds
     the plays and downloads.
   - It then writes the public `public/plays.json`, which holds plays only and is limited to
     non-hidden songs in `library.json`.
   - It holds a lock, writes files atomically, and is safe to re-run.
3. The **events log is the source of truth.** If `state.json` is lost, the next run recounts from
   the log. **Do not rotate or truncate the log.** At about 30 bytes per event, 100k events come to
   about 3 MB.

### 7.3 Persistence (the hard requirement)

**Counts must survive every deploy.** Keep all counter data in its own host directory, e.g.
`/opt/ttb/data/`, which must **not** be inside `/opt/ttb/site`:
- `deploy-timetobrown.sh` rsyncs `site/` with deletes, and its snapshots only cover `site/`.
- Song ids are the keys, so adding songs or editing lyrics never touches existing counts.
- Renaming a song's `id` would orphan its counts, so don't.

```
/opt/ttb/data/
  events.log            append-only, written by nginx      (back this up)
  state.json            plays + downloads, private          (rebuildable from events.log)
  public/plays.json     served at /api/plays.json
```

Mount `/opt/ttb/data` into `ttb-web` **read-write**, e.g. at `/data`. It is the only writable mount;
`site` stays read-only. Include `/opt/ttb/data/events.log` in whatever backs up the host.

### 7.4 nginx (reference, to adapt into slopfactory's `nginx.conf`)

`map`, `log_format` and `limit_req_zone` belong in `http {}` context. A file in
`/etc/nginx/conf.d/` of `nginx:alpine` already is.

```nginx
map $uri $ttb_event {
    ~^/api/(?<k>play|download)/(?<id>[a-z0-9-]{1,80})$  "$k $id";
    default                                             "";
}
log_format ttb_event '$msec $ttb_event';
# The origin only accepts Cloudflare (Traefik ipAllowList), so CF-Connecting-IP is trustworthy.
limit_req_zone $http_cf_connecting_ip zone=ttb_events:1m rate=10r/m;

server {
    # ... existing vhost ...

    location ~ ^/api/(play|download)/[a-z0-9-]{1,80}$ {
        limit_except POST { deny all; }
        limit_req zone=ttb_events burst=20 nodelay;
        limit_req_status 429;
        access_log /data/events.log ttb_event;
        add_header Cache-Control "no-store" always;
        # try_files (not `return`) so limit_req / limit_except run first.
        try_files /__ttb_none =204;
    }

    location = /api/plays.json {
        alias /data/public/plays.json;
        default_type application/json;
        add_header Cache-Control "no-cache" always;
        add_header X-Content-Type-Options nosniff always;
    }
}
```

The `access_log` inside the event location replaces the inherited one for those requests. Add the
usual stdout log line there too if those requests should also appear in `docker logs`. Pre-create
`events.log` on the host so its ownership is predictable. The nginx master opens it as root, so
the container can always append.

### 7.5 Scheduler

Run the aggregator every minute on the host with a systemd timer or cron. Copy
`scripts/ttb_counts.py` from this repo to e.g. `/opt/ttb/bin/`, and update it when it changes.

```bash
python3 /opt/ttb/bin/ttb_counts.py aggregate \
  --log     /opt/ttb/data/events.log \
  --state   /opt/ttb/data/state.json \
  --public  /opt/ttb/data/public/plays.json \
  --library /opt/ttb/site/library.json
```

The run user needs read access on `events.log` and write access on `/opt/ttb/data`.
`public/plays.json` must be readable by the container's nginx user; the script writes it as `0644`.
If the host has no `python3`, run the same command in a one-shot `python:3-alpine` container
with `/opt/ttb` mounted.

### 7.6 Inspecting counts (including downloads)

```bash
python3 /opt/ttb/bin/ttb_counts.py report --state /opt/ttb/data/state.json \
  --library /opt/ttb/site/library.json
```

This prints plays and downloads per song plus totals.

### 7.7 Verification

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.timetobrown.men/api/play/dn       # 204
curl -s -o /dev/null -w '%{http_code}\n' https://www.timetobrown.men/api/play/dn               # 403 (GET)
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.timetobrown.men/api/play/NOPE     # 404
tail -n1 /opt/ttb/data/events.log                                    # "<ms> play dn"
# after <= 1 min:
curl -s https://www.timetobrown.men/api/plays.json                   # dn count went up
curl -sI https://www.timetobrown.men/api/plays.json | grep -i cache-control   # no-cache
```

Then wait for the host timer (or run `deploy-timetobrown.sh --apply`) and confirm the counts are unchanged.

Remove the test events afterwards:
1. Delete the test lines from `events.log`, e.g. with `sed -i '/ play dn$/d'`. Be careful to
   remove only the test lines.
2. Run `docker exec ttb-web nginx -s reopen`. `sed -i` replaces the file, and nginx would
   otherwise keep writing to the old one.
3. The next `aggregate` run sees the replaced log and recounts everything from scratch.

---

## 8. Collection pages such as `/news` (requested 2026-11-27, not yet live)

The site now has **collections**: song lists with their own URL, defined in `library.json`
(`"collections": [{"id": "news", ...}]`). The first one is `/news`, a daily news feed. Albums and
playlists will follow. Today `/news` returns 404 at the origin, because nginx only routes `/` and
`/full` to the page.

### 8.1 What's needed

Serve `index.html` for **any single-segment lowercase path**, with or without a trailing slash,
except the reserved directories. The JS decides what the page shows, so **new collections need no
further config change**: adding one is a content-only `library.json` edit, deployed by CI.

```nginx
# Collection pages: /news, /news/, /some-playlist ... -> the page shell.
# Keep this AFTER the existing /full location; nginx uses the first matching regex.
location ~ ^/(?!(?:assets|media|api)/?$)[a-z0-9-]{1,80}/?$ {
    # same headers as the existing "/" and "/full" locations:
    add_header Cache-Control "no-cache" always;
    # + the CSP / X-Content-Type-Options / Referrer-Policy / HSTS lines used there
    try_files /index.html =404;
}
```

- **Must not change:** `/library.json`, `/index.html`, `/assets/*`, `/media/*`, `/api/*` and
  `/full` all behave exactly as now. The regex doesn't match anything containing a `.` or a second
  `/`.
- **Trade-off:** an unknown slug such as `/whatever` now returns **200**, and the page says
  "Nothing here", instead of a 404. That is the price of not touching the config per collection.
  If a real 404 is preferred, use an explicit list instead, e.g. `location ~ ^/(news)/?$`, and
  accept a config change for each new collection.
- **Indexing:** no `noindex` is needed. Unlike `/full`, collections are meant to be found.

### 8.2 Verification

```bash
curl -sI https://www.timetobrown.men/news  | head -n1                 # HTTP/2 200
curl -sI https://www.timetobrown.men/news/ | head -n1                 # HTTP/2 200
curl -s  https://www.timetobrown.men/news | grep -c '/assets/app.js'  # 1 (the page shell)
curl -s -o /dev/null -w '%{http_code}\n' https://www.timetobrown.men/media/nope.mp3   # 404
curl -s -o /dev/null -w '%{http_code}\n' https://www.timetobrown.men/a/b             # 404
```

Then check in a browser that `/news` shows "Slop News" with **model drop**, and that `/` still
lists model drop too.

