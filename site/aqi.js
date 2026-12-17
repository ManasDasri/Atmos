// What every part of the page shares: the AQI scale, and a few small helpers.
export const CATS = [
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
export const NAQI = {
  pm25: [[0, 0], [30, 50], [60, 100], [90, 200], [120, 300], [250, 400], [380, 500]],
  pm10: [[0, 0], [50, 50], [100, 100], [250, 200], [350, 300], [430, 400], [510, 500]],
};

export const $ = (s) => document.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const cat = (aqi) => CATS.find((c) => aqi <= c.max);
export const key = (aqi) => (aqi == null ? "unknown" : cat(aqi).key);
export const cls = (aqi) => (aqi == null ? "" : `c-${cat(aqi).key}`);
/** A time whose local getters read as India's clock, wherever the phone is. */
export const ist = (ms) => new Date(ms + (330 + new Date(ms).getTimezoneOffset()) * 6e4);
export const clock = (h) => `${h % 12 || 12}${h % 24 < 12 ? "am" : "pm"}`;
export const hourLabel = (d) => clock(d.getHours());
const [WEEK, YEAR] = ["Sun Mon Tue Wed Thu Fri Sat", "Jan Feb Mar Apr May Jun Jul Aug Sept Oct Nov Dec"].map((s) => s.split(" "));
// By hand: building a toLocaleString formatter takes a slow phone longer than drawing the chart.
export const weekday = (d) => WEEK[d.getDay()];
export const dateTime = (d) => `${weekday(d)}, ${d.getDate()} ${YEAR[d.getMonth()]}, ${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
const seen = {};
export const colour = (aqi) => seen[document.documentElement.dataset.theme + cat(aqi).key] ??= getComputedStyle(document.documentElement).getPropertyValue(`--${cat(aqi).key}`).trim();
export function subIndex(k, c) {
  for (let i = 1; i < k.length; i++) {
    const [x0, y0] = k[i - 1], [x1, y1] = k[i];
    if (c <= x1) return y0 + ((y1 - y0) * (c - x0)) / (x1 - x0);
  }
  return 500;
}
export const index = (table, conc) => Math.round(Math.max(...Object.entries(conc).map(([p, c]) => subIndex(table[p], c))));
export const naqi = (conc) => index(NAQI, conc);

/** Touch, pen and mouse in one: calls at(clientX) while scrubbing. Touch keeps the last reading when the finger lifts; a mouse lets go on leaving. */
export function scrub(el, at, reset) {
  el.onpointerdown = (e) => { if (e.pointerType !== "mouse") el.setPointerCapture(e.pointerId); at(e.clientX); };
  el.onpointermove = (e) => at(e.clientX);
  el.onpointerleave = (e) => e.pointerType === "mouse" && reset();
}
export const tick = () => matchMedia("(pointer: coarse)").matches && navigator.userActivation?.hasBeenActive && navigator.vibrate?.(4);

export function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage is blocked or full: nothing is remembered */ }
}
