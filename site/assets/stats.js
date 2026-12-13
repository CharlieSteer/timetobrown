(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // The deployed policy is style-src 'self', which blocks inline style attributes. Numbers
  // travel in data-* and become CSS custom properties through the CSSOM, which CSP allows.
  const VAR_KEYS = ["w", "v", "i", "x", "y", "o", "h"];
  function applyVars(root, sel) {
    root.querySelectorAll(sel).forEach((n) => {
      for (const k of VAR_KEYS) if (n.dataset[k] != null) n.style.setProperty("--" + k, n.dataset[k]);
    });
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const NS = "http://www.w3.org/2000/svg";
  const DAY = 86400000;
  const fmtN = (n) => Math.round(n).toLocaleString("en-GB");
  const dayDate = (d) => new Date(d * DAY);
  // Every date and time on this page is Melbourne time (AEDT in summer, AEST in winter),
  // whatever the viewer's own clock says. A "day number" is the Melbourne calendar date
  // counted as days since 1970-01-01, so dayDate() below shows it with timeZone UTC.
  const TZ = "Australia/Melbourne";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", weekday: "short" });
  const memo = new Map();
  const melb = (ms) => {
    if (memo.has(ms)) return memo.get(ms);
    const o = {};
    for (const p of parts.formatToParts(new Date(ms))) o[p.type] = p.value;
    const r = { day: Date.UTC(o.year, o.month - 1, o.day) / 86400000, hour: Number(o.hour), weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(o.weekday.slice(0, 3)) };
    memo.set(ms, r);
    return r;
  };
  const dayLabel = (d, long) => dayDate(d).toLocaleDateString("en-GB", { weekday: long ? "short" : undefined, day: "numeric", month: "short", timeZone: "UTC" });
  const niceMax = (v) => { v = Math.max(v, 1); const p = 10 ** Math.floor(Math.log10(v)); return ([1, 2, 5, 10].find((k) => k * p >= v)) * p; };

  let stats, library, songs, byId;

  async function load() {
    try {
      const [s, l] = await Promise.all([
        fetch("/api/stats.json", { cache: "no-cache" }).then((r) => { if (!r.ok) throw 0; return r.json(); }),
        fetch("/library.json", { cache: "no-cache" }).then((r) => r.json()),
      ]);
      stats = s; library = l;
    } catch {
      $("main").innerHTML = `<p class="empty">The stats aren't available yet. They appear once the server has folded its first plays.</p>`;
      return;
    }
    songs = (library.songs || []).filter((x) => (x.visibility || "public") !== "hidden");
    byId = new Map(songs.map((x) => [x.id, x]));
    const total = Object.values(stats.plays || {}).reduce((a, b) => a + b, 0);
    if (!total) {
      $("main").innerHTML = `<p class="empty">No plays recorded yet. Play a song for 30 seconds and check back in a minute.</p>`;
      return;
    }
    build(total);
  }

  /* ---------------------------------------------------------------- data */
  function dailySeries() {
    const plays = new Map();
    for (const h of Object.values(stats.hourly || {})) {
      for (const [hr, n] of Object.entries(h)) {
        const d = melb(Number(hr) * 3600000).day;
        plays.set(d, (plays.get(d) || 0) + n);
      }
    }
    const first = Math.min(...plays.keys());
    const last = melb(stats.generated).day;
    const out = [];
    for (let d = first; d <= last; d++) out.push({ d, plays: plays.get(d) || 0, listeners: (stats.listenersByDay || {})[d] || 0 });
    return out;
  }

  /* --------------------------------------------------------------- build */
  function build(total) {
    const sessions = Object.values(stats.sessionSizes || {}).reduce((a, b) => a + b, 0);
    const begun = Object.values(stats.begun || {}).reduce((a, b) => a + b, 0);
    const inWindow = Object.values(stats.playsSince || {}).reduce((a, b) => a + b, 0);
    // Plays from before starts were recorded cannot have a denominator. Each one already
    // proves a full listen, so it is counted on both sides: one listen announced, one
    // reached 30 seconds. Skips stay in the denominator, replays are capped at 100%.
    const tracked = begun + Math.max(0, total - inWindow);
    const kept = tracked ? Math.min(1, total / tracked) : null;
    const sinceLabel = stats.since ? new Date(stats.since).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }) : "";
    // Plays the sessions account for: most of the log predates session ids, so this is
    // what an average visit really is.
    const inSessions = Number(stats.sessionPlays || 0) || total;
    const series = dailySeries();
    const named = (id) => (byId.get(id) || { title: id }).title;

    $("updated").textContent = "Updated " + new Date(stats.generated).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: TZ, timeZoneName: "short" });

    $("main").innerHTML = `
      <section class="hero hero-first" aria-labelledby="h-hero">
        <div class="hero-top">
          <div class="big"><span id="total" aria-label="${total} plays">0</span><small id="h-hero">plays since ${esc(dayLabel(series[0].d))}</small></div>
          <div class="facts">
            ${sessions ? `<div class="fact"><b data-count="${sessions}">0</b><span>listeners</span></div>
            <div class="fact"><b data-count="${(inSessions / sessions).toFixed(1)}" data-dp="1">0</b><span>plays each</span></div>` : ""}
            ${kept != null ? `<div class="fact"><b data-count="${Math.round(kept * 100)}" data-suffix="%">0</b><span>estimated full listens</span></div>` : ""}
          </div>
        </div>
        <div class="chart-bar">
          <div class="legend"><span><i></i>Plays a day</span><span><i class="dash"></i>Listeners a day</span></div>
          <div class="seg" id="range" role="group" aria-label="Time range"></div>
        </div>
        <div class="plot" id="hero-plot"></div>
        <p class="note">A listener is one browser in one day. A play is 30 seconds of listening, or half the song if it's shorter. All times are Melbourne time.${sinceLabel ? ` The full-listen rate divides every play by the listens that announced themselves: skips lower it, and plays from before ${sinceLabel} — when nothing recorded a start — count as listens that were fully played.` : ""}</p>
      </section>

      <section aria-labelledby="h-songs">
        <h2 id="h-songs">Songs</h2>
        <p class="lede">Every song, most played first. The percentage is how many announced listens reached 30 seconds — eliminating early-song skips and preventing rewinds from being recounted.</p>
        <ol class="rows reveal" id="songs"></ol>
      </section>

      <section aria-labelledby="h-when">
        <h2 id="h-when">When people listen</h2>
        <p class="lede">Plays by day of the week and hour, in Melbourne time. Brighter is busier.</p>
        <div class="heat reveal" id="heat"></div>
        <h3 class="tops-h">Busiest times</h3>
        <ol class="tops" id="tops"></ol>
      </section>

      <section aria-labelledby="h-path">
        <h2 id="h-path">How people listen</h2>
        <p class="lede">Once someone presses play, where do they go?</p>
        <div class="cols">
          <div class="reveal"><h3>Songs in a visit</h3><p class="lede">How many songs a listener plays in one day.</p><div id="hist"></div></div>
          <div class="reveal"><h3>The first song</h3><p class="lede">What listeners play first.</p><div class="brows" id="first"></div></div>
          <div class="reveal"><h3>What comes next</h3><p class="lede">The most common song-to-song moves.</p><div class="brows" id="next"></div></div>
        </div>
      </section>

      <section aria-labelledby="h-new" id="new-sec" hidden>
        <h2 id="h-new">New songs, first days</h2>
        <p class="lede">Total plays since each song was added, hour by hour. The newest is the bright line.</p>
        <div class="plot reveal" id="new-plot"></div>
      </section>

      <section aria-labelledby="h-live">
        <h2 id="h-live">Just played</h2>
        <p class="lede">The last 50 plays, newest first. The list refreshes every minute; the clock beside each play counts up in your browser.</p>
        <ol class="log reveal" id="live-log"><li class="empty tight">Loading the log…</li></ol>
      </section>`;

    countUps(total);
    setupRange(series);
    renderSongs(named);
    renderHeat();
    renderPath(named);
    renderNew();
    startLive();
    observe();
  }

  /* ------------------------------------------------------------ count up */
  function countUps(total) {
    const set = (el, v) => {
      const dp = Number(el.dataset.dp || 0);
      el.textContent = (dp ? v.toFixed(dp) : fmtN(v)) + (el.dataset.suffix || "");
    };
    const items = [[$("total"), total], ...[...document.querySelectorAll("[data-count]")].map((el) => [el, Number(el.dataset.count)])];
    if (reduced) { items.forEach(([el, v]) => set(el, v)); return; }
    const t0 = performance.now(), dur = 1700;
    (function tick(now) {
      const k = Math.max(0, Math.min(1, (now - t0) / dur)), e = 1 - Math.pow(1 - k, 4);
      items.forEach(([el, v]) => set(el, v * e));
      if (k < 1) requestAnimationFrame(tick); else items.forEach(([el, v]) => set(el, v));
    })(t0);
  }

  /* ----------------------------------------------------------- svg helpers */
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  };
  // Smooth path through points that never dips below the baseline or overshoots a peak.
  function smooth(pts) {
    if (pts.length < 3) return pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join("");
    const m = [];
    for (let i = 0; i < pts.length; i++) {
      if (i === 0 || i === pts.length - 1) { m.push(0); continue; }
      const a = (pts[i][1] - pts[i - 1][1]) / (pts[i][0] - pts[i - 1][0]);
      const b = (pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]);
      m.push(a * b <= 0 ? 0 : (2 * a * b) / (a + b));
    }
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = (pts[i + 1][0] - pts[i][0]) / 3;
      d += `C${pts[i][0] + dx} ${pts[i][1] + m[i] * dx} ${pts[i + 1][0] - dx} ${pts[i + 1][1] - m[i + 1] * dx} ${pts[i + 1][0]} ${pts[i + 1][1]}`;
    }
    return d;
  }

  const tip = (host) => {
    const t = document.createElement("div");
    t.className = "tip";
    host.appendChild(t);
    return t;
  };
  function placeTip(t, host, x, y, html) {
    t.innerHTML = html;
    t.classList.add("on");
    const w = t.offsetWidth;
    t.style.transform = `translate(${Math.max(0, Math.min(host.clientWidth - w, x - w / 2))}px, ${Math.max(0, y - t.offsetHeight - 12)}px)`;
  }

  /* ----------------------------------------------------------- hero chart */
  function setupRange(series) {
    const opts = [];
    if (series.length > 14) opts.push(["14 days", 14]);
    if (series.length > 30) opts.push(["30 days", 30]);
    opts.push(["All", series.length]);
    let sel = series.length > 14 ? 14 : series.length;
    if (opts.length === 1) sel = series.length;
    const box = $("range");
    const draw = (animate) => {
      box.innerHTML = opts.map(([l, n]) => `<button type="button" data-n="${n}" aria-pressed="${n === sel}">${l}</button>`).join("");
      heroChart(series.slice(-sel), animate);
    };
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      sel = Number(b.dataset.n);
      draw(true);
    });
    let w = $("hero-plot").clientWidth;
    new ResizeObserver(() => { if (Math.abs($("hero-plot").clientWidth - w) > 1) { w = $("hero-plot").clientWidth; heroChart(series.slice(-sel), false); } }).observe($("hero-plot"));
    draw(true);
  }

  function heroChart(data, animate) {
    const host = $("hero-plot");
    host.innerHTML = "";
    const W = host.clientWidth || 800, H = W < 520 ? 240 : 340;
    const m = { l: 40, r: 10, t: 14, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const top = niceMax(Math.max(...data.map((d) => Math.max(d.plays, d.listeners))) * 1.05);
    const X = (i) => m.l + (data.length < 2 ? iw / 2 : (i / (data.length - 1)) * iw);
    const Y = (v) => m.t + ih - (v / top) * ih;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Plays and listeners per day. ${data.length} days, peak ${Math.max(...data.map((d) => d.plays))} plays.` }, host);
    const defs = el("defs", {}, svg);
    const grad = el("linearGradient", { id: "fade", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el("stop", { offset: 0, "stop-color": "#fff", "stop-opacity": 0.28 }, grad);
    el("stop", { offset: 1, "stop-color": "#fff", "stop-opacity": 0 }, grad);
    const clip = el("clipPath", { id: "reveal" }, defs);
    const rect = el("rect", { x: 0, y: 0, width: animate && !reduced ? 0 : W, height: H + 4 }, clip);

    const grid = el("g", { class: "grid axis" }, svg);
    for (let i = 0; i <= 4; i++) {
      const v = (top / 4) * i, y = Y(v);
      el("line", { x1: m.l, x2: W - m.r, y1: y, y2: y }, grid);
      el("text", { x: m.l - 8, y: y + 4, "text-anchor": "end" }, grid).textContent = fmtN(v);
    }
    const step = Math.max(1, Math.ceil(data.length / (W < 520 ? 4 : 8)));
    data.forEach((d, i) => {
      if ((data.length - 1 - i) % step) return;
      el("text", { x: X(i), y: H - 6, "text-anchor": i === 0 ? "start" : i === data.length - 1 ? "end" : "middle" }, grid).textContent = dayLabel(d.d);
    });

    const g = el("g", { "clip-path": "url(#reveal)" }, svg);
    const pts = (k) => data.map((d, i) => [Math.round(X(i) * 10) / 10, Math.round(Y(d[k]) * 10) / 10]);
    const pp = pts("plays");
    el("path", { class: "area-main", d: smooth(pp) + `L${X(data.length - 1)} ${Y(0)}L${X(0)} ${Y(0)}Z` }, g);
    el("path", { class: "line-sub", d: smooth(pts("listeners")) }, g);
    el("path", { class: "line-main", d: smooth(pp) }, g);

    const cur = el("g", { class: "cursor", opacity: 0 }, svg);
    const cl = el("line", { y1: m.t, y2: m.t + ih }, cur), cd = el("circle", { r: 5 }, cur);
    const t = tip(host);
    const over = el("rect", { x: m.l, y: 0, width: iw, height: H, fill: "transparent", stroke: "none" }, svg);
    const move = (e) => {
      const r = svg.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - m.l) / iw) * (data.length - 1))));
      const d = data[i];
      cl.setAttribute("x1", X(i)); cl.setAttribute("x2", X(i));
      cd.setAttribute("cx", X(i)); cd.setAttribute("cy", Y(d.plays));
      cur.setAttribute("opacity", 1);
      placeTip(t, host, (X(i) / W) * r.width, (Y(d.plays) / H) * r.height, `<b>${dayLabel(d.d, true)}</b><br>${fmtN(d.plays)} plays<br>${fmtN(d.listeners)} listeners`);
    };
    over.addEventListener("pointermove", move);
    over.addEventListener("pointerdown", move);
    over.addEventListener("pointerleave", () => { cur.setAttribute("opacity", 0); t.classList.remove("on"); });

    if (animate && !reduced) {
      const t0 = performance.now(), dur = 1900;
      (function tick(now) {
        const k = Math.max(0, Math.min(1, (now - t0) / dur));
        rect.setAttribute("width", W * (1 - Math.pow(1 - k, 3)));
        if (k < 1) requestAnimationFrame(tick);
      })(t0);
    }
  }

  /* ---------------------------------------------------------------- songs */
  function bar(w, i) {
    return `<div class="track-bar"><div class="bar-all" data-w="${w}%" data-i="${i}"></div></div>`;
  }
  function renderSongs(named) {
    const plays = stats.plays || {}, passed = stats.playsSince || {}, begun = stats.begun || {};
    const list = songs.map((s) => ({ s, p: plays[s.id] || 0, ps: passed[s.id] || 0, b: begun[s.id] || 0 })).sort((a, b) => b.p - a.p);
    const max = Math.max(...list.map((x) => x.p), 1);
    $("songs").innerHTML = list.map((x, i) => {
      const art = x.s.thumb || x.s.cover;
      const tracked = x.b + Math.max(0, x.p - x.ps);
      const kept = tracked ? Math.min(100, Math.round((x.p / tracked) * 100)) : null;
      return `<li class="srow">
        <span class="n">${String(i + 1).padStart(2, "0")}</span>
        ${art ? `<img src="/${esc(art)}" alt="" width="56" height="56" loading="lazy">` : `<span class="blank"></span>`}
        <div><div class="t">${esc(x.s.title)}</div>
          <div class="s">${kept != null ? `${kept}% estimated full listens` : "No starts recorded"}</div>
          ${bar((x.p / max) * 100, i)}</div>
        <span class="v">${fmtN(x.p)}</span></li>`;
    }).join("");
    applyVars($("songs"), ".bar-all");
  }

  /* -------------------------------------------------------------- heatmap */
  function renderHeat() {
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const h of Object.values(stats.hourly || {})) {
      for (const [hr, n] of Object.entries(h)) {
        const m = melb(Number(hr) * 3600000);
        grid[m.weekday][m.hour] += n;
      }
    }
    const max = Math.max(...grid.flat(), 1);
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const hours = (x) => (x === 0 ? "12am" : x === 12 ? "noon" : x < 12 ? x + "am" : x - 12 + "pm");
    let html = `<span></span>` + Array.from({ length: 24 }, (_, x) => `<span class="h">${x % 6 === 0 ? hours(x) : ""}</span>`).join("");
    grid.forEach((row, y) => {
      html += `<span class="d">${days[y]}</span>` + row.map((n, x) =>
        `<span class="c ${n ? "" : "zero"}" data-x="${x}" data-y="${y}" data-o="${n ? (0.14 + 0.86 * Math.sqrt(n / max)).toFixed(3) : 1}" data-tip="${days[y]} ${hours(x)}: ${n} plays"></span>`).join("");
    });
    // The five busiest day/hour cells. Cells that tie share a rank and are listed together.
    const full = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const byCount = new Map();
    grid.forEach((row, y) => row.forEach((n, x) => {
      if (!n) return;
      const when = `${full[y]} ${hours(x)}`;
      byCount.set(n, [...(byCount.get(n) || []), when]);
    }));
    $("tops").innerHTML = [...byCount.entries()]
      .sort((a, b) => b[0] - a[0]).slice(0, 5)
      .map(([n, when], i) => {
        const joined = when.length < 3 ? when.join(" & ") : `${when.slice(0, -1).join(", ")} & ${when.at(-1)}`;
        return `<li><span class="r">#${i + 1}:</span> <span class="n">${fmtN(n)} play${n === 1 ? "" : "s"}</span><span class="w"> — ${esc(joined)}</span></li>`;
      }).join("") || `<li class="empty tight">No plays yet.</li>`;

    const host = $("heat");
    host.innerHTML = html;
    applyVars(host, ".c");
    host.style.position = "relative";
    const t = tip(host);
    host.addEventListener("pointermove", (e) => {
      const c = e.target.closest(".c");
      if (!c) { t.classList.remove("on"); return; }
      const hr = host.getBoundingClientRect(), cr = c.getBoundingClientRect();
      placeTip(t, host, cr.left - hr.left + cr.width / 2, cr.top - hr.top, esc(c.dataset.tip));
    });
    host.addEventListener("pointerleave", () => t.classList.remove("on"));
  }

  /* ------------------------------------------------------------- journeys */
  function brows(rows, max) {
    return rows.map((r, i) => `<div class="brow"><span class="l">${r.l}</span><span class="v">${fmtN(r.n)}</span>
      <div class="track-bar"><div class="bar-all" data-w="${(r.n / max) * 100}%" data-i="${i}"></div></div></div>`).join("")
      || `<p class="empty tight">Nothing yet.</p>`;
  }
  function renderPath(named) {
    const sizes = stats.sessionSizes || {};
    const counts = Array.from({ length: 10 }, (_, i) => sizes[i + 1] || 0);
    const max = Math.max(...counts, 1);
    $("hist").innerHTML = `<div class="hist">${counts.map((n, i) => `<div data-h="${(n / max) * 100}%" data-i="${i}" title="${n} listeners"><span>${n || ""}</span></div>`).join("")}</div>
      <div class="hist-x">${counts.map((_, i) => `<span>${i === 9 ? "10+" : i + 1}</span>`).join("")}</div>`;
    applyVars($("hist"), ".hist div");

    const first = Object.entries(stats.firstSong || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
    $("first").innerHTML = brows(first.map(([id, n]) => ({ l: esc(named(id)), n })), first[0] ? first[0][1] : 1);
    applyVars($("first"), ".bar-all");

    const next = (stats.transitions || []).slice(0, 8);
    $("next").innerHTML = brows(next.map(([a, b, n]) => ({
      l: a === b ? `${esc(named(a))} <em>again</em>` : `${esc(named(a))} <em>then</em> ${esc(named(b))}`, n,
    })), next[0] ? next[0][2] : 1);
    applyVars($("next"), ".bar-all");
  }

  /* ------------------------------------------------------- new song uptake */
  function renderNew() {
    const hours = Object.values(stats.hourly || {}).flatMap((h) => Object.keys(h).map(Number));
    if (!hours.length) return;
    const logStart = Math.min(...hours) * 3600000, now = stats.generated;
    const fresh = songs.filter((s) => Date.parse(s.added) >= logStart - DAY && Date.parse(s.added) < now - 3600000)
      .sort((a, b) => Date.parse(b.added) - Date.parse(a.added)).slice(0, 5);
    if (!fresh.length) return;
    $("new-sec").hidden = false;
    const span = Math.min(120, Math.max(...fresh.map((s) => (now - Date.parse(s.added)) / 3600000)));
    const lines = fresh.map((s) => {
      const t0 = Math.floor(Date.parse(s.added) / 3600000), h = (stats.hourly || {})[s.id] || {};
      let run = 0; const pts = [[0, 0]];
      for (let k = 0; k <= Math.min(span, (now - Date.parse(s.added)) / 3600000); k++) {
        run += h[t0 + k] || 0; pts.push([k + 1, run]);
      }
      return { s, pts };
    });
    const host = $("new-plot");
    const draw = () => {
      host.querySelectorAll("svg").forEach((n) => n.remove());
      const W = host.clientWidth || 800, H = 280, m = { l: 40, r: W < 520 ? 84 : 150, t: 12, b: 26 };
      const iw = W - m.l - m.r, ih = H - m.t - m.b;
      const top = niceMax(Math.max(...lines.map((l) => l.pts[l.pts.length - 1][1])) * 1.05);
      const X = (v) => m.l + (v / span) * iw, Y = (v) => m.t + ih - (v / top) * ih;
      const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Cumulative plays since each new song was added" }, host);
      const grid = el("g", { class: "grid axis" }, svg);
      for (let i = 0; i <= 3; i++) { const v = (top / 3) * i; el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }, grid); el("text", { x: m.l - 8, y: Y(v) + 4, "text-anchor": "end" }, grid).textContent = fmtN(v); }
      for (let hr = 0; hr <= span; hr += span > 72 ? (W < 520 ? 48 : 24) : (W < 520 ? 24 : 12)) el("text", { x: X(hr), y: H - 6, "text-anchor": hr ? "middle" : "start" }, grid).textContent = hr ? hr + "h" : "added";
      lines.forEach((l, i) => {
        const path = el("path", { d: smooth(l.pts.map(([x, y]) => [X(x), Y(y)])), fill: "none", stroke: "#fff", "stroke-opacity": i ? 0.38 : 1, "stroke-width": i ? 1.5 : 2.5, "stroke-linecap": "round" }, svg);
        const end = l.pts[l.pts.length - 1];
        const label = el("text", { x: X(end[0]) + 8, y: Y(end[1]) + 4, fill: "#fff", "fill-opacity": i ? 0.6 : 1, class: "lbl" }, svg);
        label.textContent = (l.s.title.length > (W < 520 ? 9 : 16) ? l.s.title.slice(0, W < 520 ? 8 : 15) + "…" : l.s.title);
        if (!reduced && !host.dataset.drawn) {
          const len = path.getTotalLength();
          path.style.strokeDasharray = len; path.style.strokeDashoffset = len;
          label.style.opacity = 0;
          const run = () => {
            path.style.transition = `stroke-dashoffset 1800ms var(--ease) ${i * 140}ms`;
            path.style.strokeDashoffset = 0;
            label.style.transition = `opacity 400ms ease ${1800 + i * 140}ms`; label.style.opacity = i ? 0.9 : 1;
          };
          host._run = (host._run || []).concat(run);
        }
      });
    };
    draw();
    host.dataset.drawn = "1";
    new ResizeObserver(() => draw()).observe(host);
  }

  /* ------------------------------------------------------------- live log */
  const ago = (ms) => {
    const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (sec < 60) return `played ${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `played ${min}m${String(sec % 60).padStart(2, "0")}s ago`;
    return `played ${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}m ago`;
  };
  function tickAgo() {
    document.querySelectorAll("#live-log .ago").forEach((n) => { n.textContent = ago(Number(n.dataset.t)); });
  }
  function startLive() {
    const host = $("live-log");
    const render = (plays) => {
      host.innerHTML = plays.map((p) => {
        const s = byId.get(p.id);
        const art = s && (s.thumb || s.cover);
        return `<li class="prow">
          ${art ? `<img src="/${esc(art)}" alt="" width="40" height="40" loading="lazy">` : `<span class="blank"></span>`}
          <a class="t" href="/#${esc(p.id)}">${s ? esc(s.title) : esc(p.id)}</a>
          <span class="ago" data-t="${p.t}">${ago(p.t)}</span></li>`;
      }).join("") || `<li class="empty tight">Nothing yet.</li>`;
      tickAgo();
    };
    const load = async () => {
      try {
        const r = await fetch("/api/recent.json", { cache: "no-cache" });
        if (!r.ok) throw 0;
        render(((await r.json()).plays || []).slice(0, 50));
      } catch {
        if (!host.querySelector(".prow")) host.innerHTML = `<li class="empty tight">The play log isn't available yet.</li>`;
      }
    };
    load();
    // One fetch a minute while the tab is visible; the count-up is local, so a page
    // left open costs the server nothing between fetches.
    setInterval(() => { if (!document.hidden) load(); }, 60000);
    setInterval(tickAgo, 1000);
  }

  /* ------------------------------------------------- draw when scrolled to */
  function observe() {
    const items = document.querySelectorAll(".reveal");
    if (reduced || !("IntersectionObserver" in window)) { items.forEach((n) => { n.classList.add("in"); n._run?.forEach((f) => f()); }); return; }
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add("in");
      (e.target._run || []).forEach((f) => f());
      io.unobserve(e.target);
    }), { threshold: 0.18 });
    items.forEach((n) => io.observe(n));
  }

  load();
})();
