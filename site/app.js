import { bars, drip, under } from "./dither.js";
import { forecast, km, lastDay } from "./forecast.js";
import { createMap } from "./map.js";
import { searchPlaces } from "./search.js";
import { liveMarble, marble } from "./orb.js";

const CATS = [
  { max: 50, key: "good", label: "Good", means: "Minimal impact. Nothing to change.",
    tips: [["run", "Get outside"], ["window", "Windows open"]],
    quips: ["Breathe in. No, properly. You don't get many of these.", "Air so clean it feels like a billing error.", "Skip the gym. Outside is free and, for once, good for you."] },
  { max: 100, key: "satisfactory", label: "Satisfactory", means: "Sensitive people may notice minor breathing discomfort.",
    tips: [["run", "Run as usual"], ["window", "Windows open"]],
    quips: ["Not hill-station air, but nobody's filing a complaint.", "Good enough for chai on the balcony. Possibly two.", "Your lungs have left a four-star review."] },
  { max: 200, key: "moderate", label: "Moderate", means: "Uncomfortable for people with asthma, lung or heart disease, children and older adults.",
    tips: [["mask", "N95 if you have asthma"], ["run", "Keep workouts short"]],
    quips: ["Your lungs said \u201ctheek hai\u201d in the tone your mother uses.", "The air got a C+. It did not study.", "Great day for looking at your running shoes."] },
  { max: 300, key: "poor", label: "Poor", means: "Most people feel it in their breathing after long exposure.",
    tips: [["mask", "N95 outside"], ["run", "Exercise indoors"], ["window", "Windows shut"]],
    quips: ["Your hanky is not a mask. Your dupatta is not a mask. We've been over this.", "The morning walk group has moved to WhatsApp.", "Best enjoyed through an N95. Pairs well with staying in."] },
  { max: 400, key: "verypoor", label: "Very poor", means: "Long exposure can cause respiratory illness, worse with lung or heart disease.",
    tips: [["mask", "N95, no excuses"], ["home", "Skip the outing"], ["window", "Windows shut"], ["fan", "Purifier on"]],
    quips: ["You can see the air. That's not a feature.", "Somewhere, an air purifier is asking for a raise.", "Only go out for things you'd do with a cigarette in your mouth."] },
  { max: Infinity, key: "severe", label: "Severe", means: "Affects healthy people and seriously harms those with lung or heart disease, even during light activity.",
    tips: [["home", "Stay in"], ["mask", "N95 if you must go"], ["window", "Seal the windows"], ["fan", "Purifier on high"]],
    quips: ["The air is now technically a snack. Don't.", "Even the pigeons called in sick.", "Get it delivered, and tip double. They're the ones breathing this."] },
];
// CPCB National AQI: [ug/m3, index] knots. scripts/collect.py carries the same table.
const NAQI = {
  pm25: [[0, 0], [30, 50], [60, 100], [90, 200], [120, 300], [250, 400], [380, 500]],
  pm10: [[0, 0], [50, 50], [100, 100], [250, 200], [350, 300], [430, 400], [510, 500]],
};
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

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cat = (aqi) => CATS.find((c) => aqi <= c.max);
const key = (aqi) => (aqi == null ? "unknown" : cat(aqi).key);
const faceImg = (aqi, alt = "") => `<img src="${marble(key(aqi))}" alt="${esc(alt)}" width="72" height="72">`;
const cls = (aqi) => (aqi == null ? "" : `c-${cat(aqi).key}`);
const fmtKm = (d) => (d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 1 : 0)} km`);
const ago = (t) => {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const hourLabel = (d) => d.toLocaleTimeString("en-IN", { hour: "numeric", hour12: true }).replace(" ", "").toLowerCase();

let data = { stations: [], updated: 0, check: {} };
let model;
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

function subIndex(k, c) {
  for (let i = 1; i < k.length; i++) {
    const [x0, y0] = k[i - 1], [x1, y1] = k[i];
    if (c <= x1) return y0 + ((y1 - y0) * (c - x0)) / (x1 - x0);
  }
  return 500;
}
const index = (table, conc) => Math.round(Math.max(...Object.entries(conc).map(([p, c]) => subIndex(table[p], c))));
const naqi = (conc) => index(NAQI, conc);

/** The one answer to "what is the air like here": headline, saved chips and forecast all start from this. */
function nowcast(p) {
  const near = nearby(p), first = near[0];
  if (!first) return { near, aqi: null, conc: {}, day: {}, d: Infinity };
  const measured = first.d <= MEASURED_KM && first.c.pm25 != null; // PM10 alone understates the AQI
  const day = measured ? first.h : Object.fromEntries(Object.keys(POLLS).map((k) => [k, lastDay(near, k, data)]).filter(([, v]) => v));
  const conc = measured ? first.c : Object.fromEntries(Object.entries(day).map(([k, v]) => [k, v[0]]));
  return { near, measured, conc, day, aqi: naqi(conc), d: first.d, hour: data.hour };
}

function estimate(p, cell) {
  const now = nowcast(p), { near, d, day, hour } = now, closest = near[0];
  if (!closest) return { ...now, hours: [], past: [], source: "No station data right now. It usually comes back within the hour." };
  const bucket = Object.keys(data.check).map(Number).sort((x, y) => x - y).find((x) => d <= x);
  const q = now.measured ? 0 : data.check[bucket]?.[3] ?? 0.5;
  const likely = (aqi, e) => (e ? [Math.round(aqi * Math.exp(-e)), Math.min(500, Math.round(aqi * Math.exp(e)))] : null);
  const at = (lead, conc) => {
    const i = cell ? hour + lead - cell.t0 : -1, aqi = naqi(conc);
    const sky = cell?.temp[i] == null ? null : Object.fromEntries(["temp", "hum", "wind", "rain", "mix"].map((k) => [k, cell[k][i]]));
    const gas = cell ? Object.fromEntries(Object.entries(GASES).filter(([k]) => cell[k][i] != null).map(([k, g]) => [k, cell[k][i] / (g.scale ?? 1)])) : {};
    const s = lead > 0 ? model.spread[Math.max(0, model.leads.findIndex((l) => l >= lead))] : 0;
    const [lo, hi] = likely(aqi, Math.hypot(q, s)) ?? [];
    return { t: new Date((hour + lead) * 3.6e6), lead, conc, aqi, gas, sky, lo, hi };
  };
  const past = Array.from({ length: 23 }, (_, i) => at(i - 23, Object.fromEntries(Object.entries(day).map(([k, v]) => [k, v[23 - i]]))));
  const hours = [at(0, now.conc)];
  for (let lead = Math.max(1, Math.floor(Date.now() / 3.6e6) - hour + 1); cell; lead++) {
    const conc = Object.fromEntries(Object.keys(day).map((k) => [k, forecast(day[k], cell, k, hour, lead, model)]));
    if (Object.values(conc).some((v) => v == null)) break;
    hours.push(at(lead, conc));
  }
  const odd = !now.measured && d <= 10 && cat(closest.aqi) !== cat(now.aqi) && Math.abs(Math.log(closest.aqi / now.aqi)) > 0.3;
  const source = (now.measured ? `Measured at ${esc(closest.name)}, ${fmtKm(d)} away, ${ago(closest.t + 3600)}.`
    : d > 40 ? `No sensor near you: the closest is ${esc(closest.name)}, ${fmtKm(d)} away, so treat this as a rough guide.`
    : `Worked out for this exact spot from the stations around it. Nearest: ${esc(closest.name)}, ${fmtKm(d)}.`)
    + (odd ? ` That one reads ${closest.aqi}, well ${closest.aqi > now.aqi ? "above" : "below"} the others in the region, so conditions may vary street to street.` : "")
    + (Date.now() / 1000 - data.updated > 4 * 3600 ? ` These readings are from ${ago(data.updated)}.` : "");
  return { ...now, hours, past, range: likely(now.aqi, q), source };
}

/** The waking hours of the next day and a half, and the one with the least PM2.5. The hero and the planner both use it. */
function outdoors({ hours }) {
  const open = hours.slice(0, 36).filter((h) => h.conc.pm25 != null && h.t.getHours() >= 5 && h.t.getHours() <= 22);
  return { open, best: open.length < 6 ? null : open.reduce((a, b) => (b.conc.pm25 < a.conc.pm25 ? b : a)) };
}

/** Touch, pen and mouse in one: calls at(clientX) while scrubbing. Touch keeps the last reading when the finger lifts; a mouse lets go on leaving. */
function scrub(el, at, reset) {
  el.onpointerdown = (e) => { if (e.pointerType !== "mouse") el.setPointerCapture(e.pointerId); at(e.clientX); };
  el.onpointermove = (e) => at(e.clientX);
  el.onpointerleave = (e) => e.pointerType === "mouse" && reset();
}
const tick = () => matchMedia("(pointer: coarse)").matches && navigator.userActivation?.hasBeenActive && navigator.vibrate?.(4);

const svgIcon = (id) => `<svg class="ic"><use href="#i-${id}"/></svg>`;
const dayName = (d, i) => (i === 0 ? "Today" : d.toLocaleDateString("en-IN", { weekday: "short" }));

const colour = (aqi) => getComputedStyle(document.documentElement).getPropertyValue(`--${cat(aqi).key}`).trim();

function renderHero(p, est) {
  const c = est.aqi == null ? null : cat(est.aqi);
  const { best } = outdoors(est);
  const saved = savedPlaces().some((s) => same(s, p));
  const quip = c?.quips[new Date().getDate() % c.quips.length] ?? "We couldn't get a reading for this spot.";
  const cigs = Math.round(((est.conc.pm25 ?? 0) / CIGARETTE) * 2) / 2;
  const cells = [
    best && ["Best time out", best.lead ? when(best) : "Right now", `AQI around ${best.aqi}`],
    cigs >= 0.5 && ["A day of this is like", `${cigs} cigarette${cigs === 1 ? "" : "s"}`, `<a href="https://berkeleyearth.org/air-pollution-and-cigarette-equivalence">going by PM2.5</a>`],
    ...Object.entries(POLLS).filter(([k]) => est.conc[k] != null).map(([k, { label, who }]) => {
      const times = est.conc[k] / who;
      return [label, `${Math.round(est.conc[k])} <small>µg/m³</small>`, times < 1.05 ? "Within the WHO guideline" : `${times.toFixed(1)}× the WHO guideline`];
    }),
  ].filter(Boolean);
  const hero = $("#hero");
  hero.className = cls(est.aqi);
  hero.innerHTML = `
    <div class="place">
      <div><h1>${esc(p.name)}</h1>${p.admin ? `<p>${esc(p.admin)}</p>` : ""}</div>
      <button class="icon star" type="button" aria-pressed="${saved}" aria-label="${saved ? "Remove from saved" : "Save this place"}">${svgIcon("star")}</button>
    </div>
    <div class="reading">
      <div class="aqi" aria-label="India AQI ${est.aqi ?? "unavailable"}">${est.aqi ?? "--"}</div>
      <p class="cat"><b>${c ? esc(c.label) : "No data"}</b>${est.range ? `<span>likely ${est.range[0]}&ndash;${est.range[1]}</span>` : ""}${est.d > 40 && est.d !== Infinity ? "<span>rough estimate</span>" : ""}</p>
      <div class="orb"></div>
    </div>
    <p class="quip">${esc(quip)}</p>
    ${c ? `<ul class="tips">${c.tips.map(([i, t]) => `<li>${svgIcon(i)}${t}</li>`).join("")}</ul>` : ""}
    <dl class="cells">${cells.map(([k, v, n]) => `<div><dt>${k}</dt><dd>${v}</dd><dd class="sub">${n}</dd></div>`).join("")}</dl>
    <p class="note">${est.source}</p>`;
  hero.querySelector(".star").onclick = () => toggleSaved(p);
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

const atTime = (h) => (h.lead ? `at ${when(h)}` : "now"); // hour 0 is the latest reading, an hour or two old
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
  const box = $("#hours");
  box.innerHTML = `
    <h2>Next 48 hours</h2><p class="note">Worst ${atTime(peak)} (${peak.aqi}), cleanest ${atTime(low)} (${low.aqi}).${weatherLine(peak)}</p>
    <div class="readout"></div>
    <div class="chart" role="slider" tabindex="0" aria-label="Hour of the forecast" aria-valuemin="0" aria-valuemax="${hrs.length - 1}">
      <canvas></canvas><svg aria-hidden="true"></svg><div class="marks" aria-hidden="true"></div><i class="cross"></i><img class="rider" alt="" width="44" height="44">
    </div>`;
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
    rider.src = marble(key(h.aqi));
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
  const us = Object.keys(est.conc).length ? index(US, est.conc) : null;
  const now = est.aqi == null ? null : cat(est.aqi);
  $("#air").innerHTML = `<h2>What's in the air</h2><p class="note">Tap any of them for what it is and where it comes from.</p><ul class="air">${[...pm, ...rest].join("")}</ul>
    <h3>Reading the number</h3>
    <div class="scale" role="group" aria-label="AQI levels">${CATS.map((c, i) => `<button type="button" class="c-${c.key}" data-i="${i}" aria-pressed="${c === now}"><img src="${marble(c.key)}" alt="" width="64" height="64"><span>${i ? CATS[i - 1].max + 1 : 0}${i === 5 ? "+" : `&ndash;${c.max}`}</span></button>`).join("")}</div>
    <p class="meaning" aria-live="polite"></p>
    ${us != null ? `<p class="note">On the US scale this same air reads about <b>${us}</b>. That's why apps disagree: India and the US score identical air differently.</p>` : ""}`;
  const buttons = [...document.querySelectorAll(".scale button")];
  const pick = (i) => {
    buttons.forEach((b, j) => b.setAttribute("aria-pressed", i === j));
    $(".meaning").innerHTML = `<b>${CATS[i].label}${CATS[i] === now ? ", right now" : ""}.</b> ${CATS[i].means}`;
  };
  buttons.forEach((b, i) => { b.onclick = () => pick(i); });
  pick(now ? CATS.indexOf(now) : 0);
}

function renderDays(est) {
  const days = new Map();
  for (const h of [...est.past, ...est.hours]) {
    const k = h.t.toDateString();
    if (!days.has(k)) days.set(k, Array(24).fill(null));
    days.get(k)[h.t.getHours()] = h;
  }
  const today = new Date().toDateString();
  const list = [...days].filter(([k]) => k === today || new Date(k) > new Date()).slice(0, 5);
  const box = $("#days");
  box.innerHTML = `<h2>Next 5 days</h2><p class="note">Every hour of every day. Slide along a day to read it.</p>
    <ul class="days">${list.map(([k, hs], i) => {
      const v = hs.filter(Boolean).map((h) => h.aqi), mean = Math.round(v.reduce((x, y) => x + y, 0) / v.length);
      return `<li>${faceImg(mean, cat(mean).label)}<div class="d"><b>${dayName(new Date(k), i)}</b><span class="say">${Math.min(...v)}&ndash;${Math.max(...v)}</span></div><canvas data-d="${i}" role="img" aria-label="${dayName(new Date(k), i)}: AQI from ${Math.min(...v)} to ${Math.max(...v)}, average ${mean}"></canvas></li>`;
    }).join("")}</ul><div class="clock" aria-hidden="true"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>12am</span></div>`;
  const top = Math.max(120, ...list.flatMap(([, hs]) => hs.map((h) => h?.aqi ?? 0)));
  const now = Date.now() - 3.6e6, clears = [];
  box.querySelectorAll("canvas").forEach((c, d) => {
    const hs = list[d][1], say = c.parentElement.querySelector(".say"), rest = say.innerHTML;
    const paint = (on) => bars(c, hs.map((h) => h && { v: h.aqi / top, c: colour(h.aqi), dim: h.t < now }), on);
    let on = -1;
    const clear = () => { on = -1; paint(-1); say.innerHTML = rest; };
    clears.push(clear);
    scrub(c, (px) => {
      const i = Math.max(0, Math.min(23, Math.floor(((px - c.getBoundingClientRect().left) / c.clientWidth) * 24)));
      if (i === on) return;
      clears.forEach((f) => f !== clear && f());
      if (on >= 0) tick();
      on = i;
      paint(i);
      say.innerHTML = hs[i] ? `<b class="num">${hs[i].aqi}</b> at ${hourLabel(hs[i].t)}` : rest;
    }, clear);
    paint(-1);
  });
}

// Minute ventilation in litres, adult averages (US EPA Exposure Factors Handbook, table 6-2, rounded).
const OUTINGS = [["walk", "Walk", 26], ["run", "Run", 50], ["play", "Sit outside", 12]];
let outing = { kind: 1, mins: 30 };

function renderPlan(est) {
  const { open, best } = outdoors(est), now = est.hours[0];
  const box = $("#plan");
  if (!best) { box.innerHTML = ""; return; }
  const [, name, litres] = OUTINGS[outing.kind];
  const dose = (h) => (h.conc.pm25 * litres * outing.mins) / 1000; // ug breathed in
  const worst = open.reduce((a, b) => (dose(b) > dose(a) ? b : a));
  const less = Math.round((1 - dose(best) / dose(worst)) * 100);
  const n = (v) => (v < 10 ? v.toFixed(1) : Math.round(v));
  box.innerHTML = `<h2>Plan an outing</h2><p class="note">How much PM2.5 you'd actually breathe in, depending on when you go.</p>
    <div class="pills" role="group" aria-label="Activity">${OUTINGS.map(([, l], i) => `<button type="button" data-k="${i}" aria-pressed="${i === outing.kind}">${l}</button>`).join("")}</div>
    <div class="pills" role="group" aria-label="How long">${[15, 30, 60].map((m) => `<button type="button" data-m="${m}" aria-pressed="${m === outing.mins}">${m} min</button>`).join("")}</div>
    <p class="plan">Go <b>${atTime(best)}</b>${less >= 8 ? ` and breathe in <b>${less}% less</b> than ${atTime(worst)}.` : ". It barely matters when: the air stays much the same."}</p>
    <dl class="dose">${[["Best", best], ["If you go now", now], ["Worst", worst]].map(([l, h]) => `<div class="${cls(h.aqi)}"><dt>${l}<span>${h.lead ? when(h) : "now"}</span></dt><dd><i style="width:${Math.max(2, (dose(h) / Math.max(dose(worst), dose(now))) * 100)}%"></i><b class="num">${n(dose(h))} <small>µg</small></b></dd></div>`).join("")}</dl>
    <p class="note">For an average adult at ${litres} litres of air a minute. ${cat(best.aqi).max > 200 ? "Even the best hour is bad air. Indoors is the better plan." : ""}</p>`;
  for (const b of box.querySelectorAll("button")) b.onclick = () => {
    outing = { kind: +(b.dataset.k ?? outing.kind), mins: +(b.dataset.m ?? outing.mins) };
    renderPlan(est);
  };
}

function stationRow(s, sub) {
  return `<li class="row" data-lat="${s.lat}" data-lon="${s.lon}" data-name="${esc(s.name)}" data-admin="${esc(s.city)}">${faceImg(s.aqi)}<div><div class="n">${esc(s.name)}</div><div class="s">${sub}</div></div><span class="badge num ${cls(s.aqi)}">${s.aqi}</span></li>`;
}

function renderNearby(est) {
  const rows = est.near.slice(0, 5).map((s) => stationRow(s, `${fmtKm(s.d)} · ${ago(s.t)}`)).join("");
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
  $("#india").innerHTML = `<h2>India right now</h2><p class="note">${data.stations.length} stations, updated ${ago(data.updated)}.</p>
    <div class="mix" role="img" aria-label="Stations by category">${counts.map((x) => `<i class="c-${x.c.key}" style="flex:${x.n}"></i>`).join("")}</div>
    <div class="mixkey">${counts.map((x) => `<span class="c-${x.c.key}">${esc(x.c.label)} ${x.n}</span>`).join("")}</div>
    <div class="india-cols"><div><h3>Most polluted</h3>${list(cities.slice(0, 6))}</div><div><h3>Cleanest</h3>${list(cities.slice(-6).reverse())}</div></div>`;
}

async function renderSkill() {
  const live = await getJSON("data/skill.json").catch(() => null);
  const scored = live?.leads["24"] ? Object.fromEntries(Object.entries(live.leads).map(([l, m]) => [l, Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.mae]))])) : null;
  const leads = scored ?? Object.fromEntries([1, 6, 24, 48].map((l) => [l, model.tested[l]]));
  const table = (first, heads, rows) => `<table><thead><tr><th>${first}</th>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const names = { atmos: "Atmos", persistence: "Same as now", cams: "CAMS model alone" };
  const rows = Object.entries(names).map(([m, name]) => `<tr><td>${name}</td>${Object.values(leads).map((v) => `<td class="num ${v[m] === Math.min(...Object.values(v)) ? "win" : ""}">${v[m]}</td>`).join("")}</tr>`);
  const n = scored && Math.max(...Object.values(live.leads).map((m) => m.atmos.n));
  const near = { 2: "Within 2 km", 10: "2 to 10 km", 40: "10 to 40 km", 100: "40 to 100 km", 10000: "Over 100 km" };
  const spots = Object.entries(data.check).sort((x, y) => x[0] - y[0]).map(([k, [, ours, other]]) => `<tr><td>${near[k]}</td><td class="num ${ours <= other ? "win" : ""}">${ours}</td><td class="num ${other < ours ? "win" : ""}">${other}</td></tr>`);
  $("#skill").innerHTML = `<h2>How good is this forecast?</h2><p class="note">A day ahead, Atmos is off by ${leads[24].atmos} AQI points on average. Assuming nothing changes is off by ${leads[24].persistence}.</p>
    ${table("Average error (AQI points)", Object.keys(leads).map((l) => `${l} h ahead`), rows)}
    <p class="note">${scored ? `${n.toLocaleString("en-IN")} live forecasts scored over ${live.days.length} day${live.days.length > 1 ? "s" : ""}, each against the reading that followed.` : "From a test on stations and weeks the model never saw (24 November to 12 December 2026). Live scores replace these after a day of running."} Lower is better.</p>
    ${spots.length ? `<h3>By distance to the nearest sensor</h3>${table("Average error now", ["Atmos", "Nearest station"], spots)}<p class="note">Tested every hour by hiding real stations and estimating them from the rest. The \u201clikely\u201d range is where two in three of those estimates landed.</p>` : ""}`;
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
  place = p;
  renderSaved();
  store("atmos:place", JSON.stringify(p));
  history.replaceState(null, "", `#${p.lat.toFixed(4)},${p.lon.toFixed(4)},${encodeURIComponent(p.name)}`);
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
  if (est.hours.length > 1) { renderHours(est); renderPlan(est); renderDays(est); }
  else for (const id of ["#hours", "#plan", "#days"]) $(id).innerHTML = "";
  renderAir(est);
  renderNearby(est);
}

const same = (a, b) => a.lat === b.lat && a.lon === b.lon && a.name === b.name;
function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage is blocked or full: nothing is remembered */ }
}

function savedPlaces() {
  try { return JSON.parse(localStorage.getItem("atmos:saved")) || []; } catch { return []; }
}

function toggleSaved(p) {
  const list = savedPlaces();
  const i = list.findIndex((s) => same(s, p));
  if (i >= 0) list.splice(i, 1); else list.push({ lat: p.lat, lon: p.lon, name: p.name, admin: p.admin });
  store("atmos:saved", JSON.stringify(list.slice(-8)));
  renderSaved();
  setPlace(p);
}

function renderSaved() {
  $("#saved").innerHTML = savedPlaces().map((p, i) => {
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
        setPlace({ ...p, name: "Your location", admin: s ? `Near ${s.name}${s.city ? ", " + s.city : ""}` : "" });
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
  map.setStations(data.stations, colour);
  renderIndia();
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
model = await getJSON("model.json").catch(() => getJSON("model.json")).catch((e) => { toast("Couldn't load Atmos. Check your connection and reopen it."); throw e; });
await refresh();
setPlace(initialPlace());
renderSkill();
let checked = Date.now();
async function update() {
  if (document.hidden || Date.now() - checked < 10 * 60 * 1000) return;
  checked = Date.now();
  await refresh();
  setPlace(place);
}
setInterval(update, 60 * 1000);
document.addEventListener("visibilitychange", update);
