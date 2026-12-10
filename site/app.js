const CATS = [
  { max: 50, key: "good", label: "Good", face: "sparkling", advice: "Clean air. Open the windows and get outside." },
  { max: 100, key: "moderate", label: "Moderate", face: "blissful", advice: "Fine for most people. If smoke or dust gets to you, keep long workouts short." },
  { max: 150, key: "usg", label: "Unhealthy for sensitive groups", face: "unimpressed", advice: "Kids, older adults and anyone with asthma should cut long outdoor effort." },
  { max: 200, key: "unhealthy", label: "Unhealthy", face: "frowning", advice: "Wear an N95 outside and move workouts indoors. Run a purifier if you have one." },
  { max: 300, key: "very", label: "Very unhealthy", face: "gritting-teeth", advice: "Stay in where you can. N95 outdoors, windows shut, purifier on." },
  { max: Infinity, key: "hazardous", label: "Hazardous", face: "outraged", advice: "Avoid going out. N95 or better if you must, seal the windows, purifier on high." },
];
const POLLS = { pm25: "PM2.5", pm10: "PM10", no2: "NO₂", o3: "O₃", so2: "SO₂", co: "CO" };
const NEAR_KM = 40;
const MEASURED_KM = 2;
const FRESH_H = 3;
const DEFAULT = { lat: 12.9716, lon: 77.5946, name: "Bengaluru", admin: "Karnataka" };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cat = (aqi) => CATS.find((c) => aqi <= c.max);
const face = (aqi) => (aqi == null ? "side-eye" : aqi <= 20 ? "sunglasses" : cat(aqi).face);
const faceImg = (aqi, alt = "") => `<img src="faces/${face(aqi)}.svg" alt="${esc(alt)}" width="160" height="160">`;
const cls = (aqi) => (aqi == null ? "" : `c-${cat(aqi).key}`);
const km = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos((a.lat * Math.PI) / 180));
const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 1 : 0)} km`);
const ago = (t) => {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const hourLabel = (d) => d.toLocaleTimeString("en-IN", { hour: "numeric", hour12: true }).replace(" ", "").toLowerCase();

let data = { stations: [], tau_h: 24, updated: 0 };
let place = null;
let map, layer, hereMarker;

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

function toast(msg) {
  const t = Object.assign(document.createElement("div"), { className: "toast", textContent: msg });
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

function nearby(p) {
  return data.stations
    .map((s) => ({ ...s, d: km(p, s) }))
    .filter((s) => s.d <= NEAR_KM)
    .sort((a, b) => a.d - b.d);
}

function correction(near) {
  let w = 0, sum = 0;
  for (const s of near) {
    if (s.r == null) continue;
    const wi = 1 / (s.d + 0.5) ** 2;
    w += wi;
    sum += wi * Math.log(s.r);
  }
  return w ? Math.exp(sum / w) : null;
}

function estimate(p, model) {
  const near = nearby(p);
  const r = correction(near);
  const nowH = Math.floor(Date.now() / 3.6e6);
  const hours = model.hourly.time.map((t, i) => ({ t: new Date(t), raw: model.hourly.us_aqi[i] })).filter((h) => h.raw != null);
  const lead = (h) => Math.max(0, Math.floor(h.t.getTime() / 3.6e6) - nowH);
  for (const h of hours) h.aqi = Math.round(r ? h.raw * r ** Math.exp(-lead(h) / data.tau_h) : h.raw);

  const cur = hours.find((h) => lead(h) === 0 && Math.floor(h.t.getTime() / 3.6e6) === nowH) ?? hours.find((h) => lead(h) >= 0);
  const closest = near[0];
  const fresh = closest && Date.now() / 1000 - closest.t <= FRESH_H * 3600;
  let aqi, source;
  if (closest && closest.d <= MEASURED_KM && fresh) {
    aqi = closest.aqi;
    source = `Measured at ${esc(closest.name)}, ${fmtKm(closest.d)} away, ${ago(closest.t)}.`;
  } else if (r && cur) {
    aqi = cur.aqi;
    const n = near.filter((s) => s.r != null).length;
    source = `Estimated for this spot from ${n} station${n > 1 ? "s" : ""} within ${NEAR_KM} km and the CAMS model. Nearest: ${esc(closest.name)}, ${fmtKm(closest.d)}.`;
  } else {
    aqi = cur?.aqi ?? null;
    source = "No ground station within 40 km, so this is the CAMS model alone.";
  }
  return { aqi, source, near, hours: hours.filter((h) => h.t.getTime() >= nowH * 3.6e6), r, closest };
}

function bestWindow(hours) {
  const day = hours.slice(0, 18).filter((h) => { const x = h.t.getHours(); return x >= 6 && x <= 21; });
  let best = null;
  for (let i = 0; i + 1 < day.length; i++) {
    if (day[i + 1].t - day[i].t !== 3.6e6) continue;
    const v = (day[i].aqi + day[i + 1].aqi) / 2;
    if (!best || v < best.v) best = { v, from: day[i].t, to: new Date(day[i + 1].t.getTime() + 3.6e6) };
  }
  return best;
}

const svgIcon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;
const dayName = (d, i) => (i === 0 ? "Today" : d.toLocaleDateString("en-IN", { weekday: "short" }));

function renderHero(p, est) {
  const c = est.aqi == null ? null : cat(est.aqi);
  const hero = $("#hero");
  hero.className = `hero ${cls(est.aqi)}`;
  const best = bestWindow(est.hours);
  const saved = savedPlaces().some((s) => s.name === p.name);
  hero.innerHTML = `
    <div class="top">
      <div><h1>${esc(p.name)}</h1>${p.admin ? `<p>${esc(p.admin)}</p>` : ""}</div>
      <button class="star" type="button" aria-pressed="${saved}" aria-label="${saved ? "Remove from saved" : "Save this place"}">${svgIcon("star")}</button>
    </div>
    <div class="main">
      <div class="aqi">${est.aqi ?? "--"}</div>
      <img class="face" src="faces/${face(est.aqi)}.svg" alt="${c ? esc(c.label) : "No data"}" width="150" height="150">
    </div>
    <div class="tag"><b>${c ? esc(c.label) : "No data"}</b>US AQI</div>
    <p class="advice">${c ? esc(c.advice) : "We couldn't get a reading for this spot."}</p>
    <div class="facts">
      ${best ? `<div class="best"><span>Best time outside</span><b>${hourLabel(best.from)}&ndash;${hourLabel(best.to)}</b><span class="num">around ${Math.round(best.v)}</span></div>` : ""}
      <p class="source">${est.source}</p>
    </div>`;
  hero.querySelector(".star").onclick = () => toggleSaved(p);
  document.title = est.aqi == null ? "Atmos" : `${est.aqi} · ${p.name} · Atmos`;
  syncThemeColor();
}

function smooth(pts) {
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] || pts[i], pts[i], pts[i + 1], pts[i + 2] || pts[i + 1]];
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

function renderHours(est) {
  const hrs = est.hours.slice(0, 48);
  const W = 46, H = 96, width = hrs.length * W;
  const vals = hrs.map((h) => h.aqi);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0, 60 - (hi - lo)) / 2;
  lo = Math.max(0, lo - pad - 8); hi += pad + 8;
  const pts = hrs.map((h, i) => [i * W + W / 2, H - ((h.aqi - lo) / (hi - lo)) * H]);
  const line = smooth(pts);
  const stops = hrs.map((h, i) => `<stop offset="${((i + 0.5) / hrs.length).toFixed(4)}" style="stop-color:var(--${cat(h.aqi).key})"/>`).join("");
  const peak = hrs.reduce((a, b) => (b.aqi > a.aqi ? b : a), hrs[0]);
  const low = hrs.reduce((a, b) => (b.aqi < a.aqi ? b : a), hrs[0]);
  const when = (h) => `${hourLabel(h.t)} ${h.t.toLocaleDateString("en-IN", { weekday: "short" })}`;
  $("#hours").innerHTML = `
    <div class="head"><h2>Next 48 hours</h2><p>High ${peak.aqi} at ${when(peak)} · low ${low.aqi} at ${when(low)}</p></div>
    <div class="strip"><div class="lane" style="--w:${W}px;width:${width}px">
      <div class="hrs">${hrs.map((h, i) => (i === 0 ? `<span class="day">Now</span>` : h.t.getHours() === 0 ? `<span class="day">${h.t.toLocaleDateString("en-IN", { weekday: "short" })}</span>` : `<span>${hourLabel(h.t)}</span>`)).join("")}</div>
      <svg width="${width}" height="${H + 8}" viewBox="0 -4 ${width} ${H + 8}" aria-hidden="true">
        <defs><linearGradient id="hg" x1="0" x2="${width}" gradientUnits="userSpaceOnUse">${stops}</linearGradient></defs>
        <g class="grid">${hrs.map((h, i) => (h.t.getHours() === 0 ? `<line x1="${i * W}" x2="${i * W}" y1="-4" y2="${H + 4}"/>` : "")).join("")}</g>
        <path class="area" d="${line} L${pts.at(-1)[0]},${H + 4} L${pts[0][0]},${H + 4} Z" fill="url(#hg)"/>
        <path d="${line}" fill="none" stroke="url(#hg)" stroke-width="3.5" stroke-linecap="round"/>
        <circle class="now" cx="${pts[0][0]}" cy="${pts[0][1]}" r="6"/>
      </svg>
      <div class="vals">${hrs.map((h) => `<span>${h.aqi}</span>`).join("")}</div>
    </div></div>`;
}

function renderDays(est) {
  const days = new Map();
  for (const h of est.hours) {
    const k = h.t.toDateString();
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(h.aqi);
  }
  const list = [...days].slice(0, 5).map(([k, v]) => ({ d: new Date(k), lo: Math.min(...v), hi: Math.max(...v) }));
  const lo = Math.min(...list.map((x) => x.lo)), hi = Math.max(...list.map((x) => x.hi));
  const pos = (v) => (hi === lo ? 0 : ((v - lo) / (hi - lo)) * 100);
  const rows = list.map((x, i) => `<li>
      <span class="d">${dayName(x.d, i)}</span>${faceImg(x.hi, cat(x.hi).label)}
      <span class="lo num">${x.lo}</span>
      <span class="range"><i style="left:${pos(x.lo)}%;right:${100 - pos(x.hi)}%;--from:var(--${cat(x.lo).key});--to:var(--${cat(x.hi).key})"></i></span>
      <span class="hi num">${x.hi}</span></li>`).join("");
  $("#days").innerHTML = `<div class="head"><h2>Next 5 days</h2><p>Daily low and high</p></div><ul class="days">${rows}</ul>`;
}

function renderPollutants(est) {
  const s = est.near.find((x) => Object.keys(x.p || {}).length);
  if (!s) {
    $("#pollutants").innerHTML = `<h2>What's in the air</h2><p class="note">No station within ${NEAR_KM} km reports a pollutant breakdown.</p>`;
    return;
  }
  const rows = Object.entries(POLLS).filter(([k]) => s.p[k] != null).map(([k, label]) => {
    const v = Math.round(s.p[k]);
    return `<li class="${cls(v)} ${s.dom === k ? "dom" : ""}"><span class="k">${label}</span><span class="track"><span class="fill" style="width:${Math.max(2, Math.min(100, (v / 300) * 100))}%"></span></span><span class="v num">${v}</span></li>`;
  }).join("");
  $("#pollutants").innerHTML = `<h2>What's in the air</h2><ul class="polls">${rows}</ul>
    <p class="note">Index per pollutant at ${esc(s.name)}, ${fmtKm(s.d)} away. The highest one sets the AQI.</p>`;
}

function stationRow(s, sub) {
  return `<li class="row" data-lat="${s.lat}" data-lon="${s.lon}" data-name="${esc(s.name)}" data-admin="${esc(s.city)}">${faceImg(s.aqi)}<div><div class="n">${esc(s.name)}</div><div class="s">${sub}</div></div><span class="badge num ${cls(s.aqi)}">${s.aqi}</span></li>`;
}

function renderNearby(est) {
  const rows = est.near.slice(0, 6).map((s) => stationRow(s, `${fmtKm(s.d)} · ${ago(s.t)}`)).join("");
  $("#nearby").innerHTML = `<h2>Stations nearby</h2>${rows ? `<ul class="list">${rows}</ul>` : `<p class="note">No stations within ${NEAR_KM} km. Readings here come from the forecast model.</p>`}`;
}

function renderIndia() {
  const by = new Map();
  for (const s of data.stations) {
    if (!s.city || Date.now() / 1000 - s.t > 6 * 3600) continue;
    if (!by.has(s.city)) by.set(s.city, []);
    by.get(s.city).push(s);
  }
  const cities = [...by].map(([city, ss]) => {
    const aqi = Math.round(ss.reduce((a, s) => a + s.aqi, 0) / ss.length);
    const c = ss.reduce((a, s) => ({ lat: a.lat + s.lat / ss.length, lon: a.lon + s.lon / ss.length }), { lat: 0, lon: 0 });
    return { name: city.replace(/^\((.*)\)$/, "$1"), city: "", aqi, lat: c.lat, lon: c.lon, n: ss.length };
  }).sort((a, b) => b.aqi - a.aqi);
  const list = (arr) => `<ul class="list">${arr.map((c) => stationRow(c, `${c.n} station${c.n > 1 ? "s" : ""}`)).join("")}</ul>`;
  const counts = CATS.map((c) => ({ c, n: data.stations.filter((s) => cat(s.aqi) === c).length })).filter((x) => x.n);
  $("#india").innerHTML = `<div class="head"><h2>India right now</h2><p>${data.stations.length} stations · updated ${ago(data.updated)}</p></div>
    <div class="mix" role="img" aria-label="Stations by category">${counts.map((x) => `<i class="c-${x.c.key}" style="flex:${x.n}"></i>`).join("")}</div>
    <div class="mixkey">${counts.map((x) => `<span class="c-${x.c.key}">${esc(x.c.label)} ${x.n}</span>`).join("")}</div>
    <div class="india-cols"><div><h3>Most polluted</h3>${list(cities.slice(0, 6))}</div><div><h3>Cleanest</h3>${list(cities.slice(-6).reverse())}</div></div>`;
}

async function renderSkill() {
  let s;
  try { s = await getJSON("data/skill.json"); } catch { s = null; }
  const leads = s && Object.keys(s.leads || {});
  if (!leads?.length) {
    $("#skill").innerHTML = `<h2>How good is this forecast?</h2><p class="skill lede">Every hour Atmos logs its forecast for each station and scores it when the real reading arrives, next to the raw CAMS model and a "same as now" guess. Scoring has just started; the first numbers appear after a day of data.</p>`;
    return;
  }
  const names = { atmos: "Atmos (corrected)", cams: "CAMS model alone", persistence: "Same as now" };
  const rows = Object.keys(names).map((m) => `<tr><td>${names[m]}</td>${leads.map((l) => {
    const v = s.leads[l][m];
    const best = Math.min(...Object.values(s.leads[l]).map((x) => x.mae));
    return `<td class="num ${v && v.mae === best ? "win" : ""}">${v ? v.mae : "&ndash;"}</td>`;
  }).join("")}</tr>`).join("");
  const n = Math.max(...leads.map((l) => s.leads[l].atmos?.n || 0));
  const a = s.leads["6"]?.atmos?.mae, c = s.leads["6"]?.cams?.mae;
  const lede = a != null && c != null
    ? `Six hours out, Atmos is off by ${a} AQI on average, against ${c} for the model it corrects.`
    : "Average error against what stations actually measured.";
  $("#skill").innerHTML = `<h2>How good is this forecast?</h2><p class="lede">${lede}</p>
    <table><thead><tr><th>Average error (AQI points)</th>${leads.map((l) => `<th>${l} h ahead</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>
    <p class="note">${n.toLocaleString("en-IN")} forecasts scored over ${s.days.length} day${s.days.length > 1 ? "s" : ""} (${esc(s.days[0])} to ${esc(s.days.at(-1))}). Lower is better.</p>`;
}

function initMap() {
  map = L.map("map", { zoomControl: false, attributionControl: true, minZoom: 4, worldCopyJump: false }).setView([22.5, 79], 5);
  L.control.zoom({ position: "topright" }).addTo(map);
  map.attributionControl.setPrefix(false);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  map.on("click", (e) => {
    setPlace({ lat: e.latlng.lat, lon: e.latlng.lng, name: "Dropped pin", admin: `${e.latlng.lat.toFixed(3)}, ${e.latlng.lng.toFixed(3)}` }, { fly: false });
    setView("now");
  });
  $("#legend").innerHTML = CATS.map((c, i) => `<span class="c-${c.key}">${i === 5 ? "300+" : c.max}</span>`).join("");
}

function drawStations() {
  layer.clearLayers();
  for (const s of data.stations) {
    const icon = L.divIcon({ className: "", html: `<div class="mk ${cls(s.aqi)}">${s.aqi}</div>`, iconSize: [30, 30] });
    L.marker([s.lat, s.lon], { icon, title: `${s.name}: ${s.aqi}` })
      .on("click", () => { setPlace({ lat: s.lat, lon: s.lon, name: s.name, admin: s.city }, { fly: false }); setView("now"); })
      .addTo(layer);
  }
}

async function setPlace(p, { fly = true } = {}) {
  place = p;
  renderSaved();
  localStorage.setItem("atmos:place", JSON.stringify(p));
  history.replaceState(null, "", `#${p.lat.toFixed(4)},${p.lon.toFixed(4)},${encodeURIComponent(p.name)}`);
  if (hereMarker) hereMarker.remove();
  hereMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: '<div class="mk here"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
  if (fly) {
    const z = Math.max(map.getZoom(), 11);
    if (map.getSize().x) map.flyTo([p.lat, p.lon], z, { duration: 0.8 }); else map.setView([p.lat, p.lon], z, { animate: false });
  }
  const q = new URLSearchParams({ latitude: p.lat, longitude: p.lon, hourly: "us_aqi", forecast_days: 5, timezone: "auto" });
  let model;
  try {
    model = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}`);
  } catch {
    toast("Couldn't reach the forecast service. Showing stations only.");
    model = { hourly: { time: [], us_aqi: [] } };
  }
  if (place !== p) return;
  const est = estimate(p, model);
  renderHero(p, est);
  if (est.hours.length) { renderHours(est); renderDays(est); }
  renderPollutants(est);
  renderNearby(est);
}

function savedPlaces() {
  try { return JSON.parse(localStorage.getItem("atmos:saved")) || []; } catch { return []; }
}

function toggleSaved(p) {
  const list = savedPlaces();
  const i = list.findIndex((s) => s.name === p.name);
  if (i >= 0) list.splice(i, 1); else list.push({ lat: p.lat, lon: p.lon, name: p.name, admin: p.admin });
  localStorage.setItem("atmos:saved", JSON.stringify(list.slice(-8)));
  renderSaved();
  setPlace(p, { fly: false });
}

function renderSaved() {
  $("#saved").innerHTML = savedPlaces().map((p, i) => {
    const s = nearby(p)[0];
    return `<button class="chip ${place?.name === p.name ? "on" : ""}" type="button" data-i="${i}"><span class="sq num ${cls(s?.aqi)}">${s?.aqi ?? "--"}</span>${esc(p.name)}</button>`;
  }).join("");
}

function syncThemeColor() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("#theme").innerHTML = svgIcon(dark ? "sun" : "moon");
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor;
}

function setView(v) {
  document.body.dataset.view = v;
  for (const b of document.querySelectorAll(".tabs button")) b.toggleAttribute("aria-current", b.dataset.tab === v);
  document.querySelector(".tabs [aria-current]")?.setAttribute("aria-current", "page");
  scrollTo({ top: 0 });
  if (v === "map") requestAnimationFrame(() => map.invalidateSize());
}

function wireUI() {
  document.addEventListener("click", (e) => {
    const row = e.target.closest(".row");
    if (row) {
      setPlace({ lat: +row.dataset.lat, lon: +row.dataset.lon, name: row.dataset.name, admin: row.dataset.admin });
      if (document.body.dataset.view !== "now") setView("now");
      else scrollTo({ top: 0, behavior: "smooth" });
    }
    const tab = e.target.closest("[data-tab]");
    if (tab) setView(tab.dataset.tab);
    const chip = e.target.closest(".chip");
    if (chip) setPlace(savedPlaces()[+chip.dataset.i]);
    if (!e.target.closest(".search")) $("#results").hidden = true;
  });

  let timer, results = [];
  const pick = (r) => {
    $("#results").hidden = true;
    $("#q").value = "";
    $("#q").blur();
    setPlace({ lat: r.latitude, lon: r.longitude, name: r.name, admin: [r.admin2, r.admin1].filter(Boolean).join(", ") });
    setView("now");
  };
  $("#q").addEventListener("input", (e) => {
    clearTimeout(timer);
    const q = e.target.value.trim();
    if (q.length < 2) { $("#results").hidden = true; return; }
    timer = setTimeout(async () => {
      try {
        const r = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: q, count: 8, countryCode: "IN", language: "en" })}`);
        results = r.results || [];
      } catch { results = []; }
      $("#results").innerHTML = results.length
        ? results.map((r, i) => `<li role="option" data-i="${i}">${esc(r.name)}<small>${esc([r.admin2, r.admin1].filter(Boolean).join(", "))}</small></li>`).join("")
        : `<li aria-disabled="true">No match in India</li>`;
      $("#results").hidden = false;
    }, 250);
  });
  $("#results").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-i]");
    if (li) pick(results[+li.dataset.i]);
  });
  $("#search").addEventListener("submit", (e) => {
    e.preventDefault();
    if (results[0]) pick(results[0]);
  });

  $("#theme").onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    localStorage.setItem("atmos:theme", t);
    syncThemeColor();
  };

  $("#locate").onclick = () => {
    if (!navigator.geolocation) return toast("Location isn't available in this browser.");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const p = { lat: coords.latitude, lon: coords.longitude };
        const s = nearby(p)[0];
        setPlace({ ...p, name: "Your location", admin: s ? `Near ${s.name}${s.city ? ", " + s.city : ""}` : "" });
        setView("now");
      },
      () => toast("Location permission was denied. Search for a place instead."),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };
}

function initialPlace() {
  const h = decodeURIComponent(location.hash.slice(1)).split(",");
  if (h.length >= 3 && !isNaN(+h[0]) && !isNaN(+h[1])) return { lat: +h[0], lon: +h[1], name: h.slice(2).join(",") };
  try { return JSON.parse(localStorage.getItem("atmos:place")) || DEFAULT; } catch { return DEFAULT; }
}

async function refresh() {
  try {
    data = await getJSON(`data/now.json?t=${Math.floor(Date.now() / 6e5)}`);
  } catch {
    toast("Station data is unavailable right now.");
  }
  drawStations();
  renderIndia();
  renderSaved();
}

initMap();
wireUI();
syncThemeColor();
await refresh();
setPlace(initialPlace());
renderSkill();
setInterval(async () => { await refresh(); if (place) setPlace(place, { fly: false }); }, 15 * 60 * 1000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
