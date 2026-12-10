const CATS = [
  { max: 50, key: "good", label: "Good", face: "sparkling",
    tips: [["run", "Get outside"], ["window", "Windows open"]],
    quips: ["Breathe in. No, properly. You don't get many of these.", "Air so clean it feels like a billing error.", "Skip the gym. Outside is free and, for once, good for you."] },
  { max: 100, key: "satisfactory", label: "Satisfactory", face: "blissful",
    tips: [["run", "Run as usual"], ["window", "Windows open"]],
    quips: ["Not hill-station air, but nobody's filing a complaint.", "Good enough for chai on the balcony. Possibly two.", "Your lungs have left a four-star review."] },
  { max: 200, key: "moderate", label: "Moderate", face: "unimpressed",
    tips: [["mask", "N95 if you have asthma"], ["run", "Keep workouts short"]],
    quips: ["Your lungs said \u201ctheek hai\u201d in the tone your mother uses.", "The air got a C+. It did not study.", "Great day for looking at your running shoes."] },
  { max: 300, key: "poor", label: "Poor", face: "frowning",
    tips: [["mask", "N95 outside"], ["run", "Exercise indoors"], ["window", "Windows shut"]],
    quips: ["Your hanky is not a mask. Your dupatta is not a mask. We've been over this.", "The morning walk group has moved to WhatsApp.", "Best enjoyed through an N95. Pairs well with staying in."] },
  { max: 400, key: "verypoor", label: "Very poor", face: "gritting-teeth",
    tips: [["mask", "N95, no excuses"], ["home", "Skip the outing"], ["window", "Windows shut"], ["fan", "Purifier on"]],
    quips: ["You can see the air. That's not a feature.", "Somewhere, an air purifier is asking for a raise.", "Only go out for things you'd do with a cigarette in your mouth."] },
  { max: Infinity, key: "severe", label: "Severe", face: "outraged",
    tips: [["home", "Stay in"], ["mask", "N95 if you must go"], ["window", "Seal the windows"], ["fan", "Purifier on high"]],
    quips: ["The air is now technically a snack. Don't.", "Even the pigeons called in sick.", "Get it delivered, and tip double. They're the ones breathing this."] },
];
// CPCB National AQI: [ug/m3, index] knots. scripts/collect.py carries the same table.
const NAQI = {
  pm25: [[0, 0], [30, 50], [60, 100], [90, 200], [120, 300], [250, 400], [380, 500]],
  pm10: [[0, 0], [50, 50], [100, 100], [250, 200], [350, 300], [430, 400], [510, 500]],
};
const POLLS = { pm25: { label: "PM2.5", field: "pm2_5", who: 15 }, pm10: { label: "PM10", field: "pm10", who: 45 } };
const CIGARETTE = 22; // ug/m3 of PM2.5 breathed for a day, Berkeley Earth
const MEASURED_KM = 0.5;
const FRESH_H = 3;
const DEFAULT = { lat: 12.9716, lon: 77.5946, name: "Bengaluru", admin: "Karnataka" };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cat = (aqi) => CATS.find((c) => aqi <= c.max);
const face = (aqi) => (aqi == null ? "side-eye" : aqi <= 20 ? "sunglasses" : cat(aqi).face);
const faceImg = (aqi, alt = "") => `<img src="faces/${face(aqi)}.svg" alt="${esc(alt)}" width="160" height="160">`;
const cls = (aqi) => (aqi == null ? "" : `c-${cat(aqi).key}`);
const km = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos(((a.lat + b.lat) * Math.PI) / 360));
const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 1 : 0)} km`);
const ago = (t) => {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const hourLabel = (d) => d.toLocaleTimeString("en-IN", { hour: "numeric", hour12: true }).replace(" ", "").toLowerCase();

let data = { stations: [], tau_h: 24, updated: 0, mean: { pm25: 0, pm10: 0 }, neighbours: 30, kernel: { terms: [], noise: 1 }, check: {} };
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
  return data.stations.map((s) => ({ ...s, d: km(p, s) })).sort((a, b) => a.d - b.d);
}

function subIndex(pol, c) {
  const k = NAQI[pol];
  for (let i = 1; i < k.length; i++) {
    const [x0, y0] = k[i - 1], [x1, y1] = k[i];
    if (c <= x1) return y0 + ((y1 - y0) * (c - x0)) / (x1 - x0);
  }
  return 500;
}
const naqi = (conc) => Math.round(Math.max(...Object.entries(conc).map(([p, c]) => subIndex(p, c))));

function solve(a, b) {
  const n = b.length, m = a.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++)
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  const x = Array(n).fill(0);
  for (let c = n - 1; c >= 0; c--) x[c] = (m[c][n] - m[c].slice(c + 1, n).reduce((t, v, i) => t + v * x[c + 1 + i], 0)) / m[c][c];
  return x;
}

// How far off CAMS is at p (log ratio), kriged from the nearest stations. Far from all of them it
// settles on the country-wide average error. Same arithmetic as spatial() in scripts/collect.py.
function bias(near, pol) {
  const mean = data.mean[pol];
  const pts = near.filter((s) => s.r?.[pol] != null).slice(0, data.neighbours);
  if (!pts.length) return { lr: mean, d: Infinity };
  const cov = (d) => data.kernel.terms.reduce((t, [v, len]) => t + v * Math.exp(-d / len), 0);
  const w = solve(pts.map((a, i) => pts.map((b, j) => cov(km(a, b)) + (i === j ? data.kernel.noise : 0))), pts.map((s) => s.r[pol] - mean));
  return { lr: pts.reduce((t, s, i) => t + cov(s.d) * w[i], mean), d: pts[0].d };
}

function estimate(p, model) {
  const near = nearby(p);
  const nowH = Math.floor(Date.now() / 3.6e6);
  const b = Object.fromEntries(Object.keys(POLLS).map((k) => [k, bias(near, k)]));
  const hours = model.hourly.time.map((t, i) => {
    const at = new Date(`${t}+05:30`);
    const lead = Math.floor(at / 3.6e6) - nowH;
    const conc = {};
    for (const k in POLLS) {
      const raw = model.hourly[POLLS[k].field][i];
      if (raw != null) conc[k] = raw * Math.exp(data.mean[k] + (b[k].lr - data.mean[k]) * Math.exp(-Math.max(0, lead) / data.tau_h));
    }
    return { t: at, lead, conc, aqi: Object.keys(conc).length ? naqi(conc) : null };
  }).filter((h) => h.lead >= 0 && h.aqi != null);

  const cur = hours[0];
  const closest = near[0];
  const d = Math.min(b.pm25.d, b.pm10.d);
  if (closest && closest.d <= MEASURED_KM && Date.now() / 1000 - closest.t <= FRESH_H * 3600)
    return { aqi: closest.aqi, conc: closest.c, near, hours, d, source: `Measured at ${esc(closest.name)}, ${fmtKm(closest.d)} away, ${ago(closest.t)}.` };
  if (!cur) return { aqi: closest?.aqi ?? null, conc: closest?.c ?? {}, near, hours, d, source: closest ? `Forecast unavailable. Nearest reading: ${esc(closest.name)}, ${fmtKm(closest.d)}.` : "" };

  const bucket = Object.keys(data.check).map(Number).sort((x, y) => x - y).find((x) => d <= x);
  const q = data.check[bucket]?.[3];
  const range = q ? [Math.round(cur.aqi * Math.exp(-q)), Math.min(500, Math.round(cur.aqi * Math.exp(q)))] : null;
  const source = d === Infinity ? "Forecast model only; no station data right now."
    : d > 40 ? `No sensor near you: the closest is ${esc(closest.name)}, ${fmtKm(closest.d)} away. This leans on the forecast model, adjusted for how wrong it usually is in this region.`
    : `Worked out for this exact spot from the stations around it. Nearest: ${esc(closest.name)}, ${fmtKm(closest.d)}.`;
  return { aqi: cur.aqi, conc: cur.conc, near, hours, d, range, source };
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
  const quip = c?.quips[new Date().getDate() % c.quips.length];
  const cigs = Math.round(((est.conc.pm25 ?? 0) / CIGARETTE) * 2) / 2;
  hero.innerHTML = `
    <div class="top">
      <div><h1>${esc(p.name)}</h1>${p.admin ? `<p>${esc(p.admin)}</p>` : ""}</div>
      <button class="star" type="button" aria-pressed="${saved}" aria-label="${saved ? "Remove from saved" : "Save this place"}">${svgIcon("star")}</button>
    </div>
    <div class="main">
      <div class="aqi">${est.aqi ?? "--"}</div>
      <img class="face" src="faces/${face(est.aqi)}.svg" alt="${c ? esc(c.label) : "No data"}" width="150" height="150">
    </div>
    <div class="tag"><b>${c ? esc(c.label) : "No data"}</b>${est.range ? `<span class="num">likely ${est.range[0]}&ndash;${est.range[1]}</span>` : "India AQI"}${est.d > 40 && est.d !== Infinity ? `<span class="far">Rough estimate</span>` : ""}</div>
    <p class="advice">${c ? esc(quip) : "We couldn't get a reading for this spot."}</p>
    ${c ? `<ul class="tips">${c.tips.map(([i, t]) => `<li>${svgIcon(i)}${t}</li>`).join("")}</ul>` : ""}
    <div class="facts">
      ${best ? `<div class="best"><span>Best time outside</span><b>${hourLabel(best.from)}&ndash;${hourLabel(best.to)}</b><span class="num">around ${Math.round(best.v)}</span></div>` : ""}
      ${cigs >= 0.5 ? `<div class="best"><span>A day of this air</span><b>${cigs} cigarette${cigs === 1 ? "" : "s"}</b><a href="https://berkeleyearth.org/air-pollution-and-cigarette-equivalence">by PM2.5</a></div>` : ""}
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
  const rows = Object.entries(POLLS).filter(([k]) => est.conc[k] != null).map(([k, { label, who }]) => {
    const v = est.conc[k], sub = Math.round(subIndex(k, v));
    const times = v / who;
    return `<li class="${cls(sub)}"><span class="k">${label}</span><span class="track"><span class="fill" style="width:${Math.max(2, sub / 5)}%"></span></span><span class="v num">${Math.round(v)}<small>µg/m³</small></span><span class="who">${times < 1.05 ? "Within the WHO daily guideline" : `${times.toFixed(1)}× the WHO daily limit`}</span></li>`;
  }).join("");
  $("#pollutants").innerHTML = `<h2>What's in the air</h2>${rows ? `<ul class="polls">${rows}</ul>` : `<p class="note">No particle data for this spot.</p>`}`;
}

function stationRow(s, sub) {
  return `<li class="row" data-lat="${s.lat}" data-lon="${s.lon}" data-name="${esc(s.name)}" data-admin="${esc(s.city)}">${faceImg(s.aqi)}<div><div class="n">${esc(s.name)}</div><div class="s">${sub}</div></div><span class="badge num ${cls(s.aqi)}">${s.aqi}</span></li>`;
}

function renderNearby(est) {
  const rows = est.near.slice(0, 6).map((s) => stationRow(s, `${fmtKm(s.d)} · ${ago(s.t)}`)).join("");
  $("#nearby").innerHTML = `<h2>Nearest stations</h2>${rows ? `<ul class="list">${rows}</ul>` : `<p class="note">Station data is unavailable right now.</p>`}`;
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
  const names_ = { 2: "Within 2 km", 10: "2 to 10 km", 40: "10 to 40 km", 100: "40 to 100 km", 10000: "Over 100 km" };
  const spots = Object.entries(data.check).sort((x, y) => x[0] - y[0]);
  const far = spots.length ? `<h3>By distance to the nearest sensor</h3><table><thead><tr><th>Average error (AQI points)</th><th>Atmos</th><th>CAMS alone</th></tr></thead><tbody>${spots.map(([k, [, ours, cams]]) => `<tr><td>${names_[k]}</td><td class="num ${ours <= cams ? "win" : ""}">${ours}</td><td class="num ${cams < ours ? "win" : ""}">${cams}</td></tr>`).join("")}</tbody></table><p class="note">Tested by hiding real stations and estimating them from the rest, every update. The \u201clikely\u201d range is where two in three of those estimates landed.</p>` : "";
  if (!leads?.length) {
    $("#skill").innerHTML = `<h2>How good is this forecast?</h2><p class="skill lede">Every hour Atmos logs its forecast for each station and scores it when the real reading arrives, next to the raw CAMS model and a "same as now" guess. Scoring has just started; the first numbers appear after a day of data.</p>${far}`;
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
    <p class="note">${n.toLocaleString("en-IN")} forecasts scored over ${s.days.length} day${s.days.length > 1 ? "s" : ""} (${esc(s.days[0])} to ${esc(s.days.at(-1))}). Lower is better.</p>${far}`;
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
  $("#legend").innerHTML = CATS.map((c, i) => `<span class="c-${c.key}">${i === 5 ? "400+" : c.max}</span>`).join("");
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
  const q = new URLSearchParams({ latitude: p.lat, longitude: p.lon, hourly: "pm2_5,pm10", forecast_days: 5, timezone: "Asia/Kolkata" });
  let model;
  try {
    model = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?${q}`);
  } catch {
    toast("Couldn't reach the forecast service. Showing stations only.");
    model = { hourly: { time: [], pm2_5: [], pm10: [] } };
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
