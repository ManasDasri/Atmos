// "How far is decent air?": a ring around you, dragged out until it touches somewhere you could breathe.
import { $, cat, colour, esc, key } from "./aqi.js";
import { threshold } from "./dither.js";
import { km } from "./blend.js";
import { marble } from "./orb.js";

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
const quip = (d) => (d < 30 ? "An auto could do it. The auto will refuse." : d < 120 ? "A day trip. Pack the parathas." : d < 260 ? "A weekend, if your boss is kind." : "That's not a drive. That's a decision.");
const FAR = 1200; // km
let shapes;

export async function renderFar(place, here, stations) {
  const box = $("#far");
  shapes ??= fetch(new URL("india.json", import.meta.url)).then((r) => r.json()).catch(() => { shapes = null; return []; });
  const rings = await shapes;
  if (here == null || !box.parentElement.clientWidth) return;
  const goal = here > 100 ? 100 : 50, kx = 111 * Math.cos((place.lat * Math.PI) / 180);
  const all = stations.filter((s) => !s.odd)
    .map((s) => ({ s, d: km(place, s), x: (s.lon - place.lon) * kx, y: (place.lat - s.lat) * 111 })).sort((a, b) => a.d - b.d);
  const first = here <= 50 ? null : all.find((p) => p.s.aqi <= goal && p.d <= FAR);
  const max = Math.min(FAR, Math.max(120, Math.ceil(((first?.d ?? 300) * 1.45) / 10) * 10));
  const compass = (p) => COMPASS[Math.round((Math.atan2(p.x, -p.y) * 4) / Math.PI + 8) % 8];
  const town = (s) => { const c = s.city || s.name; return c.includes(place.name) || all.some((p) => p.d < 10 && p.s.city === c) ? s.name : c; }; // within your own city, name the area

  box.innerHTML = `<h2>${here > 100 ? "How far is decent air?" : here > 50 ? "How far is good air?" : "You're standing in it."}</h2>
    <p class="note">${esc(place.name)} is at <b>${here}</b>. ${here > 100 ? "Decent means Satisfactory or better: an AQI of 100 or less." : here > 50 ? "That's decent already, so this looks for Good: 50 or less." : ""}</p>
    <div class="dist"><span></span><small>km</small></div><p class="where"><b></b><span></span></p>
    <div class="dial" role="slider" tabindex="0" aria-label="How far you would go, in kilometres" aria-valuemin="10" aria-valuemax="${max}"><canvas></canvas><svg aria-hidden="true"></svg><img class="you" src="${marble(key(here))}" alt="" width="34" height="34"><img class="it" alt="" width="30" height="30"></div>
    <div class="under"><p class="note">Drag sideways: how far would you go? Distances are straight lines.</p><button type="button" hidden>Nearest</button></div>`;
  const dial = box.querySelector(".dial"), W = dial.clientWidth, H = dial.clientHeight, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 12, px = R / max;
  const canvas = dial.querySelector("canvas"), dpr = Math.min(2, devicePixelRatio), g = canvas.getContext("2d"), it = dial.querySelector(".it"), svg = dial.querySelector("svg");
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  // The land painted once and read back: asking isPointInPath for every dot freezes a slow phone for half a second.
  const land = Object.assign(document.createElement("canvas"), { width: W, height: H }).getContext("2d", { willReadFrequently: true });
  for (const ring of rings) { ring.forEach(([lo, la], i) => land[i ? "lineTo" : "moveTo"](cx + (lo - place.lon) * kx * px, cy - (la - place.lat) * 111 * px)); land.closePath(); }
  land.fill();
  const solid = land.getImageData(0, 0, W, H).data;
  const close = all.filter((p) => p.d < max + 300), dots = []; // worked out once; dragging only recolours
  for (let j = 0; j * 5 < H; j++) for (let i = 0; i * 5 < W; i++) {
    const x = i * 5 + 2.5, y = j * 5 + 2.5, r = Math.hypot(x - cx, y - cy);
    if (r > R || (rings.length && solid[(Math.floor(y) * W + Math.floor(x)) * 4 + 3] < 128)) continue;
    let sum = 0, w = 0, near = Infinity;
    for (const p of close) {
      const dd = ((x - cx) / px - p.x) ** 2 + ((y - cy) / px - p.y) ** 2; // about two million of these: no hypot, and a root only when near enough
      if (dd >= 90000) continue;
      const d = Math.sqrt(dd);
      const q = ((300 - d) / (d + 8)) ** 2;
      sum += q * p.s.aqi;
      w += q;
      near = Math.min(near, d);
    }
    if (!w || (220 - near) / 160 < threshold(i, j)) continue; // no sensor for miles: the dots thin out
    dots.push([x, y, r / px, colour(sum / w), 0.9 + 2.7 * Math.min(1, sum / w / 320)]); // worse air looks heavier even without colour
  }
  const line = getComputedStyle(box).getPropertyValue("--line").trim();

  let at = -1;
  function show(r, snap) {
    r = Math.max(10, Math.min(max, Math.round(r)));
    if (r === at) return;
    at = r;
    const best = snap ?? all.filter((p) => p.d <= r).reduce((a, b) => (!a || b.s.aqi < a.s.aqi ? b : a), null), none = !best || best.s.aqi >= here;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    for (const [x, y, d, c, size] of dots) { const s = d <= r ? size : 1.6; g.fillStyle = d <= r ? c : line; g.fillRect(x - s / 2, y - s / 2, s, s); }
    const X = none ? cx : cx + best.x * px, Y = none ? cy : cy + best.y * px, left = X > W - 110;
    box.querySelector(".dist span").textContent = r;
    const [says, why] = box.querySelector(".where").children;
    says.textContent = snap ? `${town(best.s)}, ${compass(best)} of you.\n${quip(best.d)}` : none ? "Nowhere better inside this ring. Save the petrol." : `Cleanest inside the ring: ${town(best.s)}, ${Math.round(best.d)} km ${compass(best)}.`;
    why.textContent = none ? "" : `${cat(best.s.aqi).label} there right now, AQI ${best.s.aqi}`;
    it.hidden = none;
    if (!none) { it.style.cssText = `left:${X}px;top:${Y}px`; it.src = marble(key(best.s.aqi)); }
    svg.innerHTML = `<circle class="ring" cx="${cx}" cy="${cy}" r="${r * px}"/><circle class="grip" cx="${cx + (!none && best.x > 0 ? -1 : 1) * r * px}" cy="${cy}" r="9"/>
      ${none ? "" : `<text x="${X + (left ? -21 : 21)}" y="${Y + 5}" ${left ? 'text-anchor="end"' : ""}>${esc(town(best.s))}</text>`}<text x="${cx}" y="${cy + (!none && best.y < 0 ? 34 : -24)}" text-anchor="middle">You</text>`;
    dial.setAttribute("aria-valuenow", r);
    dial.setAttribute("aria-valuetext", `${r} km. ${says.textContent}`);
    box.querySelector("button").hidden = !!snap || !first;
  }
  const nearest = () => { at = -1; if (first) show(first.d, first); else show(max); };
  const drag = (e) => show(Math.abs(e.clientX - dial.getBoundingClientRect().left - cx) / px);
  dial.onpointerdown = (e) => dial.setPointerCapture(e.pointerId);
  dial.onpointermove = (e) => dial.hasPointerCapture(e.pointerId) && drag(e);
  dial.onclick = drag;
  dial.onkeydown = (e) => { const by = { ArrowLeft: -10, ArrowRight: 10 }[e.key]; if (by) { e.preventDefault(); show(at + by); } };
  box.querySelector("button").onclick = nearest;
  nearest();
}
