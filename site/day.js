// The forecast cut into days, and the best hour in each part of one. All on India's clock.
import { ist } from "./aqi.js";

// Starts people would really call morning and evening: wider windows all drift towards mid-afternoon, when air is cleanest.
const PARTS = [["Morning", 5, 9], ["Afternoon", 12, 16], ["Evening", 18, 21]];
export const clock = (h) => `${h % 12 || 12}${h % 24 < 12 ? "am" : "pm"}`;

/** [{date, today, hours}], hours being forecast entries by clock hour. Today is left out once the evening starts; later days must be whole. */
export function days(est) {
  const by = new Map();
  for (const h of est.hours) {
    const k = h.t.toDateString();
    if (!by.has(k)) by.set(k, []);
    by.get(k)[h.t.getHours()] = h;
  }
  const now = ist(Date.now());
  return [...by].map(([k, hours]) => ({ date: new Date(k), today: k === now.toDateString(), hours }))
    .filter(({ today, hours }) => (today ? now.getHours() < 17 : Object.keys(hours).length === 24));
}

/** The cleanest hour left in the morning, afternoon and evening: [{part, start, less}], less being % PM2.5 saved against the hour `than`. */
export function choices({ hours, today }, than) {
  const from = today ? ist(Date.now()).getHours() + 1 : 0, pm = (h) => hours[h].conc.pm25 ?? 0;
  return PARTS.map(([part, a, b]) => {
    const starts = Array.from({ length: b - a + 1 }, (_, i) => a + i).filter((s) => s >= from && hours[s]);
    if (!starts.length) return null;
    const start = starts.reduce((x, y) => (hours[y].aqi < hours[x].aqi ? y : x));
    return { part, start, less: than == null ? 0 : Math.round((1 - pm(start) / pm(than)) * 100) };
  }).filter(Boolean);
}
