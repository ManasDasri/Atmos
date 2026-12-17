import { $, cat, CATS, cls, colour, esc, hourLabel, index, ist, key, naqi, NAQI, scrub, store, subIndex, tick } from "./aqi.js";
import { choices, clock, days } from "./day.js";
import { drip, under } from "./dither.js";
import { renderFar } from "./far.js";
import { blend, km } from "./blend.js";
import { createMap } from "./map.js";
import { searchPlaces } from "./search.js";
import { liveMarble, marble } from "./orb.js";
import { canTell, link, openTell } from "./tell.js";

const POLLS = { pm25: { label: "PM2.5", who: 15 }, pm10: { label: "PM10", who: 45 } };
// The other CPCB pollutants: regional model only, shown for context and never counted in the AQI above.
const GASES = {
  no2: { label: "NO\u2082", knots: [[0, 0], [40, 50], [80, 100], [180, 200], [280, 300], [400, 400], [520, 500]], about: "Mostly traffic and power plants. Irritates the airways; highest near busy roads at rush hour." },
  o3: { label: "Ozone", knots: [[0, 0], [50, 50], [100, 100], [168, 200], [208, 300], [748, 400], [1000, 500]], about: "Forms when sunlight cooks other pollutants, so it peaks on hot afternoons." },
  so2: { label: "SO\u2082", knots: [[0, 0], [40, 50], [80, 100], [380, 200], [800, 300], [1600, 400], [2400, 500]], about: "From burning coal and heavy fuel. Can trigger asthma within minutes." },
  co: { label: "CO", scale: 1000, unit: "mg/m\u00b3", knots: [[0, 0], [1, 50], [2, 100], [10, 200], [17, 300], [34, 400], [50, 500]], about: "From anything burning without enough air: engines, stoves, open fires." },
};
const ABOUT = {
  pm25: "Particles small enough to reach deep into the lungs and blood. Smoke, exhaust and crop burning.",
  pm10: "Coarser dust from roads, construction and dry soil. Mostly caught in the nose and throat.",
};
// US EPA index on the breakpoints most global apps use.
const US = {
  pm25: [[0, 0], [12, 50], [35.5, 100], [55.5, 150], [150.5, 200], [250.5, 300], [350.5, 400], [500.5, 500]],
  pm10: [[0, 0], [55, 50], [155, 100], [255, 150], [355, 200], [425, 300], [505, 400], [605, 500]],
};
const CIGARETTE = 22; // ug/m3 of PM2.5 breathed for a day, Berkeley Earth
const MEASURED_KM = 0.5;
const CELL = 0.4; // degrees, as in scripts/collect.py
const DEFAULT = { lat: 12.9716, lon: 77.5946, name: "Bengaluru", admin: "Karnataka" };

const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 1 : 0)} km`);
const ago = (t) => {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const thisHour = () => Math.floor(Date.now() / 3.6e6);
/** Where the current hour sits in the published ones. */
const offset = () => Math.max(0, Math.min((data.stations[0]?.f.pm25?.length ?? 1) - 1, thisHour() - data.hour));
const hourOf = (f, i) => Object.fromEntries(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, v[i]]));
const lastRead = (s) => `last read ${naqi(s.c)} at ${hourLabel(ist((s.t + 1) * 3.6e6))}`; // the hour it measured has ended by then

let data = { stations: [], updated: 0, hour: 0, check: {} };
let place = null;
let map;

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

function toast(msg) {
  const t = Object.assign(document.createElement("div"), { className: "toast", role: "status", textContent: msg });
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

function nearby(p) {
  return data.stations.map((s) => ({ ...s, d: km(p, s) })).sort((a, b) => a.d - b.d);
}

/** The one answer to "what is the air like here", for now and every hour after: headline, saved chips and chart all come from this. */
function nowcast(p) {
  const near = nearby(p), first = near[0];
  if (!first) return { near, aqi: null, conc: {}, f: {}, d: Infinity };
  const measured = first.d <= MEASURED_KM && first.sure;
  const f = measured ? first.f : Object.fromEntries(Object.keys(POLLS).map((k) => [k, blend(near, k, data)]));
  const conc = hourOf(f, offset());
  return { near, measured, f, conc, aqi: naqi(conc), d: first.d };
}

function estimate(p, cell) {
  const now = nowcast(p), { near, d, f } = now, closest = near[0];
  if (!closest) return { ...now, hours: [], source: "No station data right now. It usually comes back within the hour." };
  const bucket = Object.keys(data.check).map(Number).sort((x, y) => x - y).find((x) => d <= x);
  const q = now.measured ? 0 : data.check[bucket]?.[3] ?? 0.5;
  const hours = Array.from({ length: f.pm25.length - offset() }, (_, n) => {
    const i = offset() + n, hour = data.hour + i, at = cell ? hour - cell.t0 : -1, conc = hourOf(f, i), aqi = naqi(conc);
    const sky = cell?.temp[at] == null ? null : Object.fromEntries(["temp", "hum", "wind", "rain", "mix"].map((k) => [k, cell[k][at]]));
    const gas = cell ? Object.fromEntries(Object.entries(GASES).filter(([k]) => cell[k][at] != null).map(([k, g]) => [k, cell[k][at] / (g.scale ?? 1)])) : {};
    const lead = hour - closest.t; // how far the forecast has had to reach from the last reading
    const e = Math.hypot(q, lead > 0 ? data.spread[data.leads.findIndex((l) => l >= lead)] ?? data.spread.at(-1) : 0);
    const [lo, hi] = e ? [Math.round(aqi * Math.exp(-e)), Math.min(500, Math.round(aqi * Math.exp(e)))] : [];
    return { t: ist(hour * 3.6e6), lead: n, conc, aqi, gas, sky, lo, hi };
  });
  const alone = !closest.sure && d <= MEASURED_KM;
  const odd = !now.measured && !alone && d <= 10 && cat(closest.aqi) !== cat(now.aqi) && Math.abs(Math.log(closest.aqi / now.aqi)) > 0.3;
  const source = (now.measured ? `From the sensor at ${esc(closest.name)}, ${fmtKm(d)} away. It ${lastRead(closest)}; this brings it up to the current hour.`
    : alone ? `The sensor at ${esc(closest.name)} ${lastRead(closest)}, far below everything around it, so this leans on its neighbours too.`
    : d > 40 ? `No sensor near you: the closest is ${esc(closest.name)}, ${fmtKm(d)} away, so treat this as a rough guide.`
    : `Worked out for this spot and this hour from the stations around it. The nearest is ${esc(closest.name)}, ${fmtKm(d)} away.`)
    + (odd ? ` It's at about ${closest.aqi}, well ${closest.aqi > now.aqi ? "above" : "below"} the others around, so the air may change street to street.` : "")
    + (thisHour() - data.hour > 3 ? ` Atmos last heard from the stations ${ago(data.updated)}.` : "");
  return { ...now, hours, lo: hours[0].lo, hi: hours[0].hi, source };
}

const svgIcon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;

const timeNow = () => ist(Date.now()).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

function renderHero(p, est) {
  const c = est.aqi == null ? null : cat(est.aqi);
  const saved = savedPlaces().some((s) => same(s, p));
  const quip = c?.quips[ist(Date.now()).getDate() % c.quips.length] ?? "We couldn't get a reading for this spot.";
  const hero = $("#hero");
  hero.className = cls(est.aqi);
  hero.innerHTML = `
    <div class="place">
      <div><h1>${esc(p.name)}</h1>${p.admin ? `<p>${esc(p.admin)}</p>` : ""}</div>
      ${canTell(est) ? `<button class="icon tell" type="button" aria-label="Tell someone" title="Tell someone">${svgIcon("share")}</button>` : ""}
      <button class="icon star" type="button" aria-pressed="${saved}" aria-label="${saved ? "Remove from saved" : "Save this place"}">${svgIcon("star")}</button>
    </div>
    <p class="clock">Right now, <time>${timeNow()}</time></p>
    <div class="reading">
      <div class="aqi" aria-label="India AQI ${est.aqi ?? "unavailable"}">${est.aqi ?? "--"}</div>
      <p class="cat"><b>${c ? esc(c.label) : "No data"}</b>${est.lo != null ? `<span>likely ${est.lo}&ndash;${est.hi}</span>` : ""}${est.d > 40 && est.d !== Infinity ? "<span>rough estimate</span>" : ""}</p>
      <div class="orb"></div>
    </div>
    <p class="quip">${esc(quip)}</p>
    ${c ? `<ul class="tips">${c.tips.map(([i, t]) => `<li>${svgIcon(i)}${t}</li>`).join("")}</ul>` : ""}
    <p class="note">${est.source}</p>`;
  hero.querySelector(".star").onclick = () => toggleSaved(p);
  hero.querySelector(".tell")?.addEventListener("click", () => openTell(p, est, data.updated));
  document.title = est.aqi == null ? "Atmos" : `${est.aqi} · ${p.name} · Atmos`;
  liveMarble(hero.querySelector(".orb"), key(est.aqi), est.aqi);
  $(".brand img").src = marble(key(est.aqi));
  if (c) drip($("#drip"), colour(est.aqi), Math.min(1, est.aqi / 400));
}

function smooth(pts) {
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] || pts[i], pts[i], pts[i + 1], pts[i + 2] || pts[i + 1]];
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

const atTime = (h) => (h.lead ? `at ${when(h)}` : "now");
const when = (h) => `${hourLabel(h.t)} ${h.t.toLocaleDateString("en-IN", { weekday: "short" })}`;

function weatherLine(peak) {
  const w = peak.sky;
  if (!w || w.wind == null) return "";
  if (w.rain >= 0.5) return ` Rain is forecast at the worst hour, which can wash some of it out.`;
  if (w.wind < 8 && w.mix != null && w.mix < 300) return ` At the worst hour the wind drops to ${Math.round(w.wind)} km/h and the air only mixes up to about ${Math.round(w.mix)} m, so pollution stays near the ground.`;
  return "";
}

function renderHours(est) {
  const hrs = est.hours.slice(0, 48);
  const peak = hrs.reduce((a, b) => (b.aqi > a.aqi ? b : a), hrs[0]);
  const low = hrs.reduce((a, b) => (b.aqi < a.aqi ? b : a), hrs[0]);
  const soon = days(est)[0], slots = soon ? choices(soon) : [];
  const box = $("#hours");
  box.innerHTML = `
    <h2>Next 48 hours</h2><p class="note">Worst ${atTime(peak)} (${peak.aqi}), cleanest ${atTime(low)} (${low.aqi}).${weatherLine(peak)}</p>
    <div class="readout"></div>
    <div class="chart" role="slider" tabindex="0" aria-label="Hour of the forecast" aria-valuemin="0" aria-valuemax="${hrs.length - 1}">
      <canvas></canvas><svg aria-hidden="true"></svg><div class="marks" aria-hidden="true"></div><i class="cross"></i><i class="rider"></i>
    </div>
    ${slots.length ? `<h3>Best time to be out ${soon.today ? "today" : "tomorrow"}</h3><div class="slots">${slots.map((c) => `<button type="button" class="${cls(soon.hours[c.start].aqi)}" data-i="${soon.hours[c.start].lead}"><span>${c.part}</span><b>${clock(c.start)}</b><em>AQI ${soon.hours[c.start].aqi}</em></button>`).join("")}</div>` : ""}`;
  const chart = box.querySelector(".chart"), W = chart.clientWidth, H = chart.clientHeight;
  if (!W) return;
  const L = 22, R = 22, T = 34, B = 30;
  let lo = Math.min(...hrs.map((h) => h.lo ?? h.aqi)), hi = Math.max(...hrs.map((h) => h.hi ?? h.aqi));
  const pad = Math.max(6, (70 - (hi - lo)) / 2);
  lo = Math.max(0, lo - pad); hi = Math.min(520, hi + pad);
  const x = (i) => L + (i * (W - L - R)) / (hrs.length - 1);
  const y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const pts = hrs.map((h, i) => [x(i), y(h.aqi)]);
  const band = hrs[0].lo == null ? "" : `<path class="band" d="${smooth(hrs.map((h, i) => [x(i), y(h.hi)]))} L${smooth(hrs.map((h, i) => [x(i), y(h.lo)]).reverse()).slice(1)}Z"/>`;
  const lines = CATS.slice(0, 5).filter((c) => c.max > lo && c.max < hi);
  chart.querySelector("svg").innerHTML = `${lines.map((c) => `<line x1="0" x2="${W}" y1="${y(c.max)}" y2="${y(c.max)}"/>`).join("")}${band}<path class="line" d="${smooth(pts)}"/>`;
  chart.querySelector(".marks").innerHTML = lines.map((c) => `<span class="lvl" style="top:${y(c.max)}px">${c.max}</span>`).join("")
    + hrs.map((h, i) => (i && h.t.getHours() % (W < 520 ? 12 : 6) === 0 && x(i) > 62 && x(i) < W - 18 ? `<span class="tick${h.t.getHours() ? "" : " day"}" style="left:${x(i)}px">${h.t.getHours() ? hourLabel(h.t) : h.t.toLocaleDateString("en-IN", { weekday: "short" })}</span>` : "")).join("")
    + `<span class="tick day" style="left:${x(0)}px">Now</span>`;
  under(chart.querySelector("canvas"), pts, hrs.map((h) => colour(h.aqi)));

  const read = box.querySelector(".readout"), rider = chart.querySelector(".rider"), cross = chart.querySelector(".cross");
  let at = -1;
  const show = (i) => {
    i = Math.max(0, Math.min(hrs.length - 1, i));
    if (i === at) return;
    if (at >= 0) tick();
    at = i;
    const h = hrs[i], w = h.sky;
    rider.className = `rider ${cls(h.aqi)}`;
    rider.style.left = cross.style.left = `${pts[i][0]}px`;
    rider.style.top = `${pts[i][1]}px`;
    chart.setAttribute("aria-valuenow", i);
    chart.setAttribute("aria-valuetext", `${when(h)}, AQI ${h.aqi}, ${cat(h.aqi).label}`);
    const bits = [
      ...Object.entries(POLLS).filter(([k]) => h.conc[k] != null).map(([k, p]) => [p.label, `${Math.round(h.conc[k])} <small>µg/m³</small>`]),
      w?.temp != null && ["Temp", `${Math.round(w.temp)}°`],
      w?.wind != null && ["Wind", `${Math.round(w.wind)} <small>km/h</small>`],
      w?.hum != null && ["Humidity", `${Math.round(w.hum)}%`],
    ].filter(Boolean);
    read.className = `readout ${cls(h.aqi)}`;
    read.innerHTML = `<div class="at"><span>${i ? when(h) : "Now"}</span><b class="num">${h.aqi}</b><em>${cat(h.aqi).label}</em>${h.lo != null ? `<span>likely ${h.lo}&ndash;${h.hi}</span>` : ""}</div><dl>${bits.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  };
  scrub(chart, (px) => show(Math.round(((px - chart.getBoundingClientRect().left - L) / (W - L - R)) * (hrs.length - 1))), () => show(0));
  chart.onkeydown = (e) => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, PageDown: at - 6, PageUp: at + 6, Home: 0, End: hrs.length - 1 }[e.key];
    if (to != null) { e.preventDefault(); show(to); }
  };
  for (const b of box.querySelectorAll(".slots button")) b.onclick = () => show(+b.dataset.i);
  show(0);
}

function renderAir(est) {
  const gas = est.hours[0]?.gas ?? {};
  const row = (label, v, unit, idx, about, src) => `<li><details class="${cls(idx)}"><summary><span>${label}</span><span class="meter"><i style="width:${Math.min(100, idx / 4)}%"></i></span><span class="num">${v} <small>${unit}</small></span></summary><p>${about} ${src}</p></details></li>`;
  const num = (v) => (v < 10 ? v.toFixed(1) : Math.round(v));
  const pm = Object.entries(POLLS).filter(([k]) => est.conc[k] != null).map(([k, p]) => {
    const idx = Math.round(subIndex(NAQI[k], est.conc[k]));
    return row(p.label, num(est.conc[k]), "µg/m³", idx, ABOUT[k], `On its own this is an index of ${idx}. The WHO daily guideline is ${p.who} µg/m³.`);
  });
  const rest = Object.entries(GASES).filter(([k]) => gas[k] != null).map(([k, g]) => {
    const idx = Math.round(subIndex(g.knots, gas[k]));
    return row(g.label, num(gas[k]), g.unit ?? "µg/m³", idx, g.about, `About ${idx} on the index. This is the regional model's figure, not checked against stations, so it isn't counted in the AQI above.`);
  });
  const cigs = Math.round(((est.conc.pm25 ?? 0) / CIGARETTE) * 2) / 2;
  const us = Object.keys(est.conc).length ? index(US, est.conc) : null;
  const now = est.aqi == null ? null : cat(est.aqi);
  $("#air").innerHTML = `<h2>What's in the air</h2><p class="note">${cigs >= 0.5 ? `A full day of this is like <b>${cigs} cigarette${cigs === 1 ? "" : "s"}</b>, <a href="https://berkeleyearth.org/air-pollution-and-cigarette-equivalence">going by PM2.5</a>. ` : ""}Tap one to see what it is.</p><ul class="air">${pm.join("")}</ul>${rest.length ? `<details class="more"><summary>Gases, from the regional model</summary><ul class="air">${rest.join("")}</ul></details>` : ""}
    <details class="more"><summary>What the number means</summary>
    <div class="scale" role="group" aria-label="AQI levels">${CATS.map((c, i) => `<button type="button" class="c-${c.key}" data-i="${i}" aria-pressed="${c === now}"><i></i><span>${i ? CATS[i - 1].max + 1 : 0}${i === 5 ? "+" : `&ndash;${c.max}`}</span></button>`).join("")}</div>
    <p class="meaning" aria-live="polite"></p>
    ${us != null ? `<p class="note">On the US scale this same air reads about <b>${us}</b>. That's why apps disagree: India and the US score identical air differently.</p>` : ""}</details>`;
  const buttons = [...document.querySelectorAll(".scale button")];
  const pick = (i) => {
    buttons.forEach((b, j) => b.setAttribute("aria-pressed", i === j));
    $(".meaning").innerHTML = `<b>${CATS[i].label}${CATS[i] === now ? ", right now" : ""}.</b> ${CATS[i].means}`;
  };
  buttons.forEach((b, i) => { b.onclick = () => pick(i); });
  pick(now ? CATS.indexOf(now) : 0);
}

function stationRow(s, sub) {
  return `<li class="row" data-lat="${s.lat}" data-lon="${s.lon}" data-name="${esc(s.name)}" data-admin="${esc(s.city)}"><div><div class="n">${esc(s.name)}</div><div class="s">${sub}</div></div><span class="badge num ${cls(s.aqi)}">${s.aqi}</span></li>`;
}

function renderNearby(est) {
  const rows = est.near.slice(0, 5).map((s) => stationRow(s, `${fmtKm(s.d)} · ${lastRead(s)}`)).join("");
  $("#nearby").innerHTML = rows ? `<details class="more"><summary>Nearest stations</summary><ul class="list">${rows}</ul></details>` : "";
}

function renderIndia() {
  if (!data.stations.length) return;
  const by = new Map();
  for (const s of data.stations) {
    if (!s.city || !s.sure) continue;
    if (!by.has(s.city)) by.set(s.city, []);
    by.get(s.city).push(s);
  }
  const cities = [...by].map(([city, ss]) => {
    const aqi = Math.round(ss.reduce((a, s) => a + s.aqi, 0) / ss.length);
    const c = ss.reduce((a, s) => ({ lat: a.lat + s.lat / ss.length, lon: a.lon + s.lon / ss.length }), { lat: 0, lon: 0 });
    return { name: city.replace(/^\((.*)\)$/, "$1"), city: "", aqi, lat: c.lat, lon: c.lon, n: ss.length };
  }).sort((a, b) => b.aqi - a.aqi);
  // The number you'd get by opening the city. Only worked out for the few that could make the list.
  const top = (arr) => arr.slice(0, 12).map((c) => ({ ...c, aqi: nowcast(c).aqi })).sort((a, b) => (b.aqi - a.aqi) * Math.sign(arr[0].aqi - arr.at(-1).aqi)).slice(0, 6);
  const list = (arr) => `<ul class="list">${arr.map((c) => stationRow(c, `${c.n} station${c.n > 1 ? "s" : ""}`)).join("")}</ul>`;
  $("#india").innerHTML = `<h2>India right now</h2><p class="note">${data.stations.length} stations, updated ${ago(data.updated)}.</p>
    <div class="india-cols"><div><h3>Most polluted</h3>${list(top(cities))}</div><div><h3>Cleanest</h3>${list(top(cities.reverse()))}</div></div>`;
}

async function renderSkill() {
  if (!data.tested) return;
  const live = await getJSON("data/skill.json").catch(() => null);
  const scored = live?.leads["24"] ? Object.fromEntries(Object.entries(live.leads).map(([l, m]) => [l, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.mae]))])) : null;
  const leads = scored ?? Object.fromEntries([1, 6, 24, 48].map((l) => [l, data.tested[l]]));
  const table = (first, heads, rows) => `<table><thead><tr><th>${first}</th>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const names = { atmos: "Atmos", persistence: "Same as now", cams: "CAMS model alone" };
  const rows = Object.entries(names).map(([m, name]) => `<tr><td>${name}</td>${Object.values(leads).map((v) => `<td class="num ${v[m] === Math.min(...Object.values(v)) ? "win" : ""}">${v[m]}</td>`).join("")}</tr>`);
  const n = scored && Math.max(...Object.values(live.leads).map((m) => m.atmos.n));
  const near = { 2: "Within 2 km", 10: "2 to 10 km", 40: "10 to 40 km", 100: "40 to 100 km", 10000: "Over 100 km" };
  const spots = Object.entries(data.check).sort((x, y) => x[0] - y[0]).map(([k, [, ours, other]]) => `<tr><td>${near[k]}</td><td class="num ${ours <= other ? "win" : ""}">${ours}</td><td class="num ${other < ours ? "win" : ""}">${other}</td></tr>`);
  $("#skill").innerHTML = `<h2>How good is this forecast?</h2><p class="note">A day ahead, Atmos is off by ${leads[24].atmos} AQI points on average. Assuming nothing changes is off by ${leads[24].persistence}.</p>
    <details class="more"><summary>See the scores</summary>${table("Average error (AQI points)", Object.keys(leads).map((l) => `${l} h ahead`), rows)}
    <p class="note">${scored ? `${n.toLocaleString("en-IN")} live forecasts scored over ${live.days.length} day${live.days.length > 1 ? "s" : ""}, each against the reading that followed.` : "From a test on 14 September to 12 December 2026, learning only from earlier months. Live scores replace these after a day of running."} Lower is better.</p>
    ${spots.length ? `<h3>By distance to the nearest sensor</h3>${table("Average error now", ["Atmos", "Nearest station"], spots)}<p class="note">Tested every hour by hiding real stations and estimating them from the rest. The \u201clikely\u201d range is where two in three of those estimates landed.</p>` : ""}</details>`;
}

function initMap() {
  map = createMap($("#map"), {
    onPick({ lat, lon, name, city, station }) {
      setPlace({ lat, lon, name, admin: station ? city : `${lat.toFixed(3)}, ${lon.toFixed(3)}` });
      setView("now");
    },
  });
  $("#legend").innerHTML = CATS.map((c, i) => `<span class="c-${c.key}">${i === 5 ? "400+" : c.max}</span>`).join("");
}

async function setPlace(p) {
  p.mine ||= p.name === "Your location"; // saved by a version that didn't mark it
  place = p;
  renderSaved();
  store("atmos:place", JSON.stringify(p));
  history.replaceState(null, "", p.mine ? "./" : link(p)); // your own spot stays out of the address bar
  map.setPlace(p);
  const grid = (v) => (Math.round(v / CELL) * CELL).toFixed(1);
  const cell = await getJSON(`data/grid/${grid(p.lat)}_${grid(p.lon)}.json?t=${data.updated}`).catch(() => null);
  if (place !== p) return;
  if (!cell) toast("Couldn't load the forecast for this spot. Showing the latest readings.");
  renderPlace(p, estimate(p, cell));
}

let shown = null;
function renderPlace(p, est) {
  shown = [p, est];
  renderHero(p, est);
  if (est.hours.length > 1) renderHours(est);
  else $("#hours").innerHTML = "";
  renderAir(est);
  renderNearby(est);
}

const same = (a, b) => a.lat === b.lat && a.lon === b.lon && a.name === b.name;
function savedPlaces() {
  try { return JSON.parse(localStorage.getItem("atmos:saved")) || []; } catch { return []; }
}

function toggleSaved(p) {
  const list = savedPlaces();
  const i = list.findIndex((s) => same(s, p));
  if (i >= 0) list.splice(i, 1); else list.push({ lat: p.lat, lon: p.lon, name: p.name, admin: p.admin, mine: p.mine });
  store("atmos:saved", JSON.stringify(list.slice(-8)));
  renderSaved();
  setPlace(p);
}

function renderSaved() {
  const list = savedPlaces();
  $("#saved").innerHTML = list.length === 1 && place && same(list[0], place) ? "" : list.map((p, i) => {
    const { aqi } = nowcast(p);
    return `<button class="chip ${place && same(place, p) ? "on" : ""}" type="button" data-i="${i}"><span class="sq num ${cls(aqi)}">${aqi ?? "--"}</span>${esc(p.name)}</button>`;
  }).join("");
}

function syncThemeColor() {
  const dark = document.documentElement.dataset.theme === "dark";
  $("#theme").innerHTML = svgIcon(dark ? "sun" : "moon");
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).backgroundColor;
}

function setView(v) {
  document.body.dataset.view = v;
  for (const b of document.querySelectorAll(".tabs button")) b.toggleAttribute("aria-current", b.dataset.tab === v);
  document.querySelector(".tabs [aria-current]")?.setAttribute("aria-current", "page");
  scrollTo({ top: 0 });
  if (v === "now" && shown) renderPlace(...shown);
  if (v === "india") showIndia();
}

function showIndia() {
  renderIndia();
  if (place) renderFar(place, nowcast(place).aqi, data.stations);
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
    setPlace({ lat: r.lat, lon: r.lon, name: r.name, admin: r.admin });
    setView("now");
  };
  $("#q").addEventListener("input", (e) => {
    clearTimeout(timer);
    const q = e.target.value.trim();
    results = [];
    if (q.length < 2) { $("#results").hidden = true; return; }
    timer = setTimeout(async () => {
      const found = await searchPlaces(q);
      if ($("#q").value.trim() !== q) return; // cleared, picked or retyped meanwhile
      results = found;
      $("#results").innerHTML = results.length
        ? results.map((r, i) => `<li role="option" data-i="${i}">${esc(r.name)}<small>${esc(r.admin)}</small></li>`).join("")
        : `<li aria-disabled="true">No match in India</li>`;
      $("#results").hidden = false;
    }, 100);
  });
  $("#results").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-i]");
    if (li) pick(results[+li.dataset.i]);
  });
  $("#search").addEventListener("submit", async (e) => {
    e.preventDefault();
    const top = results[0] ?? (await searchPlaces($("#q").value.trim()))[0]; // Enter can beat the list
    if (top) pick(top);
  });

  $("#theme").onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    store("atmos:theme", t);
    syncThemeColor();
    if (shown) renderPlace(...shown);
  };

  $("#locate").onclick = () => {
    if (!navigator.geolocation) return toast("Location isn't available in this browser.");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const p = { lat: coords.latitude, lon: coords.longitude };
        const s = nearby(p)[0];
        setPlace({ ...p, mine: true, name: "Your location", admin: s ? `Near ${s.name}${s.city ? ", " + s.city : ""}` : "" });
        setView("now");
      },
      (err) => toast(err.code === 1 ? "Location permission was denied. Search for a place instead." : "Couldn't find your location. Try again, or search for a place."),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };
}

function initialPlace() {
  try {
    const [lat, lon, ...name] = decodeURIComponent(location.hash.slice(1)).split(",");
    if (name.length && +lat > 6 && +lat < 38 && +lon > 67 && +lon < 98) return { lat: +lat, lon: +lon, name: name.join(",") };
  } catch { /* a link cut short */ }
  try { return JSON.parse(localStorage.getItem("atmos:place")) || DEFAULT; } catch { return DEFAULT; }
}

async function refresh() {
  try {
    data = await getJSON(`data/now.json?t=${Math.floor(Date.now() / 6e5)}`);
  } catch {
    toast("Station data is unavailable right now.");
  }
  if (thisHour() - data.hour >= (data.stations[0]?.f.pm25.length ?? 0)) data.stations = []; // the forecast has run out: say so, don't stretch it
  for (const s of data.stations) s.aqi = naqi(hourOf(s.f, offset()));
  // A sensor far cleaner than everything around it may be right, or broken: where that happens its neighbours get a say.
  for (const s of data.stations) s.sure = s.near == null || s.near <= 2 * s.aqi + 20;
  for (const s of data.stations.filter((s) => !s.sure)) s.lean = nowcast(s).aqi;
  for (const s of data.stations) s.aqi = s.lean ?? s.aqi;
  map.setStations(data.stations, colour);
  renderSaved();
}

let width = innerWidth;
addEventListener("resize", () => { // phones also fire this when the address bar or keyboard moves
  if (innerWidth === width) return;
  width = innerWidth;
  if (shown) renderPlace(...shown);
});
initMap();
wireUI();
syncThemeColor();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
await refresh();
setPlace(initialPlace());
renderSkill();
let checked = Date.now();
async function update() {
  const time = $(".clock time");
  if (time) time.textContent = timeNow();
  const newHour = thisHour() !== Math.floor(checked / 3.6e6);
  if (document.hidden || (!newHour && Date.now() - checked < 10 * 60 * 1000)) return;
  checked = Date.now();
  await refresh();
  setPlace(place);
  if (document.body.dataset.view === "india") showIndia();
}
setInterval(update, 5 * 1000);
document.addEventListener("visibilitychange", update);
addEventListener("hashchange", () => { setPlace(initialPlace()); setView("now"); }); // a shared link opened while Atmos is already running
