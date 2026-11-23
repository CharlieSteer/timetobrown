/* TTB? — tiny static music player. No dependencies, no build step. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const audio = $("audio");
  const FULL = /^\/full\/?$/.test(location.pathname);
  const SYNC_MODE = new URLSearchParams(location.search).has("sync");
  const USER_SCROLL_HOLD = 4000; // ms the lyrics stay where the user put them
  const introStart = performance.now();

  /* ---------------------------------------------------------------- icons */
  const ICONS = {
    play: '<path class="fill" d="M8 5.5v13a.8.8 0 0 0 1.2.7l10.4-6.5a.8.8 0 0 0 0-1.4L9.2 4.8A.8.8 0 0 0 8 5.5Z"/>',
    pause: '<rect class="fill" x="6.5" y="5" width="4" height="14" rx=".8"/><rect class="fill" x="13.5" y="5" width="4" height="14" rx=".8"/>',
    prev: '<path class="fill" d="M18 6.2v11.6a.7.7 0 0 1-1.1.6L9 12.6a.7.7 0 0 1 0-1.2l7.9-5.8a.7.7 0 0 1 1.1.6Z"/><path d="M6.5 6v12"/>',
    next: '<path class="fill" d="M6 6.2v11.6a.7.7 0 0 0 1.1.6l7.9-5.8a.7.7 0 0 0 0-1.2L7.1 5.6a.7.7 0 0 0-1.1.6Z"/><path d="M17.5 6v12"/>',
    back10: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.2 3.8v3.4h3.4"/><text x="12" y="14.6" text-anchor="middle">10</text>',
    fwd10: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.8 3.8v3.4h-3.4"/><text x="12" y="14.6" text-anchor="middle">10</text>',
    shuffle: '<path d="M3 7h3.5c2 0 3.2 1 4.3 2.6l2.4 4.8c1.1 1.6 2.3 2.6 4.3 2.6H21"/><path d="M3 17h3.5c1.4 0 2.4-.5 3.2-1.3M13.8 8.3C14.6 7.5 15.6 7 17 7h4"/><path d="m18.5 4.5 2.5 2.5-2.5 2.5M18.5 14.5l2.5 2.5-2.5 2.5"/>',
    loop: '<path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H19"/><path d="m16.5 4.5 2.5 2.5-2.5 2.5"/><path d="M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5"/><path d="m7.5 19.5-2.5-2.5 2.5-2.5"/><text x="12" y="14.6" text-anchor="middle">1</text>',
    vol: '<path class="fill" d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11"/>',
    mute: '<path class="fill" d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/>',
    download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    down: '<path d="m6 9.5 6 6 6-6"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  const setIcon = (el, name) => {
    if (el.dataset.current !== name) { el.innerHTML = icon(name); el.dataset.current = name; }
  };
  document.querySelectorAll("[data-icon]").forEach((el) => setIcon(el, el.dataset.icon));

  /* -------------------------------------------------------------- helpers */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (sec) => {
    if (!isFinite(sec) || sec < 0) return "0:00";
    sec = Math.floor(sec);
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  };
  const url = (p) => (p ? "/" + String(p).replace(/^\/+/, "") : "");
  const subline = (s) => [s.artist, s.subtitle].filter(Boolean).join(" — ");
  const store = {
    get(k, d) { try { const v = localStorage.getItem("ttb." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("ttb." + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };
  const downloadName = (s) => `${s.artist ? s.artist + " - " : ""}${s.title}.mp3`.replace(/[\\/:*?"<>|]+/g, "_");
  const setRange = (el, value, max) => {
    el.max = max || 0;
    el.value = value;
    el.style.setProperty("--p", max ? `${(value / max) * 100}%` : "0%");
  };

  /* ---------------------------------------------------------------- state */
  let site = {};
  let songs = [];          // songs visible on this page, in library order
  let order = [];          // play order (indices into songs)
  let current = -1;        // index into songs
  let lyricLines = [];     // DOM nodes of lyric lines for the current song
  let syncMap = null;      // [{t, el}] sorted by time, or null
  let activeLine = -1;
  let lastUserScroll = -Infinity;
  let loadToken = 0;
  let shuffle = store.get("shuffle", false);
  let loop = store.get("loop", false);
  let syncMarks = [];      // sync-authoring mode

  /* ----------------------------------------------------------------- load */
  async function init() {
    let lib;
    try {
      const res = await fetch("/library.json", { cache: "no-cache" });
      lib = await res.json();
    } catch (err) {
      $("list").innerHTML = `<p class="empty">Couldn't load the library.</p>`;
      hideIntro();
      return;
    }
    site = lib.site || {};
    songs = (lib.songs || []).filter((s) => {
      const v = s.visibility || "public";
      return v === "public" || (FULL && v === "private");
    });
    if (site.intro) document.querySelector("#intro span").innerHTML =
      esc(site.intro).replace(/\?$/, "<i>?</i>");
    renderList();
    applyToggles();
    setVolume(store.get("volume", 1), store.get("muted", false));
    openFromHash(false);
    hideIntro();
  }

  function hideIntro() {
    const intro = $("intro");
    const min = Number(site.introDuration ?? 1800);
    const wait = Math.max(0, min - (performance.now() - introStart));
    setTimeout(() => {
      intro.classList.add("out");
      intro.addEventListener("transitionend", () => intro.remove(), { once: true });
      setTimeout(() => intro.remove(), 1200);
    }, wait);
  }

  /* ----------------------------------------------------------------- list */
  function renderList() {
    const list = $("list");
    $("count").textContent = `${songs.length} track${songs.length === 1 ? "" : "s"}${FULL ? " · full" : ""}`;
    if (!songs.length) { list.innerHTML = `<p class="empty">Nothing here yet.</p>`; return; }

    // Group by release only when releases are in use; keep library order.
    const grouped = songs.some((s) => s.release);
    const groups = [];
    songs.forEach((s, i) => {
      const key = grouped ? (s.release || "Singles") : "";
      let g = groups.find((g) => g.key === key);
      if (!g) groups.push((g = { key, items: [] }));
      g.items.push(i);
    });

    list.innerHTML = groups.map((g) => `
      ${g.key ? `<h2 class="release">${esc(g.key)}</h2>` : ""}
      <ol class="tracks">${g.items.map((i, n) => trackRow(songs[i], i, n + 1)).join("")}</ol>
    `).join("");

    list.querySelectorAll(".track").forEach((row) => {
      const i = Number(row.dataset.index);
      row.addEventListener("click", (e) => {
        if (e.target.closest(".t-dl")) return;
        openSong(i, { play: true, from: row });
      });
      row.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === row) {
          e.preventDefault();
          openSong(i, { play: true, from: row });
        }
      });
    });
  }

  function trackRow(s, i, n) {
    const art = s.thumb || s.cover;
    return `
      <li class="track" tabindex="0" data-index="${i}">
        <span class="t-num">${String(n).padStart(2, "0")}</span>
        ${art ? `<img class="t-art" src="${esc(url(art))}" alt="" loading="lazy" width="56" height="56">`
              : `<span class="t-art blank"></span>`}
        <div class="t-text">
          <div class="t-title">${esc(s.title)}${s.visibility === "private" ? '<span class="tag">bonus</span>' : ""}</div>
          ${subline(s) ? `<div class="t-sub">${esc(subline(s))}</div>` : ""}
        </div>
        <span class="t-dur">${s.duration ? fmt(s.duration) : ""}</span>
        <a class="t-dl" href="${esc(url(s.audio))}" download="${esc(downloadName(s))}"
           aria-label="Download ${esc(s.title)}" title="Download MP3">${icon("download")}</a>
      </li>`;
  }

  function markCurrentRow() {
    document.querySelectorAll(".track").forEach((row) => {
      const on = Number(row.dataset.index) === current;
      row.classList.toggle("current", on);
      row.classList.toggle("paused", on && audio.paused);
      const num = row.querySelector(".t-num");
      const n = num.dataset.n || (num.dataset.n = num.textContent);
      num.innerHTML = on ? '<span class="bars"><i></i><i></i><i></i></span>' : n;
    });
  }

  /* --------------------------------------------------------------- player */
  function rebuildOrder() {
    const all = songs.map((_, i) => i);
    if (!shuffle) { order = all; return; }
    const rest = all.filter((i) => i !== current);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    order = current >= 0 ? [current, ...rest] : rest;
  }

  function openSong(i, { play = false, from = null, push = true } = {}) {
    const s = songs[i];
    if (!s) return;
    if (i !== current) loadSong(i);
    if (push && location.hash !== "#" + s.id) {
      history.pushState({ ttb: true }, "", "#" + s.id);
    }
    showPlayer(from);
    if (play) audio.play().catch(() => {});
  }

  function loadSong(i) {
    const s = songs[i];
    current = i;
    if (!order.includes(i)) rebuildOrder();
    audio.src = url(s.audio);
    audio.loop = loop;
    const token = ++loadToken;

    $("p-title").textContent = s.title;
    $("p-sub").textContent = subline(s);
    const art = $("p-art");
    art.classList.toggle("blank", !s.cover);
    art.src = s.cover ? url(s.cover) : "";
    art.alt = s.cover ? `${s.title} cover art` : "";
    const dl = $("p-download");
    dl.href = url(s.audio);
    dl.download = downloadName(s);

    setRange($("seek"), 0, s.duration || 0);
    $("t-cur").textContent = "0:00";
    $("t-dur").textContent = fmt(s.duration);

    $("mini-art").src = url(s.thumb || s.cover || "");
    $("mini-title").textContent = s.title;
    $("mini-artist").textContent = subline(s);
    $("mini").hidden = !$("player").hidden;
    document.title = `${s.title} · ${site.title || "TTB?"}`;

    loadLyrics(s, token);
    updateMediaSession(s);
    markCurrentRow();
  }

  function showPlayer(from) {
    const player = $("player");
    if (!player.hidden) return;
    player.hidden = false;
    $("mini").hidden = true;
    document.body.classList.add("locked");
    lastUserScroll = -Infinity;
    if (from && player.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const r = from.getBoundingClientRect();
      const W = innerWidth, H = innerHeight;
      player.animate([
        { clipPath: `inset(${r.top}px ${W - r.right}px ${H - r.bottom}px ${r.left}px)` },
        { clipPath: "inset(0 0 0 0)" },
      ], { duration: 420, easing: "cubic-bezier(0.2, 0.7, 0.1, 1)" });
      for (const el of player.querySelectorAll(".stage, .dock, .p-top")) {
        el.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }],
          { duration: 420, delay: 140, easing: "ease-out", fill: "backwards" });
      }
    }
    requestAnimationFrame(() => snapLyrics());
  }

  function hidePlayer() {
    const player = $("player");
    if (player.hidden) return;
    const done = () => {
      player.hidden = true;
      document.body.classList.remove("locked");
      $("mini").hidden = current < 0;
      document.querySelector(`.track[data-index="${current}"]`)?.focus({ preventScroll: true });
    };
    if (player.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      player.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(24px)" }],
        { duration: 220, easing: "ease-in" }).onfinish = done;
    } else done();
  }

  function closePlayer() {
    if (history.state && history.state.ttb) history.back();
    else { history.replaceState(null, "", location.pathname + location.search); hidePlayer(); }
  }

  function openFromHash(push) {
    const id = decodeURIComponent(location.hash.slice(1));
    const i = songs.findIndex((s) => s.id === id);
    if (i >= 0) openSong(i, { push });
    else hidePlayer();
  }

  function step(dir, auto = false) {
    if (!songs.length) return;
    if (!order.length) rebuildOrder();
    let pos = order.indexOf(current) + dir;
    if (pos >= order.length) {
      if (auto) { audio.pause(); audio.currentTime = 0; return; } // end of the list
      pos = 0;
    }
    if (pos < 0) pos = order.length - 1;
    const i = order[pos];
    const wasPlaying = auto || !audio.paused;
    loadSong(i);
    if (!$("player").hidden) history.replaceState({ ttb: true }, "", "#" + songs[i].id);
    if (wasPlaying) audio.play().catch(() => {});
  }

  function togglePlay() {
    if (current < 0) { if (songs.length) openSong(order[0] ?? 0, { play: true }); return; }
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
  }

  const seekBy = (d) => {
    const dur = audio.duration || songs[current]?.duration || 0;
    audio.currentTime = Math.min(Math.max(0, audio.currentTime + d), Math.max(0, dur - 0.1));
  };

  function applyToggles() {
    $("shuffle").setAttribute("aria-pressed", shuffle);
    $("loop").setAttribute("aria-pressed", loop);
    audio.loop = loop;
  }

  function setVolume(v, muted) {
    audio.volume = Math.min(1, Math.max(0, v));
    audio.muted = muted;
    setRange($("vol"), muted ? 0 : audio.volume, 1);
    setIcon($("mute"), muted || audio.volume === 0 ? "mute" : "vol");
  }

  function syncPlayButton() {
    const name = audio.paused ? "play" : "pause";
    setIcon($("play"), name);
    setIcon($("mini-toggle"), name);
    $("play").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
    $("mini-toggle").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
    markCurrentRow();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = audio.paused ? "paused" : "playing";
  }

  /* --------------------------------------------------------------- lyrics */
  function inlineMd(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?=$|[^\w*])/g, "$1<em>$2</em>");
  }

  function renderLyrics(md) {
    const out = [];
    let first = true;
    for (const raw of md.replace(/\r/g, "").split("\n")) {
      const line = raw.trim();
      if (!line) { if (out.length && out[out.length - 1] !== '<div class="l-gap"></div>') out.push('<div class="l-gap"></div>'); continue; }
      const h = line.match(/^#{1,6}\s+(.*)$/);
      if (h) {
        if (!(first && /^#\s/.test(line))) out.push(`<div class="l-head">${inlineMd(h[1])}</div>`);
      } else if (/^\[.*\]$/.test(line)) {
        out.push(`<div class="l-label">${esc(line.slice(1, -1))}</div>`);
      } else if (/^(-{3,}|\*{3,})$/.test(line)) {
        out.push('<div class="l-gap"></div>');
      } else {
        const text = line.replace(/^[-*>]\s+/, "").replace(/\s{2,}$/, "");
        out.push(`<p class="l-line" data-text="${esc(text)}">${inlineMd(text)}</p>`);
      }
      first = false;
    }
    while (out[0] === '<div class="l-gap"></div>') out.shift();
    return out.join("");
  }

  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function parseTime(t) {
    if (typeof t === "number") return t;
    const m = String(t).trim().match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$|^(\d+(?:\.\d+)?)$/);
    if (!m) return NaN;
    if (m[4] != null) return parseFloat(m[4]);
    return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + parseFloat(m[3]);
  }

  // Sync file: { "lines": [ { "time": 12.3, "text": "..." } | { "time": "1:02.5", "line": 4 } ] }
  // "line" = 0-based index among lyric lines; otherwise "text" is matched in order;
  // otherwise entries map to lyric lines sequentially.
  function buildSyncMap(data) {
    const entries = Array.isArray(data) ? data : data && data.lines;
    if (!Array.isArray(entries) || !lyricLines.length) return null;
    const texts = lyricLines.map((el) => norm(el.dataset.text));
    const map = [];
    let cursor = 0;
    for (const e of entries) {
      const t = parseTime(e.time ?? e.t);
      if (!isFinite(t)) continue;
      let idx = -1;
      if (Number.isInteger(e.line)) idx = e.line;
      else if (e.text != null) {
        const want = norm(e.text);
        idx = texts.indexOf(want, cursor);
        if (idx < 0) idx = texts.indexOf(want);
      }
      if (idx < 0) idx = cursor;
      if (idx >= lyricLines.length) continue;
      map.push({ t, el: lyricLines[idx] });
      cursor = idx + 1;
    }
    map.sort((a, b) => a.t - b.t);
    return map.length ? map : null;
  }

  async function loadLyrics(s, token) {
    const box = $("lyrics");
    box.classList.remove("synced");
    box.classList.toggle("sync-mode", SYNC_MODE);
    box.innerHTML = "";
    lyricLines = []; syncMap = null; activeLine = -1; syncMarks = [];
    updateSyncBar();
    if (!s.lyrics) { box.innerHTML = '<p class="l-none">No lyrics</p>'; return; }
    try {
      const [md, sync] = await Promise.all([
        fetch(url(s.lyrics)).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
        s.sync && !SYNC_MODE ? fetch(url(s.sync)).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null,
      ]);
      if (token !== loadToken) return;
      box.innerHTML = renderLyrics(md);
      lyricLines = [...box.querySelectorAll(".l-line")];
      syncMap = sync ? buildSyncMap(sync) : null;
      box.classList.toggle("synced", !!syncMap);
      if (syncMap) for (const { t, el } of syncMap) el.dataset.t = t;
      updateSyncBar();
      box.scrollTop = 0;
      snapLyrics();
    } catch {
      if (token === loadToken) box.innerHTML = '<p class="l-none">Lyrics unavailable</p>';
    }
  }

  function lyricsTarget() {
    const box = $("lyrics");
    const max = box.scrollHeight - box.clientHeight;
    if (max <= 0) return 0;
    if (SYNC_MODE && lyricLines.length) {
      const el = lyricLines[Math.min(syncMarks.length, lyricLines.length - 1)];
      return centreOf(el, box);
    }
    if (syncMap) {
      if (activeLine >= 0) return centreOf(syncMap[activeLine].el, box);
      return centreOf(syncMap[0].el, box) - box.clientHeight * 0.15;
    }
    // Unsynced: scroll proportionally through the whole text.
    const dur = audio.duration || songs[current]?.duration || 0;
    return dur ? max * Math.min(1, audio.currentTime / dur) : 0;
  }

  function centreOf(el, box) {
    return el.offsetTop - box.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
  }

  function updateActiveLine() {
    if (!syncMap) return;
    const t = audio.currentTime + 0.15;
    let i = activeLine;
    if (i < 0 || syncMap[i].t > t) i = -1;
    while (i + 1 < syncMap.length && syncMap[i + 1].t <= t) i++;
    if (i === activeLine) return;
    activeLine = i;
    const activeEl = i >= 0 ? syncMap[i].el : null;
    const activeIdx = activeEl ? lyricLines.indexOf(activeEl) : -1;
    lyricLines.forEach((el, n) => {
      el.classList.toggle("active", el === activeEl);
      el.classList.toggle("past", n < activeIdx);
    });
  }

  const userIsScrolling = () => performance.now() - lastUserScroll < USER_SCROLL_HOLD;

  function snapLyrics() {
    if ($("player").hidden) return;
    updateActiveLine();
    $("lyrics").scrollTop = lyricsTarget();
  }

  function frame() {
    requestAnimationFrame(frame);
    if ($("player").hidden || current < 0) return;
    updateActiveLine();
    if (userIsScrolling()) return;
    const box = $("lyrics");
    const target = lyricsTarget();
    const diff = target - box.scrollTop;
    if (Math.abs(diff) > 0.5) box.scrollTop += diff * 0.1;
  }

  /* ---------------------------------------------- lyric sync authoring */
  function updateSyncBar() {
    $("sync-bar").hidden = !SYNC_MODE;
    if (!SYNC_MODE) return;
    $("sync-count").textContent = `${syncMarks.length}/${lyricLines.length}`;
    lyricLines.forEach((el, n) => el.classList.toggle("sync-next", n === syncMarks.length));
  }
  function syncMark() {
    if (syncMarks.length >= lyricLines.length) return;
    syncMarks.push(Math.round(audio.currentTime * 100) / 100);
    lastUserScroll = -Infinity;
    updateSyncBar();
  }
  function syncUndo() { syncMarks.pop(); updateSyncBar(); }
  function syncSave() {
    const s = songs[current];
    if (!s) return;
    const data = { version: 1, lines: syncMarks.map((time, i) => ({ time, text: lyricLines[i].dataset.text })) };
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${s.id}.sync.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------------------------------------------------- media session */
  function updateMediaSession(s) {
    if (!("mediaSession" in navigator)) return;
    const artwork = [];
    if (s.thumb) artwork.push({ src: url(s.thumb), sizes: "320x320", type: "image/jpeg" });
    if (s.cover) artwork.push({ src: url(s.cover), sizes: "1200x1200", type: "image/jpeg" });
    navigator.mediaSession.metadata = new MediaMetadata({
      title: s.title, artist: subline(s), album: s.release || site.title || "TTB?", artwork,
    });
  }
  if ("mediaSession" in navigator) {
    const ms = navigator.mediaSession;
    const on = (a, f) => { try { ms.setActionHandler(a, f); } catch { /* unsupported */ } };
    on("play", () => audio.play());
    on("pause", () => audio.pause());
    on("previoustrack", () => step(-1));
    on("nexttrack", () => step(1));
    on("seekbackward", (d) => seekBy(-(d.seekOffset || 10)));
    on("seekforward", (d) => seekBy(d.seekOffset || 10));
    on("seekto", (d) => { audio.currentTime = d.seekTime; });
  }

  /* --------------------------------------------------------------- events */
  let seeking = false;
  const seek = $("seek");
  seek.addEventListener("input", () => {
    seeking = true;
    setRange(seek, Number(seek.value), Number(seek.max));
    $("t-cur").textContent = fmt(Number(seek.value));
  });
  seek.addEventListener("change", () => {
    audio.currentTime = Number(seek.value);
    seeking = false;
    lastUserScroll = -Infinity; // re-align lyrics to the new position
  });

  audio.addEventListener("timeupdate", () => {
    const dur = audio.duration || songs[current]?.duration || 0;
    if (!seeking) {
      setRange(seek, audio.currentTime, dur);
      $("t-cur").textContent = fmt(audio.currentTime);
    }
    $("mini-bar").style.width = dur ? `${(audio.currentTime / dur) * 100}%` : "0";
    if ("mediaSession" in navigator && dur && navigator.mediaSession.setPositionState) {
      try { navigator.mediaSession.setPositionState({ duration: dur, position: Math.min(audio.currentTime, dur), playbackRate: 1 }); } catch { /* ignore */ }
    }
  });
  audio.addEventListener("loadedmetadata", () => {
    if (isFinite(audio.duration)) {
      $("t-dur").textContent = fmt(audio.duration);
      setRange(seek, audio.currentTime, audio.duration);
    }
  });
  audio.addEventListener("play", syncPlayButton);
  audio.addEventListener("pause", syncPlayButton);
  audio.addEventListener("ended", () => { if (!loop) step(1, true); });
  audio.addEventListener("seeked", () => { activeLine = -1; });

  $("play").addEventListener("click", togglePlay);
  $("mini-toggle").addEventListener("click", togglePlay);
  $("mini-open").addEventListener("click", () => current >= 0 && openSong(current, { from: $("mini") }));
  $("back").addEventListener("click", () => seekBy(-10));
  $("fwd").addEventListener("click", () => seekBy(10));
  $("prev").addEventListener("click", () => (audio.currentTime > 3 ? (audio.currentTime = 0) : step(-1)));
  $("next").addEventListener("click", () => step(1));
  $("close").addEventListener("click", closePlayer);
  $("shuffle").addEventListener("click", () => {
    shuffle = !shuffle; store.set("shuffle", shuffle); rebuildOrder(); applyToggles();
  });
  $("loop").addEventListener("click", () => { loop = !loop; store.set("loop", loop); applyToggles(); });
  $("vol").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    setVolume(v, false); store.set("volume", v); store.set("muted", false);
  });
  $("mute").addEventListener("click", () => {
    const muted = !(audio.muted || audio.volume === 0);
    if (!muted && audio.volume === 0) audio.volume = 1;
    setVolume(audio.volume, muted); store.set("muted", muted); store.set("volume", audio.volume);
  });

  // Lyrics: detect real user scrolling (not our own programmatic scrolling).
  const lyricsBox = $("lyrics");
  const userScrolled = () => { lastUserScroll = performance.now(); };
  ["wheel", "touchmove", "pointerdown"].forEach((ev) => lyricsBox.addEventListener(ev, userScrolled, { passive: true }));
  lyricsBox.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) { e.stopPropagation(); userScrolled(); }
  });
  lyricsBox.addEventListener("click", (e) => {
    const line = e.target.closest(".l-line");
    if (line && line.dataset.t && !SYNC_MODE) {
      audio.currentTime = Number(line.dataset.t);
      lastUserScroll = -Infinity;
      if (audio.paused) audio.play().catch(() => {});
    }
  });

  $("sync-mark").addEventListener("click", syncMark);
  $("sync-save").addEventListener("click", syncSave);

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches("input[type=text], textarea")) return;
    const playerOpen = !$("player").hidden;
    if (SYNC_MODE && playerOpen && e.key === "Enter") { e.preventDefault(); syncMark(); return; }
    if (SYNC_MODE && playerOpen && e.key === "Backspace") { e.preventDefault(); syncUndo(); return; }
    if (e.key === " " && !e.target.matches("button, a, .track")) { e.preventDefault(); togglePlay(); }
    else if (e.key === "Escape" && playerOpen) closePlayer();
    else if (e.key === "ArrowLeft" && !e.target.matches("input")) { e.preventDefault(); seekBy(-10); }
    else if (e.key === "ArrowRight" && !e.target.matches("input")) { e.preventDefault(); seekBy(10); }
  });

  addEventListener("popstate", () => openFromHash(false));
  addEventListener("resize", () => { if (!userIsScrolling()) snapLyrics(); });

  requestAnimationFrame(frame);
  init();
})();
