// The map: India as a field of dithered dots, drawn on one canvas. No tiles, no network beyond india.json.
// World units are degrees, x = longitude, y = Mercator latitude. The view is a centre and k, pixels per degree.
const { PI, hypot, min, max, floor, round, log, exp, tan, atan, cos } = Math;
const clamp = (v, a, b) => max(a, min(b, v));
const my = (lat) => (log(tan(PI / 4 + (lat * PI) / 360)) * 180) / PI;
const unmy = (y) => ((atan(exp((y * PI) / 180)) - PI / 4) * 360) / PI;
const BAYER = Array.from({ length: 64 }, (_, i) => {
  let x = i & 7, y = i >> 3, v = 0;
  for (let b = 0; b < 3; b++, x >>= 1, y >>= 1) v = (v << 2) | (((x ^ y) & 1) << 1) | (y & 1);
  return (v + 0.5) / 64;
});

const BOX = { x0: 67, x1: 98.5, y0: my(6.5), y1: my(37.5) };
const STEP = 0.15, GW = Math.ceil((BOX.x1 - BOX.x0) / STEP) + 1, GH = Math.ceil((BOX.y1 - BOX.y0) / STEP) + 1;
const REACH = 300, SURE = 60, UNSURE = 220; // km: a station's pull ends; dots start to thin; dots are gone
const K_MAX = 5000, K_PLACE = 170, K_BADGE = 45, K_STREET = 900;
const BADGE = 30, SLOP = 8, DOUBLE_MS = 260;
// Station counts alone would label Howrah rather than Kolkata.
const METROS = ["Delhi", "Mumbai", "Kolkata", "Chennai", "Bengaluru", "Hyderabad", "Ahmedabad", "Pune", "Jaipur", "Lucknow"];

/** Inverse distance AQI and distance to the nearest station, on a coarse grid. Each station only touches cells in reach. */
function surface(stations) {
  const sum = new Float32Array(GW * GH), weight = new Float32Array(GW * GH), near = new Float32Array(GW * GH).fill(REACH);
  const lats = Array.from({ length: GH }, (_, j) => unmy(BOX.y0 + j * STEP));
  for (const s of stations) {
    const kx = 111 * cos((s.lat * PI) / 180), r = REACH / kx / STEP, ci = (s.lon - BOX.x0) / STEP, cj = (my(s.lat) - BOX.y0) / STEP;
    for (let j = max(0, floor(cj - r)); j <= min(GH - 1, cj + r); j++) for (let i = max(0, floor(ci - r)); i <= min(GW - 1, ci + r); i++) {
      const dd = ((i - ci) * STEP * kx) ** 2 + ((lats[j] - s.lat) * 111) ** 2, n = j * GW + i; // no hypot: it is several times slower
      if (dd >= REACH * REACH) continue;
      const d = Math.sqrt(dd);
      const w = ((REACH - d) / (d + 8)) ** 2;
      sum[n] += w * s.aqi;
      weight[n] += w;
      if (d < near[n]) near[n] = d;
    }
  }
  return { aqi: sum.map((v, n) => (weight[n] ? v / weight[n] : 0)), near };
}

/** City representatives first (metros, then most stations), so they win when labels compete for room. */
function rank(stations) {
  const cities = {};
  for (const s of stations) if (s.city) (cities[s.city] ??= []).push(s);
  const reps = Object.entries(cities).map(([c, ss]) => {
    const x = ss.reduce((a, s) => a + s.lon, 0) / ss.length, y = ss.reduce((a, s) => a + s.lat, 0) / ss.length;
    const s = ss.reduce((a, b) => (hypot(a.lon - x, a.lat - y) <= hypot(b.lon - x, b.lat - y) ? a : b));
    return { s, score: ss.length + (METROS.includes(c) ? 1000 - METROS.indexOf(c) : 0) };
  }).sort((a, b) => b.score - a.score);
  const order = new Set([...reps.map((r) => r.s), ...stations]);
  return [...order].map((s, i) => ({ s, x: s.lon, y: my(s.lat), city: i < reps.length ? i : Infinity }));
}

export function createMap(el, { onPick }) {
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d", { alpha: false });
  const tiny = document.createElement("canvas"), t = tiny.getContext("2d", { willReadFrequently: true }); // one pixel per dot
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "application");
  canvas.setAttribute("aria-label", "Air quality map of India. Arrow keys move, plus and minus zoom, Enter opens the centre of the map.");
  const buttons = document.createElement("div");
  buttons.className = "zoom";
  buttons.innerHTML = '<button type="button" aria-label="Zoom in">+</button><button type="button" aria-label="Zoom out">&minus;</button>';
  el.append(canvas, buttons);

  let W = 0, H = 0, dpr = 1, img, land, view = null, kMin = 10;
  let marks = [], words = [], field = null, colourOf = null, lut, css = {}, laid = 0;
  let here = null, mine = null, pressed = null, raf = 0, step = null;

  const sx = (x) => W / 2 + (x - view.x) * view.k, sy = (y) => H / 2 - (y - view.y) * view.k;
  const wx = (px) => view.x + (px - W / 2) / view.k, wy = (py) => view.y - (py - H / 2) / view.k;
  const draw = () => { raf ||= requestAnimationFrame(frame); };

  function frame(now) {
    raf = 0;
    if (step && !step(now)) step = null;
    if (W && view) paint();
    if (step) draw();
  }

  function look(x, y, k) {
    view = { x: clamp(x, BOX.x0 + 1, BOX.x1 - 1), y: clamp(y, BOX.y0 + 1, BOX.y1 - 1), k: clamp(k, kMin, K_MAX) };
    draw();
  }
  /** The view that has zoom k and keeps the world point under (px, py) where it is. */
  const around = (px, py, k) => {
    k = clamp(k, kMin, K_MAX);
    return [wx(px) - (px - W / 2) / k, wy(py) + (py - H / 2) / k, k];
  };
  function fly(x, y, k, ms = 260) {
    if (!W || matchMedia("(prefers-reduced-motion: reduce)").matches) return look(x, y, k);
    const a = view;
    let t0;
    step = (now) => {
      t0 ??= now;
      const p = min(1, (now - t0) / ms), e = 1 - (1 - p) ** 3, kk = a.k * (k / a.k) ** e;
      const f = Math.abs(log(k / a.k)) < 0.05 ? e : (1 / a.k - 1 / kk) / (1 / a.k - 1 / k); // holds the zoom's fixed point still
      look(a.x + (x - a.x) * f, a.y + (y - a.y) * f, kk);
      return p < 1;
    };
    draw();
  }
  const zoom = (f, px = W / 2, py = H / 2) => fly(...around(px, py, view.k * f));

  function theme() {
    const s = getComputedStyle(el);
    for (const v of ["bg", "ink", "muted", "line", "raise", "cat-ink"]) css[v] = s.getPropertyValue(`--${v}`).trim();
    css.font = s.fontFamily;
    if (!colourOf) return;
    const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    c.canvas.width = 502; // AQI 0 to 500, then the colour for "no idea"
    for (let i = 0; i < 502; i++) { c.fillStyle = i < 501 ? colourOf(i) : css.line; c.fillRect(i, 0, 1, 1); }
    lut = new Uint32Array(c.getImageData(0, 0, 502, 1).data.buffer);
    draw();
  }

  function paintField() {
    let cell = 0.55; // a fixed ladder of dot sizes, so dots stay put on the land while panning
    while (cell * view.k >= 6.6) cell /= 2;
    const i0 = floor(wx(0) / cell), j0 = floor(-wy(0) / cell), cols = Math.ceil(W / cell / view.k) + 1, rows = Math.ceil(H / cell / view.k) + 1;
    if (tiny.width !== cols || tiny.height !== rows) { tiny.width = cols; tiny.height = rows; img = t.createImageData(cols, rows); }
    const px = new Uint32Array(img.data.buffer), { aqi, near } = field;
    for (let j = 0, n = 0; j < rows; j++) {
      const v = clamp((-(j0 + j + 0.5) * cell - BOX.y0) / STEP, 0, GH - 1.001), r = floor(v), fy = v - r;
      for (let i = 0; i < cols; i++, n++) {
        const u = clamp(((i0 + i + 0.5) * cell - BOX.x0) / STEP, 0, GW - 1.001), q = floor(u), fx = u - q, a = r * GW + q;
        const mix = (m) => (m[a] * (1 - fx) + m[a + 1] * fx) * (1 - fy) + (m[a + GW] * (1 - fx) + m[a + GW + 1] * fx) * fy;
        const sure = (UNSURE - mix(near)) / (UNSURE - SURE), b = ((j0 + j) & 7) * 8 + ((i0 + i) & 7);
        px[n] = lut[sure > BAYER[b] ? clamp(round(mix(aqi) + (BAYER[b ^ 27] - 0.5) * 40), 0, 500) : 501];
      }
    }
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.putImageData(img, 0, 0);
    t.globalCompositeOperation = "destination-in";
    t.setTransform(1 / cell, 0, 0, -1 / cell, -i0, -j0);
    t.fill(land);
    t.globalCompositeOperation = "source-over";
    const size = cell * view.k, x0 = sx(i0 * cell), y0 = sy(-j0 * cell), snap = (v) => round(v * dpr) / dpr;
    const airy = clamp(log(view.k / 14) / 7, 0, 0.32); // zoomed in, the field steps back behind the badges
    const gap = max(1, round(size * (0.28 + airy) * dpr)) / dpr;
    g.imageSmoothingEnabled = false;
    g.drawImage(tiny, x0, y0, cols * size, rows * size);
    g.fillStyle = css.bg; // cut the enlarged pixels into separate dots
    for (let i = 0; i <= cols; i++) g.fillRect(snap(x0 + i * size), 0, gap, H);
    for (let j = 0; j <= rows; j++) g.fillRect(0, snap(y0 + j * size), W, gap);
  }

  /** Decide once per zoom level which stations get a badge and which a caption, so nothing flickers while panning. */
  function layout() {
    const { k } = view, boxes = [];
    laid = k;
    words = [];
    const fits = (x, y, w, h) => {
      const b = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
      return !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) && boxes.push(b);
    };
    // Below the marker if there is room, else to its right, else to its left.
    const caption = (m, text, r) => {
      const w = g.measureText(text).width + 10, side = r + w / 2;
      const spot = [[0, r + 9], [side, 0], [-side, 0]].find(([dx, dy]) => fits(m.x * k + dx, -m.y * k + dy, w, 18));
      if (spot) words.push({ text, x: m.x, y: m.y, dx: spot[0], dy: spot[1] });
    };
    const badge = (m) => k >= K_BADGE && !!fits(m.x * k, -m.y * k, BADGE + 4, BADGE + 4);
    g.font = `600 12.5px ${css.font}`;
    mine = here && marks.find((m) => m.x === here.x && m.y === here.y);
    if (mine) mine.badge = badge(mine);
    if (here) {
      if (!mine?.badge) fits(here.x * k, -here.y * k, 24, 24);
      if (here.name) caption(here, here.name, mine?.badge ? 20 : 12);
    }
    for (const m of marks) {
      if (m !== mine) m.badge = badge(m);
      if (k < K_STREET && m.city < k * 0.8 && m.s.city !== here?.name && (m.badge || k < K_BADGE)) caption(m, m.s.city, m.badge ? 17 : 4);
    }
    if (k >= K_STREET) for (const m of marks) if (m.badge && m !== mine) caption(m, m.s.name, 17);
  }

  const square = (x, y, size, r, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x - size / 2, y - size / 2, size, size, r); g.fill(); };
  const ring = (p, size, r) => { g.strokeStyle = css.ink; g.lineWidth = 3; g.beginPath(); g.roundRect(sx(p.x) - size / 2, sy(p.y) - size / 2, size, size, r); g.stroke(); };

  function paint() {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = css.bg;
    g.fillRect(0, 0, W, H);
    if (land && field) paintField();
    if (land) {
      g.save();
      g.transform(view.k, 0, 0, -view.k, sx(0), sy(0));
      g.lineWidth = 1 / view.k;
      g.strokeStyle = css.muted;
      g.stroke(land);
      g.restore();
    }
    if (laid !== view.k) layout();
    const seen = marks.filter((m) => { m.px = sx(m.x); m.py = sy(m.y); return m.px > -90 && m.px < W + 90 && m.py > -40 && m.py < H + 40; });
    const dot = clamp(view.k / 12, 2.4, 6);
    for (const m of seen) if (!m.badge) { square(m.px, m.py, dot + 2, 2, css.bg); square(m.px, m.py, dot, 1.5, css.ink); }
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `600 11.5px ${css.font}`;
    for (const m of seen) if (m.badge) {
      const c = lut[clamp(m.s.aqi, 0, 500)], lum = (c & 255) * 0.3 + ((c >> 8) & 255) * 0.59 + ((c >> 16) & 255) * 0.11;
      square(m.px, m.py, BADGE + 4, 12, css.raise);
      square(m.px, m.py, BADGE, 10, `rgb(${c & 255} ${(c >> 8) & 255} ${(c >> 16) & 255})`);
      g.fillStyle = lum < 125 ? "#fff" : css["cat-ink"];
      g.fillText(m.s.aqi, m.px, m.py + 0.5);
    }
    g.font = `600 12.5px ${css.font}`;
    g.lineWidth = 4;
    g.lineJoin = "round";
    g.strokeStyle = css.bg;
    g.fillStyle = css.ink;
    for (const c of words) { const x = sx(c.x) + c.dx, y = sy(c.y) + c.dy; g.strokeText(c.text, x, y); g.fillText(c.text, x, y); }
    if (mine?.badge) ring(mine, 37, 13);
    else if (here) { square(sx(here.x), sy(here.y), 24, 9, css.raise); square(sx(here.x), sy(here.y), 16, 5.5, css.ink); }
    if (pressed) ring(pressed, 46, 17);
  }

  function target(px, py) {
    let best = null, d = Infinity;
    for (const m of marks) {
      const e = hypot(sx(m.x) - px, sy(m.y) - py);
      if (e < d && e < (m.badge ? 24 : 14)) { d = e; best = m; }
    }
    if (best) return { x: best.x, y: best.y, pick: { lat: best.s.lat, lon: best.s.lon, name: best.s.name, city: best.s.city, station: true } };
    const x = wx(px), y = wy(py);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.lineWidth = 0.3; // the outline is coarse, so a beach a few km outside it still counts
    if (land && (g.isPointInPath(land, x, y) || g.isPointInStroke(land, x, y))) return { x, y, pick: { lat: unmy(y), lon: x, name: "Dropped pin", city: "", station: false } };
  }
  function mark({ lat, lon, name }) {
    here = { lat, lon, name, x: lon, y: my(lat) };
    laid = 0;
    draw();
  }
  function choose(hit) {
    pressed = null;
    mark(hit.pick);
    onPick(hit.pick);
  }

  const fingers = new Map();
  let start = null, trail = [], waiting = 0, lastTap = null;
  const hub = () => {
    const [a, b = a] = fingers.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: hypot(a.x - b.x, a.y - b.y) };
  };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const cancelTap = () => { clearTimeout(waiting); lastTap = pressed = null; draw(); };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    canvas.setPointerCapture(e.pointerId);
    start = fingers.size ? null : { ...at(e), still: !step };
    step = null;
    fingers.set(e.pointerId, at(e));
    trail = [];
    if (!start) cancelTap();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!fingers.has(e.pointerId)) return;
    const a = hub();
    fingers.set(e.pointerId, at(e));
    const b = hub();
    if (start) {
      if (hypot(b.x - start.x, b.y - start.y) < SLOP) return;
      start = null;
      cancelTap();
    }
    const [x, y, k] = around(a.x, a.y, a.gap && b.gap ? (view.k * b.gap) / a.gap : view.k);
    look(x - (b.x - a.x) / k, y + (b.y - a.y) / k, k);
    trail.push({ t: e.timeStamp, x: b.x, y: b.y });
  });
  const lift = (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size) { trail = []; return; }
    if (start && e.type === "pointerup") return tap(start);
    const last = trail.at(-1), first = trail.find((p) => e.timeStamp - p.t < 90);
    if (!first || last.t - first.t < 8) return;
    let vx = (last.x - first.x) / (last.t - first.t), vy = (last.y - first.y) / (last.t - first.t), then = performance.now();
    step = (now) => {
      const dt = clamp(now - then, 0, 40), f = exp(-dt / 280);
      then = now;
      look(view.x - (vx * dt) / view.k, view.y + (vy * dt) / view.k, view.k);
      vx *= f;
      vy *= f;
      return hypot(vx, vy) > 0.02;
    };
    draw();
  };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);

  function tap(p) {
    if (lastTap && hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) { cancelTap(); return zoom(2.5, p.x, p.y); }
    if (!p.still) return; // this touch only stopped a glide
    const hit = target(p.x, p.y);
    lastTap = p;
    pressed = hit; // show it at once; act when it can no longer become a double tap
    waiting = setTimeout(() => { lastTap = null; if (hit) choose(hit); }, DOUBLE_MS);
    draw();
  }

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    step = null;
    const p = at(e);
    look(...around(p.x, p.y, view.k * exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025) * (e.deltaMode ? 30 : 1))));
  }, { passive: false });
  canvas.addEventListener("keydown", (e) => {
    const pan = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (e.metaKey || e.ctrlKey) return;
    if (pan) fly(view.x + (pan[0] * 90) / view.k, view.y + (pan[1] * 90) / view.k, view.k, 180);
    else if (e.key === "+" || e.key === "=") zoom(1.7);
    else if (e.key === "-") zoom(1 / 1.7);
    else if (e.key === "Enter") { const hit = target(W / 2, H / 2); if (hit) choose(hit); }
    else return;
    e.preventDefault();
  });
  buttons.onclick = (e) => { const b = e.target.closest("button"); if (b) zoom(b === buttons.firstChild ? 2 : 0.5); };

  function resize() {
    W = el.clientWidth;
    H = el.clientHeight;
    if (!W) return;
    dpr = min(3, devicePixelRatio || 1);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    kMin = max(3, min(W / 31, (H - 150) / 33.5)); // all of India, clear of the legend above and the tabs below
    if (view) look(view.x, view.y, view.k); else look(82.7, 23.3 - 12 / kMin, kMin);
    paint(); // resizing blanks the canvas, so don't wait a frame
  }

  new ResizeObserver(resize).observe(el);
  new MutationObserver(theme).observe(document.documentElement, { attributeFilter: ["data-theme"] });
  document.fonts.ready.then(() => { laid = 0; draw(); });
  fetch(new URL("india.json", import.meta.url)).then((r) => r.json()).then((shapes) => {
    land = new Path2D();
    for (const ring of shapes) { ring.forEach(([x, y], i) => land[i ? "lineTo" : "moveTo"](x, my(y))); land.closePath(); }
    draw();
  });
  theme();
  resize();

  return {
    setStations(stations, colour) {
      colourOf = colour;
      marks = rank(stations);
      field = surface(stations);
      laid = 0;
      theme();
    },
    /** Marks the place and flies there, unless it is already marked (it was picked on the map, or this is a refresh). */
    setPlace(p) {
      const same = here?.lat === p.lat && here.lon === p.lon;
      mark(p);
      if (same) return;
      if (view) fly(here.x, here.y, max(view.k, K_PLACE), 700); else look(here.x, here.y, K_PLACE);
    },
    resize,
  };
}
