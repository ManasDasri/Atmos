// The forecast cut into days, and the best hour in each part of one.
export const FROM = 5, TO = 23; // the hours people are out, 5am to 11pm
// Starts people would really call morning and evening: wider windows all drift towards mid-afternoon, when air is cleanest.
const PARTS = [["Morning", FROM, 9], ["Afternoon", 12, 16], ["Evening", 18, 21]];
export const avg = (v) => v.reduce((a, b) => a + b, 0) / v.length;
export const pm = (hs, s, len) => avg(hs.slice(s, s + len).map((h) => h.conc.pm25));
export const clock = (h) => `${h % 12 || 12}${h % 24 < 12 ? "am" : "pm"}`;

/** [{date, today, hours}], hours being 24 forecast entries. Today is left out once the evening starts. */
export function days(est) {
  const by = new Map();
  for (const h of [...est.past, ...est.hours]) {
    const k = h.t.toDateString();
    if (!by.has(k)) by.set(k, []);
    by.get(k)[h.t.getHours()] = h;
  }
  const now = new Date(), today = now.toDateString();
  return [...by].filter(([k]) => new Date(k) > now || (k === today && now.getHours() < 17)).map(([k, hours]) => {
    for (let i = 1; i < 24; i++) hours[i] ??= hours[i - 1]; // the hour or two between the last reading and the forecast
    return { date: new Date(k), today: k === today, hours };
  }).filter(({ hours }) => Array.from({ length: TO - FROM }, (_, i) => hours[FROM + i]).every((h) => h?.conc.pm25 != null));
}

/** The cleanest start in the morning, afternoon and evening: [{part, start, less}], less being % PM2.5 saved against `than`, all within [open, shut]. */
export function choices({ hours, today }, len, than, [open, shut] = [FROM, TO]) {
  const first = Math.max(open, today ? new Date().getHours() + 1 : 0);
  return PARTS.map(([part, a, b]) => {
    const starts = Array.from({ length: b - a + 1 }, (_, i) => a + i).filter((s) => s >= first && s + len <= shut);
    if (!starts.length) return null;
    const start = starts.reduce((x, y) => (pm(hours, y, len) < pm(hours, x, len) ? y : x));
    return { part, start, less: than == null ? 0 : Math.round((1 - pm(hours, start, len) / pm(hours, than, len)) * 100) };
  }).filter(Boolean);
}
