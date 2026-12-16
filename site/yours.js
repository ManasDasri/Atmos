// "Your hours": the air while you're actually out in it, and what moving an outing would save.
import { $, cat, cls, colour, store, tick } from "./aqi.js";
import { avg, choices, clock, days, FROM, TO } from "./day.js";
import { strip } from "./dither.js";

const N = TO - FROM;
// name, usual start, hours, can it move, and the hours it makes sense in
const KINDS = {
  walk: ["Walk", 6, 1, true], run: ["Run", 6, 1, true], cycle: ["Cycle", 7, 1, true],
  school: ["School run", 8, 1, false], commute: ["Commute", 9, 1, false], work: ["Work outside", 9, 8, false],
  play: ["Kids play", 17, 2, true, [7, 20]], market: ["Market", 19, 1, true, [8, 22]],
};
export function myHours() {
  try {
    const kept = Object.entries(JSON.parse(localStorage.getItem("atmos:hours"))).filter(([k, s]) => k in KINDS && s >= FROM && s + KINDS[k][2] <= TO);
    return Object.fromEntries(kept);
  } catch { return { walk: 6, school: 8, play: 17 }; }
}
let day = 0, chosen = null;

export function renderYours(est) {
  const box = $("#yours"), week = days(est).slice(0, 4), mine = myHours();
  if (!week.length) { box.innerHTML = ""; return; }
  day = Math.min(day, week.length - 1);
  box.innerHTML = `<h2>Your hours</h2><p class="note">The air only matters while you're out in it. Slide each one to when you go.</p>
    <div class="mean"></div>
    <div class="track"><canvas aria-hidden="true"></canvas><div class="outings"></div><div class="hrs" aria-hidden="true"><span>5am</span><span>11am</span><span>5pm</span><span>11pm</span></div></div>
    <div class="move" aria-live="polite"></div>
    <div class="week" role="group" aria-label="Day"></div>
    <h3>When are you out?</h3><div class="adds" role="group" aria-label="What takes you outside"></div>
    <p class="note">City air for the hour, not the bus in front of you. Kept on this phone only.</p>`;
  const len = (k) => KINDS[k][2], out = (hs) => Object.keys(mine).flatMap((k) => hs.slice(mine[k], mine[k] + len(k)));
  const mean = (hs, of = "aqi") => Math.round(avg(out(hs).map((h) => h[of])));
  const name = ({ date, today }) => (today ? "Today" : date - Date.now() < 864e5 ? "Tomorrow" : date.toLocaleDateString("en-IN", { weekday: "short" }));
  const top = Math.max(150, ...week.flatMap(({ hours }) => hours.map((h) => h?.aqi ?? 0)));
  const pc = (v) => `${(v / N) * 100}%`;

  function rows() { // rebuilt only when an outing comes or goes, so a drag never loses its element
    box.querySelector(".outings").innerHTML = Object.keys(mine).map((k) => `<div class="outing" data-k="${k}" role="slider" tabindex="0" aria-label="${KINDS[k][0]}, start time" aria-valuemin="${FROM}" aria-valuemax="${TO - len(k)}"><i></i><span></span></div>`).join("");
    for (const el of box.querySelectorAll(".outing")) {
      const k = el.dataset.k;
      let from = null;
      const set = (s) => {
        s = Math.max(FROM, Math.min(TO - len(k), s));
        if (s === mine[k] && chosen === k) return;
        if (s !== mine[k]) tick();
        mine[k] = s;
        chosen = k;
        draw();
      };
      el.onpointerdown = (e) => { el.setPointerCapture(e.pointerId); from = [e.clientX, mine[k]]; };
      el.onpointermove = (e) => from && set(from[1] + Math.round((e.clientX - from[0]) / (el.clientWidth / N)));
      el.onpointerup = () => { from = null; set(mine[k]); };
      el.onpointercancel = () => { from = null; };
      el.onkeydown = (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); set(mine[k] + by); } };
    }
  }

  function draw() {
    store("atmos:hours", JSON.stringify(mine));
    const now = week[day], hs = now.hours, any = out(hs).length > 0, aqi = any ? mean(hs) : null;
    box.querySelector(".mean").className = `mean ${cls(aqi)}`;
    box.querySelector(".mean").innerHTML = `<div class="n">${aqi ?? "--"}</div><p>${any ? `<b>${cat(aqi).label}</b>likely ${mean(hs, "lo")}&ndash;${mean(hs, "hi")} while you're out ${/^T/.test(name(now)) ? name(now).toLowerCase() : `on ${name(now)}`}` : "Nothing planned."}</p>`;
    const on = new Set(out(hs).map((h) => h.t.getHours()));
    strip(box.querySelector(".track canvas"), hs.slice(FROM, TO).map((h, i) => ({ v: h.aqi / top, c: colour(h.aqi), dim: !on.has(FROM + i) })));
    for (const el of box.querySelectorAll(".outing")) {
      const k = el.dataset.k, s = mine[k] - FROM, end = s + len(k), [bar, label] = el.children;
      bar.style.left = pc(s);
      bar.style.width = pc(len(k));
      label.innerHTML = `${KINDS[k][0]} <small>${clock(mine[k])}${len(k) > 1 ? `&ndash;${clock(mine[k] + len(k))}` : ""}</small>`;
      const after = end < N * 0.6;
      label.style.left = after ? `calc(${pc(end)} + 10px)` : "";
      label.style.right = after ? "" : `calc(${pc(N - s)} + 10px)`;
      el.setAttribute("aria-valuenow", mine[k]);
      el.setAttribute("aria-valuetext", `${clock(mine[k])}, AQI ${Math.round(avg(hs.slice(mine[k], mine[k] + len(k)).map((h) => h.aqi)))}`);
    }

    // Afternoons usually win, but not everyone is free then: offer the best hour in each part of the day.
    const movable = Object.keys(mine).filter((k) => KINDS[k][3]);
    const gain = (k) => Math.max(0, ...choices(now, len(k), mine[k], KINDS[k][4]).map((c) => c.less));
    const k = movable.includes(chosen) ? chosen : movable.sort((a, b) => gain(b) - gain(a))[0];
    const offers = k ? choices(now, len(k), mine[k], KINDS[k][4]) : [];
    box.querySelector(".move").innerHTML = offers.length ? `<h3>${KINDS[k][0]}: what suits you?</h3><div>${offers.map((c) => `<button type="button" data-s="${c.start}" aria-pressed="${c.start === mine[k]}"><span>${c.part}</span><b>${clock(c.start)}</b><em>${c.start === mine[k] ? "Your time" : c.less > 0 ? `${c.less}% less PM2.5` : c.less < 0 ? `${-c.less}% more` : "Same air"}</em></button>`).join("")}</div>` : "";
    for (const b of box.querySelectorAll(".move button")) b.onclick = () => { mine[k] = +b.dataset.s; chosen = k; tick(); draw(); };
    box.querySelector(".week").innerHTML = week.map((d, i) => { const v = any ? mean(d.hours) : null; return `<button type="button" class="${cls(v)}" aria-pressed="${i === day}"><b>${v ?? "--"}</b>${name(d)}</button>`; }).join("");
    box.querySelectorAll(".week button").forEach((b, i) => { b.onclick = () => { day = i; draw(); }; });
    box.querySelector(".adds").innerHTML = Object.entries(KINDS).map(([id, [l]]) => `<button type="button" data-k="${id}" aria-pressed="${id in mine}">${l}</button>`).join("");
    for (const b of box.querySelectorAll(".adds button")) b.onclick = () => {
      const id = b.dataset.k;
      if (id in mine) delete mine[id]; else { mine[id] = KINDS[id][1]; chosen = id; }
      rows();
      draw();
    };
  }
  rows();
  draw();
}
