# Hosting & DNS brief: www.timetobrown.men

This brief is for the person or agent who sets up hosting. It describes everything needed to put
this repo live on a small Linode running Ubuntu, with DNS and TLS through Cloudflare. It assumes
no prior knowledge of the project.

---

## 1. What is being hosted

- A **static website**: plain HTML, CSS and JS with no build step, no database, no server-side code
  and no login.
- Everything served lives in `site/` in this repo:

  ```
  site/
    index.html          page shell (also served for /full)
    library.json        song registry + visibility (the central config)
    assets/             app.js, style.css, favicon.svg
    media/<song-id>/    <song-id>.mp3, cover.jpg, thumb.jpg, lyrics.md, [lyrics.sync.json]
  ```
- Total size is roughly **25 MB today** and grows by about 4–6 MB per song.
- Visitors browse songs, stream the MP3s (seeking needs HTTP Range requests) and download them.

### URLs that must work

| URL | Behaviour |
| --- | --- |
| `https://www.timetobrown.men/` | Serves `site/index.html` (public songs only). |
| `https://www.timetobrown.men/full` and `/full/` | Also serves `site/index.html`. The JS reads the path and also shows songs marked `private`. This is a bonus link, **not** access control. |
| `https://www.timetobrown.men/#<song-id>` | Deep link to a song. It's handled client-side, so the server needs nothing extra. |
| `https://timetobrown.men/*` | 301 redirect to `https://www.timetobrown.men/*`. |
| `http://*` | 301 redirect to HTTPS. |
| `/library.json`, `/assets/*`, `/media/*` | Static files. MP3s **must support `Range` requests**, which nginx does by default for static files. |

Any other path returns 404. The site has no SPA fallback beyond `/` and `/full`.

---

## 2. Server

| Item | Requirement |
| --- | --- |
| Provider / plan | Linode (Akamai) **Nanode 1 GB** (shared CPU) is plenty. |
| Image | **Ubuntu 24.04 LTS**. |
| Region | Closest to the main audience. Cloudflare caches media in front of it anyway. |
| Software | `nginx`, `rsync`, `ufw`, `unattended-upgrades`. No Node, Python or DB needed on the server. |
| Web root | `/var/www/timetobrown/site` (the contents of the repo's `site/` folder). |
| nginx config | `deploy/nginx/timetobrown.conf` in this repo. Install as `/etc/nginx/sites-available/timetobrown`. |

### 2.1 Provisioning steps

1. Create the Linode with Ubuntu 24.04 and an SSH key for root. Note its **IPv4** and **IPv6** addresses
   for DNS.
2. Basic hardening:
   - `apt update && apt full-upgrade -y`
   - `apt install -y nginx rsync ufw unattended-upgrades`
   - `dpkg-reconfigure -plow unattended-upgrades` (enable it)
   - Create a non-root sudo user for administration with SSH key login.
   - In `/etc/ssh/sshd_config`, set `PasswordAuthentication no` and `PermitRootLogin prohibit-password`
     (or `no` once the admin user is confirmed working). Then restart `ssh`.
   - Set the hostname, e.g. `ttb`, and the timezone (UTC is fine).
3. Deploy user, used by `deploy/deploy.sh` from the maintainer's machine:
   - `adduser --disabled-password --gecos "" deploy`
   - Add the maintainer's public key to `/home/deploy/.ssh/authorized_keys`. Ask the user for it.
   - `mkdir -p /var/www/timetobrown/site && chown -R deploy:www-data /var/www/timetobrown && chmod -R 755 /var/www/timetobrown`
   - The deploy user needs **no sudo**. It only writes to `/var/www/timetobrown/site`.
4. Firewall (ufw):
   - `ufw default deny incoming && ufw default allow outgoing`
   - `ufw allow OpenSSH`
   - Allow 80/443. Either:
     - **Recommended:** allow 80/443 **only from Cloudflare IP ranges**
       (<https://www.cloudflare.com/ips-v4>, <https://www.cloudflare.com/ips-v6>), via a small script
       that loops over the lists with `ufw allow from <cidr> to any port 80,443 proto tcp`.
       Re-run it occasionally, because the ranges rarely change.
     - **Or simpler:** `ufw allow 'Nginx Full'`.
   - `ufw enable`
5. TLS origin certificate (see §3.3). Put the files at:
   - `/etc/ssl/cloudflare/timetobrown.men.pem`: the certificate, mode 644
   - `/etc/ssl/cloudflare/timetobrown.men.key`: the private key, mode 600, owned by root
6. nginx:
   - `rm /etc/nginx/sites-enabled/default`
   - Copy `deploy/nginx/timetobrown.conf` to `/etc/nginx/sites-available/timetobrown`, then
     `ln -s /etc/nginx/sites-available/timetobrown /etc/nginx/sites-enabled/`
   - Optional: add `server_tokens off;` to the `http {}` block in `/etc/nginx/nginx.conf`.
   - Optional, to log real visitor IPs: add a `conf.d/cloudflare-realip.conf` with
     `set_real_ip_from <cidr>;` for each Cloudflare range plus `real_ip_header CF-Connecting-IP;`.
   - `nginx -t && systemctl reload nginx`
   - Notes on the config:
     - It targets nginx **1.24** (the Ubuntu 24.04 package) and uses `listen 443 ssl http2`.
       On nginx 1.25.1 or later this prints a deprecation warning only.
     - `add_header` lines are repeated per `location` on purpose, because nginx doesn't inherit them.
7. First deploy, from the maintainer's machine in the repo root:
   `TTB_HOST=deploy@<server-ip> deploy/deploy.sh`. This rsyncs `site/` to the web root.

---

## 3. Cloudflare

The domain `timetobrown.men` is registered with, or at least uses DNS on, Cloudflare.

### 3.1 DNS records

| Type | Name | Content | Proxy status | TTL |
| --- | --- | --- | --- | --- |
| A | `@` (timetobrown.men) | `<Linode IPv4>` | **Proxied** (orange cloud) | Auto |
| A | `www` | `<Linode IPv4>` | **Proxied** | Auto |
| AAAA | `@` | `<Linode IPv6>` | **Proxied** | Auto |
| AAAA | `www` | `<Linode IPv6>` | **Proxied** | Auto |

- No MX record is needed unless email is wanted. Optionally add the anti-spoofing records for a
  domain that sends no mail: TXT `@` `v=spf1 -all` and TXT `_dmarc` `v=DMARC1; p=reject;`.
- Optionally add a **CAA** record allowing only the CAs Cloudflare uses. Skip it if unsure.

### 3.2 SSL/TLS settings

- **SSL/TLS encryption mode: Full (strict).**
- Edge Certificates:
  - **Always Use HTTPS**: on
  - Minimum TLS version: 1.2
  - Automatic HTTPS Rewrites: on
  - HSTS: optional. Only enable it once everything is confirmed working; max-age 6 months, no preload.

### 3.3 Origin certificate

- SSL/TLS → Origin Server → **Create Certificate**. Use an RSA or ECC key generated by Cloudflare.
- Hostnames: `timetobrown.men`, `*.timetobrown.men`. Validity: 15 years.
- Save the certificate and key to the paths in §2.1 step 5. The key is shown only once.

### 3.4 Caching and speed

- Cloudflare caches `.mp3`, `.jpg`, `.js`, `.css` and `.svg` by default and respects the origin's
  `Cache-Control`:
  - `/`, `/full`, `/index.html` and `/library.json` are `no-cache`, so new songs appear immediately
    after a deploy.
  - `/assets/*` is cached for 1 hour.
  - `/media/*` is cached for 7 days.
- Do **not** turn on "Cache Everything" for HTML. `library.json` must stay fresh.
- **Rocket Loader: off.** It rewrites script loading and is not needed.
- Auto Minify, if offered: not needed. Brotli: on (default).
- If a song's files are ever replaced in place, purge `/media/<song-id>/*` in Cloudflare, or use
  "Purge Everything".

### 3.5 Optional

- Bot Fight Mode and similar settings are fine to leave on.
- Web Analytics (cookieless) can be enabled from the dashboard without code changes. If it is
  injected automatically, check that the CSP in the nginx config still allows it. Otherwise add
  `https://static.cloudflareinsights.com` to `script-src` and
  `https://cloudflareinsights.com` to `connect-src`.

---

## 4. Verification checklist

Run these after setup and record the results:

```bash
curl -sI https://www.timetobrown.men/ | head -n1                     # HTTP/2 200
curl -sI https://www.timetobrown.men/full | head -n1                 # HTTP/2 200 (same HTML)
curl -sI https://timetobrown.men/ | grep -i '^location'              # https://www.timetobrown.men/
curl -sI http://www.timetobrown.men/ | grep -i '^location'           # https://...
curl -s  https://www.timetobrown.men/library.json | head -c 200      # JSON
curl -sI https://www.timetobrown.men/library.json | grep -i cache-control   # no-cache
curl -s -o /dev/null -w '%{http_code}\n' -H 'Range: bytes=0-1023' \
     https://www.timetobrown.men/media/dn/dn.mp3                     # 206
curl -sI https://www.timetobrown.men/media/dn/lyrics.md | grep -i content-type  # text/markdown; charset=utf-8
curl -s -o /dev/null -w '%{http_code}\n' https://www.timetobrown.men/nope       # 404
```

Then check in a browser:

- The "TTB?" intro fades out.
- The track list shows and a song plays.
- Seeking works.
- `/full` additionally shows **a hundred little fuckers**.
- The download button saves an `.mp3`.
- On the server, `nginx -t` is clean and `systemctl is-enabled nginx` returns `enabled`.

---

## 5. Ongoing workflow (for reference)

1. The maintainer adds a song locally with `scripts/add_song.py`, which updates `site/library.json` and
   `site/media/`.
2. They commit, then deploy with `TTB_HOST=deploy@<ip> deploy/deploy.sh`. No server restart is needed.
3. Server upkeep is limited to unattended security upgrades. A Linode Backups subscription is optional,
   because the git repo plus the media folder can rebuild everything.

## 6. Information the hosting agent needs from the user

- Access to the Linode account, or the server's IP and root SSH access once created.
- Access to the Cloudflare account / zone for `timetobrown.men`.
- The maintainer's SSH public key for the `deploy` user.
- Whether port 80/443 should be locked to Cloudflare IPs (recommended) or left open.
