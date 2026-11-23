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
| `https://www.timetobrown.men/#<song-id>` | Client-side deep link; the server needs nothing. |
| `https://timetobrown.men/*` | 301 to `https://www.timetobrown.men/*`. |
| `http://*` | 301 to HTTPS. |
| `/library.json`, `/assets/*`, `/media/*` | Static files. MP3s must support `Range`. |

Any other path returns 404. There is no SPA fallback beyond `/` and `/full`.

**Visibility is presentation, not access control.** Every file under `site/media/` is publicly
fetchable, including the `private` song's audio and lyrics. That is intended.

---

## 2. Where it runs

| Item | Value |
| --- | --- |
| Host | Existing Linode `172.105.177.160` (the SichBilden suite host) — no new host |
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

```bash
# from the slopfactory checkout
./deploy/scripts/deploy-timetobrown.sh            # dry run: itemised rsync
./deploy/scripts/deploy-timetobrown.sh --apply    # snapshot, rsync media, rsync the rest, verify
```

The script snapshots `/opt/ttb/site` to `/opt/ttb/backups/site-<UTC>.tar.gz` (last 5 kept), rsyncs
`site/media/` first and the rest second, then checks the remote `library.json` checksum and that the
origin answers 200 through Traefik. Rollback is untarring that snapshot.

`install-timetobrown.sh --apply` is the one-time (and re-runnable) config install: `/opt/ttb`,
`compose.yaml`, `nginx.conf`, the edge routers `ttb.yml`/`ttb-tls.yml`, and the first content sync.

### Adding a song

1. `scripts/add_song.py` — updates `site/library.json` and `site/media/`.
2. Commit and push (remote: `hughyyy/timetobrown`, private).
3. `./deploy/scripts/deploy-timetobrown.sh --apply`.
4. If an existing song's files were replaced in place, purge `/media/<song-id>/*` in Cloudflare.

---

## 4. Cloudflare

| Setting | Value |
| --- | --- |
| DNS | `A @ 172.105.177.160` proxied; `A www 172.105.177.160` proxied; TTL Auto |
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
  --resolve www.timetobrown.men:443:172.105.177.160 https://www.timetobrown.men/
```

In a browser: the "TTB?" intro fades; the track list shows; a song plays; seeking works; `/full`
additionally shows the private track; the download button saves an `.mp3`.

---

## 6. What the project does not own

- No server config, no nginx vhost, no deploy script in this repo. `deploy/` is a pointer only.
- No credentials. The Cloudflare token, the origin key and the SSH key live with the owner / on the host.
- No CI. Deploys are the owner-run slopfactory scripts above.
