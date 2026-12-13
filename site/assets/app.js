/* TTB? — tiny static music player. No dependencies, no build step. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const audio = $("audio");
  const FULL_PATH = /^\/full\/?$/;
  // Which page this is. "/" and "/full" are the main page; any other "/<id>" is a
  // collection from library.json (e.g. /news). Unknown ids show a "nothing here" page.
  const RESERVED = new Set(["full", "assets", "media", "api", "stats"]);
  const route = (() => {
    const path = location.pathname.replace(/\/+$/, "");
    if (path === "" || path === "/index.html" || FULL_PATH.test(location.pathname)) return { kind: "main" };
    const m = path.match(/^\/([a-z0-9-]{1,80})$/);
    return m && !RESERVED.has(m[1]) ? { kind: "collection", id: m[1] } : { kind: "missing" };
  })();
  let collection = null;          // the collection object on a collection page
  const BONUS_TOGGLES = 10;       // shuffle toggles during one song that unlock /full
  let full = FULL_PATH.test(location.pathname); // also show "private" songs
  const SYNC_MODE = new URLSearchParams(location.search).has("sync");
  const USER_SCROLL_HOLD = 4000; // ms the lyrics stay where the user put them
  const LYRIC_START = 0.05, LYRIC_END = 0.95;   // unsynced scroll window, as fractions of the song
  const PLAY_THRESHOLD = 30;      // seconds listened (or half a short track) = one play
  const STATS_URL = "/api/plays.json";
  const STATS_REFRESH = 60000;    // ms between play-count refreshes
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
    loop: '<path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H19"/><path d="m16.5 4.5 2.5 2.5-2.5 2.5"/><path d="M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5"/><path d="m7.5 19.5-2.5-2.5 2.5-2.5"/>',
    loop1: '<path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H19"/><path d="m16.5 4.5 2.5 2.5-2.5 2.5"/><path d="M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H5"/><path d="m7.5 19.5-2.5-2.5 2.5-2.5"/><text x="12" y="14.6" text-anchor="middle">1</text>',
    vol: '<path class="fill" d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11"/>',
    mute: '<path class="fill" d="M4 9.5h3l4.5-4v13L7 14.5H4z"/><path d="m15.5 9.5 5 5M20.5 9.5l-5 5"/>',
    download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    down: '<path d="m6 9.5 6 6 6-6"/>',
    star: '<path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.3-4.8-2.5-4.8 2.5.9-5.3-3.9-3.8 5.4-.8z"/>',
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
  let library = null;      // library.json as loaded
  let songs = [];          // songs visible on this page, in library order
  let shuffleToggles = 0;  // shuffle presses during the current song
  // What the listener asked for, which is not the same as what the element is doing:
  // Android pauses media when the screen locks, and refuses a programmatic play() while
  // the page is backgrounded. Keeping the intent lets us resume on the way back.
  let wantPlay = false;
  let order = [];          // play order (indices into songs)
  let current = -1;        // index into songs
  let lyricLines = [];     // DOM nodes of lyric lines for the current song
  let syncMap = null;      // [{t, el}] sorted by time, or null
  let activeLine = -1;
  let lastUserScroll = -Infinity;
  let loadToken = 0;
  let shuffle = store.get("shuffle", false);
  // Loop mode: "all" (playlist wraps, default), "one" (repeat track), "off" (stop at the end).
  const LOOP_MODES = ["all", "one", "off"];
  let loopMode = LOOP_MODES.includes(store.get("loopMode")) ? store.get("loopMode") : "all";
  // Favourites live in this browser only. With the filter on, the page and the play order
  // hold just the starred songs.
  let favs = new Set([].concat(store.get("favs", [])));
  let favOnly = store.get("favOnly", false) === true;
  let syncMarks = [];      // sync-authoring mode: times for the lyric lines
  let outroMark = null;    // sync-authoring mode: time the singing stops (optional)

  // Play counting: `listened` accumulates real playback time in the current pass;
  // a pass ends when the track loads, loops, ends, or is restarted.
  let listened = 0, lastPos = 0, lastTick = 0, passCounted = false, selfSeek = false;
  // A pass started by -10s hitting the start: it is reported to the server like a
  // loop, but the visitor's displayed count waits until the track really ends/loops.
  let passDeferred = false;
  // Server play counts + this browser's plays the server hasn't published yet.
  let serverPlays = null;  // {id: n}, or null when the counter API isn't available
  let statsThrough = 0;    // server time (ms) the published counts include events up to
  let clockOffset = 0;     // server clock - local clock (ms), from the Date header
  // [{id, at, deferred?}] with `at` in server time. Deferred plays from a previous page
  // view are simply shown (the track they belonged to is no longer playing).
  let pendingPlays = store.get("pendingPlays", []).map(({ id, at }) => ({ id, at }));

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
    library = lib;
    site = lib.site || {};
    if (route.kind === "collection") {
      collection = (lib.collections || []).find((c) => c.id === route.id) || null;
    }
    const pageName = collection ? collection.title || collection.id : route.kind === "missing" || route.kind === "collection" ? "Not found" : "";
    document.title = pageName ? `${pageName} · ${site.title || "TTB?"}` : site.title || "TTB?";
    songs = visibleSongs();
    if (site.intro) document.querySelector("#intro span").innerHTML =
      esc(site.intro).replace(/\?$/, "<i>?</i>");
    renderList();
    applyToggles();
    setVolume(store.get("volume", 1), store.get("muted", false));
    openFromHash(false);
    hideIntro();
    loadStats();
    setInterval(() => { if (!document.hidden) loadStats(); }, STATS_REFRESH);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      loadStats();
      // Screen unlocked or tab foregrounded: if the listener had not paused, pick the
      // song up where the OS left it. This is what was missing on Android.
      if (wantPlay && audio.paused && current >= 0) playAudio();
    });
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

  const songTime = (s) => Date.parse(s.added) || 0;

  function visibleSongs() {
    const vis = (s) => s.visibility || "public";
    if (route.kind === "missing" || (route.kind === "collection" && !collection)) return [];
    if (collection) {
      // A collection lists its own songs (anything but hidden), in its own order.
      const byId = new Map((library.songs || []).map((s) => [s.id, s]));
      const members = (collection.songs || []).map((id) => byId.get(id)).filter((s) => s && vis(s) !== "hidden");
      if (collection.order === "newest") members.sort((a, b) => songTime(b) - songTime(a));
      if (collection.order === "oldest") members.sort((a, b) => songTime(a) - songTime(b));
      return members;
    }
    const list = (library.songs || []).filter((s) => vis(s) === "public" || (full && vis(s) === "private"));
    // Library order, but all public songs before any private ones.
    return [...list.filter((s) => vis(s) === "public"), ...list.filter((s) => vis(s) !== "public")];
  }

  // Easter egg: toggling shuffle 10 times during one song soft-redirects to /full.
  // The URL changes in place and playback carries on; nothing reloads.
  function unlockFull() {
    if (full || !library || route.kind !== "main") return;
    full = true;
    history.replaceState(history.state, "", "/full" + location.search + location.hash);
    const id = songs[current]?.id;
    songs = visibleSongs();
    current = id ? songs.findIndex((s) => s.id === id) : -1;
    rebuildOrder();
    renderList();
    markCurrentRow();
    toast("bonus tracks unlocked");
  }

  let toastTimer = 0;
  function toast(text) {
    const el = $("toast");
    el.textContent = text;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => { el.hidden = true; }, 400);
    }, 2600);
  }

  /* ----------------------------------------------------------------- list */
  // One source of truth for what the page shows, used by the renderer AND by the play
  // order: a song plays next to the one below it on screen, not next in the library.
  // "New" is a time window, not per-browser state: a song added in the last 72 hours is new
  // for everyone, and the New section mirrors it above the groups that still list it.
  const NEW_MS = 72 * 3600e3;
  const isNew = (s) => { const t = songTime(s); return !!t && Date.now() - t < NEW_MS; };
  const inQueue = (i) => !favOnly || favs.has(songs[i]?.id);

  function songGroups(everything = false) {
    // Date-ordered collections are grouped by day; the main page by release (when
    // releases are in use); other collections are a flat list in their own order.
    const byDay = collection && (collection.order === "newest" || collection.order === "oldest");
    const byRelease = !collection && songs.some((s) => s.release);
    const groups = [];
    songs.forEach((s, i) => {
      if (!everything && !inQueue(i)) return;
      // On /full, private songs get their own group after every public one.
      const key = byDay ? dayLabel(s.added)
        : !collection && s.visibility === "private" ? "Bonus"
        : byRelease ? (s.release || "Singles") : "";
      let g = groups.find((g) => g.key === key);
      if (!g) groups.push((g = { key, items: [] }));
      g.items.push(i);
    });
    // The New section mirrors the last 72 hours above the list without moving anything:
    // those songs stay in their own group below. Newest first. On /full the mirror picks
    // up bonus tracks too, because they are already in the visible list.
    if (!collection) {
      const fresh = songs
        .map((s, i) => i)
        .filter((i) => (everything || inQueue(i)) && isNew(songs[i]))
        .sort((a, b) => songTime(songs[b]) - songTime(songs[a]));
      if (fresh.length) groups.unshift({ key: "New", items: fresh, mirror: true });
    }
    return { groups, byDay };
  }

  // The order the page reads top to bottom, each song once: the New section's first
  // appearance wins, then the groups below.
  function displayOrder(everything = false) {
    const seen = new Set(), out = [];
    for (const { items } of songGroups(everything).groups)
      for (const i of items) if (!seen.has(i)) { seen.add(i); out.push(i); }
    return out;
  }

  function renderList() {
    const list = $("list");
    const shown = displayOrder().length;
    $("count").textContent = `${shown} track${shown === 1 ? "" : "s"}${full ? " · full" : ""}`;
    $("fav-filter").hidden = !songs.length;
    $("fav-filter").setAttribute("aria-pressed", favOnly);
    const head = collection ? `
      <header class="coll">
        <h1>${esc(collection.title || collection.id)}</h1>
        ${collection.description ? `<p>${esc(collection.description)}</p>` : ""}
      </header>` : "";
    if (!songs.length) {
      list.innerHTML = head + (route.kind === "main" || collection
        ? `<p class="empty">Nothing here yet.</p>`
        : `<p class="empty">Nothing here. <a href="/">Back to TTB?</a></p>`);
      return;
    }

    if (!shown) {
      list.innerHTML = head + `<p class="empty">No favourites here yet. Turn off Favourites, then tap a star.</p>`;
      return;
    }

    const { groups, byDay } = songGroups();

    // Numbers restart per release, but run on across the days of a dated collection.
    let n = 0;
    list.innerHTML = head + groups.map((g) => {
      if (!byDay) n = 0;
      return `
      ${g.key ? `<h2 class="release">${esc(g.key)}</h2>` : ""}
      <ol class="tracks">${g.items.map((i) => trackRow(songs[i], i, ++n, !g.mirror)).join("")}</ol>`;
    }).join("");

    renderPlays();
    list.querySelectorAll(".track").forEach((row) => {
      const i = Number(row.dataset.index);
      row.addEventListener("click", (e) => {
        if (e.target.closest(".t-dl")) { recordDownload(songs[i].id); return; }
        if (e.target.closest(".t-fav")) { toggleFav(songs[i].id); return; }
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

  function dayLabel(iso) {
    const t = Date.parse(iso);
    if (!t) return "Undated";
    const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diff = Math.round((day(new Date()) - day(new Date(t))) / 864e5);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    const d = new Date(t);
    return d.toLocaleDateString("en-GB", {
      weekday: "short", day: "numeric", month: "short",
      ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
    });
  }

  function trackRow(s, i, n, tag = true) {
    const art = s.thumb || s.cover;
    return `
      <li class="track" tabindex="0" data-index="${i}">
        <span class="t-num">${String(n).padStart(2, "0")}</span>
        ${art ? `<img class="t-art" src="${esc(url(art))}" alt="" loading="lazy" width="56" height="56">`
              : `<span class="t-art blank"></span>`}
        <div class="t-text">
          <div class="t-title">${esc(s.title)}${s.visibility === "private" ? '<span class="tag">bonus</span>' : ""}${tag && isNew(s) ? '<span class="tag new">new</span>' : ""}</div>
          ${subline(s) ? `<div class="t-sub">${esc(subline(s))}</div>` : ""}
        </div>
        <span class="t-dur">${s.duration ? fmt(s.duration) : ""}<span class="t-plays" data-id="${esc(s.id)}"></span></span>
        <button class="t-fav fav" type="button" data-id="${esc(s.id)}" aria-pressed="${favs.has(s.id)}"
           aria-label="Favourite ${esc(s.title)}" title="Favourite">${icon("star")}</button>
        <a class="t-dl" href="${esc(url(s.audio))}" download="${esc(downloadName(s))}" data-id="${esc(s.id)}"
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

  /* ----------------------------------------------------------- favourites */
  function syncFavButtons() {
    document.querySelectorAll(".t-fav").forEach((b) => b.setAttribute("aria-pressed", favs.has(b.dataset.id)));
    $("p-fav").setAttribute("aria-pressed", favs.has(songs[current]?.id));
  }

  function toggleFav(id) {
    if (!favs.delete(id)) favs.add(id);
    store.set("favs", [...favs]);
    if (favOnly) refreshQueue();
    syncFavButtons();
  }

  function refreshQueue() {
    rebuildOrder();
    renderList();
    markCurrentRow();
  }

  /* --------------------------------------------------------------- player */
  function rebuildOrder() {
    // Play in the order shown: Singles, then each release, then Bonus on /full.
    // The song that's playing stays in the order, so "next" carries on from where it is.
    const all = displayOrder(true).filter((i) => i === current || inQueue(i));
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
    if (play) playAudio();
  }

  function loadSong(i) {
    const s = songs[i];
    current = i;
    if (!order.includes(i)) rebuildOrder();
    else order = order.filter((n) => n === i || inQueue(n)); // drop a song kept only while it played
    audio.src = url(s.audio);
    audio.loop = loopMode === "one";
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
    syncFavButtons();
    resetPass(0);
    renderPlays();
    shuffleToggles = 0;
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
      // End of the playlist: loop-all starts the same order again (a shuffled order is kept,
      // so every song gets played once per round); loop-off stops.
      if (auto && loopMode === "off") { pauseAudio(); setTime(0); resetPass(0); syncSessionState(); return; }
      pos = 0;
    }
    if (pos < 0) pos = order.length - 1;
    const i = order[pos];
    if (i === undefined) return;
    const wasPlaying = auto || !audio.paused;
    loadSong(i);
    if (!$("player").hidden) history.replaceState({ ttb: true }, "", "#" + songs[i].id);
    if (wasPlaying) playAudio();
  }

  // Play with intent. A rejection is expected rather than exceptional on a locked
  // Android screen, so retry briefly and keep the intent: the visibility handler below
  // is the last line of defence when the retries are spent.
  function playAudio(attempt = 0) {
    wantPlay = true;
    audio.play().catch(() => {
      if (!wantPlay || attempt >= 3) return;
      setTimeout(() => { if (wantPlay) playAudio(attempt + 1); }, 700 * (attempt + 1));
    });
  }

  function pauseAudio() {
    wantPlay = false;
    audio.pause();
  }

  function togglePlay() {
    if (current < 0) { if (songs.length) openSong(order[0] ?? displayOrder()[0] ?? 0, { play: true }); return; }
    if (audio.paused) playAudio(); else pauseAudio();
  }

  const seekBy = (d) => {
    const dur = audio.duration || songs[current]?.duration || 0;
    const t = Math.min(Math.max(0, audio.currentTime + d), Math.max(0, dur - 0.1));
    const restarted = d < 0 && t === 0 && audio.currentTime > 0.5;
    setTime(t);
    if (restarted) { resetPass(0); passDeferred = true; } // counts as a loop for tracking
  };

  function applyToggles() {
    $("shuffle").setAttribute("aria-pressed", shuffle);
    const btn = $("loop");
    btn.setAttribute("aria-pressed", loopMode !== "off");
    btn.setAttribute("aria-label", { all: "Loop: all songs", one: "Loop: this song", off: "Loop: off" }[loopMode]);
    btn.title = btn.getAttribute("aria-label");
    setIcon(btn, loopMode === "one" ? "loop1" : "loop");
    audio.loop = loopMode === "one";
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
    syncSessionState();
  }

  // A finished track reports "pause" before the next one starts. Telling the OS we paused
  // there can make a mobile browser give up its background audio session, so the next song
  // goes silent. Report what the listener asked for until the playlist really stops.
  function syncSessionState() {
    if (!("mediaSession" in navigator)) return;
    const betweenTracks = audio.ended && wantPlay;
    navigator.mediaSession.playbackState = audio.paused && !betweenTracks ? "paused" : "playing";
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
      // `line` may be -1 (intro: nothing highlighted) or lyricLines.length (outro).
      // Those are explicit only; text and sequential matching stay within the lyrics.
      if (Number.isInteger(e.line) && (e.line === -1 || e.line === lyricLines.length)) {
        map.push({ t, el: null, line: e.line });
        continue;
      }
      let idx = -1;
      if (Number.isInteger(e.line)) idx = e.line;
      else if (e.text != null) {
        const want = norm(e.text);
        idx = texts.indexOf(want, cursor);
        if (idx < 0) idx = texts.indexOf(want);
      }
      if (idx < 0) idx = cursor;
      if (idx >= lyricLines.length) continue;
      map.push({ t, el: lyricLines[idx], line: idx });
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
    lyricLines = []; syncMap = null; activeLine = -1; syncMarks = []; outroMark = null;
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
      // Intro/outro entries have no element; only lyric lines get a click-to-seek time.
      if (syncMap) for (const { t, el } of syncMap) if (el) el.dataset.t = t;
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
      // Slot zero (nothing marked yet) sits at the top; each press lights the line it
      // just marked; the outro slot leaves the pane where it is.
      const idx = syncActiveLine();
      if (idx >= 0) return centreOf(lyricLines[idx], box);
      return syncMarks.length === 0 && outroMark == null ? 0 : box.scrollTop;
    }
    if (syncMap) {
      if (activeLine >= 0) {
        const e = syncMap[activeLine];
        // Intro/outro entries carry no element: leave the pane where it is.
        return e.el ? centreOf(e.el, box) : box.scrollTop;
      }
      const first = syncMap.find((e) => e.el);
      return first ? centreOf(first.el, box) - box.clientHeight * 0.15 : 0;
    }
    // Unsynced: hold at the top for the intro, reach the bottom before the outro, and
    // scroll evenly through the middle of the song (LYRIC_START..LYRIC_END).
    const dur = audio.duration || songs[current]?.duration || 0;
    if (!dur) return 0;
    const f = (audio.currentTime / dur - LYRIC_START) / (LYRIC_END - LYRIC_START);
    return max * Math.min(1, Math.max(0, f));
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
    const entry = i >= 0 ? syncMap[i] : null;
    const activeEl = entry ? entry.el : null;
    // A null element is the intro (-1) or the outro (lyricLines.length): it clears the
    // highlight, and its logical index still dims everything behind it.
    const activeIdx = entry ? (activeEl ? lyricLines.indexOf(activeEl) : entry.line) : -1;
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
  // Authoring slot: -1 before the first mark (line zero) and after the outro mark,
  // otherwise the lyric line the last press just stamped. This is the line that would
  // be highlighted in playback, so the authoring view matches the result.
  function syncActiveLine() {
    if (!SYNC_MODE || outroMark != null || !syncMarks.length) return -1;
    return syncMarks.length - 1;
  }
  function updateSyncBar() {
    $("sync-bar").hidden = !SYNC_MODE;
    if (!SYNC_MODE) return;
    const idx = syncActiveLine();
    $("sync-count").textContent =
      `${syncMarks.length}/${lyricLines.length}${outroMark != null ? " +outro" : ""}`;
    lyricLines.forEach((el, n) => el.classList.toggle("active", n === idx));
  }
  function syncMark() {
    const t = Math.round(audio.currentTime * 100) / 100;
    if (syncMarks.length < lyricLines.length) syncMarks.push(t);
    else if (outroMark == null) outroMark = t;      // one extra slot: musical outro
    else return;
    lastUserScroll = -Infinity;
    updateSyncBar();
  }
  function syncUndo() {
    if (outroMark != null) outroMark = null;
    else syncMarks.pop();
    updateSyncBar();
  }
  function syncSave() {
    const s = songs[current];
    if (!s) return;
    // Line zero at 0: a sync file exists, so nothing is highlighted until the first
    // lyric line is due. The outro entry (line = lyricLines.length) clears the last
    // line when the singing stops.
    const data = {
      version: 1,
      lines: [
        { time: 0, line: -1 },
        ...syncMarks.map((time, i) => ({ time, text: lyricLines[i].dataset.text })),
        ...(outroMark != null ? [{ time: outroMark, line: lyricLines.length }] : []),
      ],
    };
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${s.id}.sync.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ------------------------------------------------- play & download counts */
  // Seeks we make ourselves, so they aren't mistaken for the native loop wrap.
  function setTime(t) {
    if (Math.abs(audio.currentTime - t) > 0.01) selfSeek = true; // no-op seeks fire no "seeked"
    audio.currentTime = t;
  }

  function resetPass(pos) {
    listened = 0; passCounted = false; passDeferred = false; lastPos = pos || 0; lastTick = performance.now(); selfSeek = false;
    // Each pass announces itself. The fold credits a play as "verified" only when a
    // start for the same session and song arrived first, so a bare POST cannot vouch
    // for itself. The start costs one small uncached request per pass.
    const s = songs[current];
    if (s) beacon(`/api/play-start/${encodeURIComponent(s.id)}`);
  }

  // The track really finished or looped: show any deferred plays for it.
  function revealDeferred() {
    if (!pendingPlays.some((p) => p.deferred)) return;
    pendingPlays.forEach((p) => { delete p.deferred; });
    store.set("pendingPlays", pendingPlays);
    renderPlays();
  }

  // Phones can deliver "timeupdate" seconds apart once the screen is off, so any advance
  // no bigger than the real time since the last event counts as listening.
  function trackListening(dur) {
    if (current < 0) return;
    const t = audio.currentTime;
    const now = performance.now();
    const elapsed = (now - lastTick) / 1000;
    lastTick = now;
    if (!selfSeek && loopMode === "one" && dur && t < lastPos) {
      const tail = Math.max(0, dur - lastPos); // what was left of the pass that just ended
      if (tail + t <= elapsed + 3) {           // native loop wrapped: a new play pass
        listened += tail;
        countPass(dur);
        revealDeferred();
        resetPass(t);
        listened = t;
        countPass(dur);
        return;
      }
    }
    const d = t - lastPos;
    if (!selfSeek && d > 0 && d <= elapsed + 1) listened += d;
    lastPos = t;
    countPass(dur);
  }

  function countPass(dur) {
    if (!passCounted && dur && listened >= Math.min(PLAY_THRESHOLD, dur / 2)) {
      passCounted = true;
      recordPlay(songs[current].id, passDeferred);
    }
  }

  // An ordinary POST rather than sendBeacon: a beacon reports "queued" whether or not it
  // ever arrives, and some browsers and blockers drop them. The beacon is the fallback.
  function beacon(path) {
    const note = (how) => { debug.sent = `${path} (${how})`; };
    note("sending");
    fetch(path, { method: "POST", keepalive: true, cache: "no-store" })
      .then((r) => note(`server said ${r.status}`))
      .catch((err) => {
        const queued = navigator.sendBeacon && navigator.sendBeacon(path);
        note(`failed: ${err.message}; beacon ${queued ? "queued" : "refused"}`);
      });
  }

  // "?debug" shows what play counting sees, for phones where there's no console.
  const debug = { ticks: 0, gap: 0, sent: "nothing yet", stats: "not loaded" };
  function startDebug() {
    const box = document.createElement("pre");
    box.className = "debug";
    document.body.append(box);
    let last = performance.now();
    audio.addEventListener("timeupdate", () => {
      const now = performance.now();
      debug.ticks++;
      debug.gap = Math.max(debug.gap, (now - last) / 1000);
      last = now;
    });
    setInterval(() => {
      const id = songs[current]?.id;
      box.textContent = [
        `song ${id || "-"}  loop ${loopMode}  ${audio.paused ? "paused" : "playing"}`,
        `at ${audio.currentTime.toFixed(1)} / ${Number(audio.duration).toFixed(1)}`,
        `listened ${listened.toFixed(1)}  counted ${passCounted}  seeking ${selfSeek}`,
        `updates ${debug.ticks}  longest gap ${debug.gap.toFixed(1)}s`,
        `sent ${debug.sent}`,
        `server ${id ? serverPlays?.[id] ?? "-" : "-"}  mine pending ${pendingPlays.length}`,
        `stats ${debug.stats}  clock ${(clockOffset / 1000).toFixed(0)}s`,
      ].join("\n");
    }, 500);
  }

  function recordPlay(id, deferred = false) {
    const play = { id, at: Date.now() + clockOffset };
    if (deferred) play.deferred = true;
    pendingPlays.push(play);
    store.set("pendingPlays", pendingPlays);
    beacon(`/api/play/${encodeURIComponent(id)}`);
    renderPlays();
  }

  function recordDownload(id) { beacon(`/api/download/${encodeURIComponent(id)}`); }

  async function loadStats() {
    try {
      const res = await fetch(STATS_URL, { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      const date = Date.parse(res.headers.get("Date"));
      if (isFinite(date)) clockOffset = date - Date.now();
      serverPlays = data.plays || {};
      statsThrough = Number(data.generated) || 0;
      debug.stats = `ok, ${((Date.now() + clockOffset - statsThrough) / 1000).toFixed(0)}s old`;
      // Drop local plays the published counts already include.
      const now = Date.now() + clockOffset;
      // Deferred ones are kept even once published, so they can be subtracted until revealed.
      pendingPlays = pendingPlays.filter((p) => (p.deferred || p.at > statsThrough) && now - p.at < 3600e3);
      store.set("pendingPlays", pendingPlays);
    } catch (err) { debug.stats = `failed: ${err.message}`; /* keep whatever we had */ }
    renderPlays();
  }

  function playCount(id) {
    if (!serverPlays) return null;
    let n = serverPlays[id] || 0;
    for (const p of pendingPlays) {
      if (p.id !== id) continue;
      if (!p.deferred && p.at > statsThrough) n++;      // ours, not published yet
      else if (p.deferred && p.at <= statsThrough) n--; // published, but not shown to us yet
    }
    return Math.max(0, n);
  }

  const fmtPlays = (n) => n.toLocaleString("en");

  function renderPlays() {
    document.querySelectorAll(".t-plays").forEach((el) => {
      const n = playCount(el.dataset.id);
      el.textContent = n == null ? "" : `${fmtPlays(n)} play${n === 1 ? "" : "s"}`;
    });
    const box = $("p-plays");
    const n = current >= 0 ? playCount(songs[current].id) : null;
    box.hidden = n == null;
    if (n != null) {
      box.querySelector("b").textContent = fmtPlays(n);
      box.querySelector("small").textContent = n === 1 ? "play" : "plays";
      box.title = `${fmtPlays(n)} play${n === 1 ? "" : "s"}`;
    }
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
    on("play", () => playAudio());
    on("pause", () => pauseAudio());
    on("previoustrack", () => step(-1));
    on("nexttrack", () => step(1));
    on("seekbackward", (d) => seekBy(-(d.seekOffset || 10)));
    on("seekforward", (d) => seekBy(d.seekOffset || 10));
    on("seekto", (d) => setTime(d.seekTime));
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
    setTime(Number(seek.value));
    seeking = false;
    lastUserScroll = -Infinity; // re-align lyrics to the new position
  });

  audio.addEventListener("timeupdate", () => {
    const dur = audio.duration || songs[current]?.duration || 0;
    trackListening(dur);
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
  audio.addEventListener("ended", () => {
    revealDeferred();
    resetPass(audio.currentTime);
    if (loopMode !== "one") step(1, true);
  });
  audio.addEventListener("seeked", () => {
    activeLine = -1;
    if (selfSeek) { selfSeek = false; lastPos = audio.currentTime; }
  });

  $("play").addEventListener("click", togglePlay);
  $("mini-toggle").addEventListener("click", togglePlay);
  $("mini-open").addEventListener("click", () => current >= 0 && openSong(current, { from: $("mini") }));
  $("back").addEventListener("click", () => seekBy(-10));
  $("fwd").addEventListener("click", () => seekBy(10));
  $("prev").addEventListener("click", () => {
    if (audio.currentTime > 3) { setTime(0); resetPass(0); } else step(-1);
  });
  $("next").addEventListener("click", () => step(1));
  $("close").addEventListener("click", closePlayer);
  $("p-fav").addEventListener("click", () => current >= 0 && toggleFav(songs[current].id));
  $("fav-filter").addEventListener("click", () => {
    favOnly = !favOnly;
    store.set("favOnly", favOnly);
    refreshQueue();
  });
  $("p-download").addEventListener("click", () => current >= 0 && recordDownload(songs[current].id));
  $("shuffle").addEventListener("click", () => {
    shuffle = !shuffle; store.set("shuffle", shuffle); rebuildOrder(); applyToggles();
    if (route.kind === "main" && !full && current >= 0 && ++shuffleToggles >= BONUS_TOGGLES) unlockFull();
  });
  $("loop").addEventListener("click", () => {
    loopMode = LOOP_MODES[(LOOP_MODES.indexOf(loopMode) + 1) % LOOP_MODES.length];
    store.set("loopMode", loopMode);
    applyToggles();
  });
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
      setTime(Number(line.dataset.t));
      lastUserScroll = -Infinity;
      if (audio.paused) playAudio();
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

  addEventListener("popstate", () => {
    // Once unlocked, /full sticks for this visit, even when going back through history.
    if (full && !FULL_PATH.test(location.pathname)) {
      history.replaceState(history.state, "", "/full" + location.search + location.hash);
    }
    openFromHash(false);
  });
  addEventListener("resize", () => { if (!userIsScrolling()) snapLyrics(); });

  requestAnimationFrame(frame);
  if (new URLSearchParams(location.search).has("debug")) startDebug();
  init();
})();
