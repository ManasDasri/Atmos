// The forecast maths, kept free of the page so tests can run it. scripts/collect.py has the same arithmetic.
const sum = (v) => v.reduce((t, x) => t + x, 0);
const mean = (v) => sum(v) / v.length;
const log3 = (v) => Math.log(Math.max(v, 3));

export function km(a, b) {
  return Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos(((a.lat + b.lat) * Math.PI) / 360));
}

function solve(a, b) {
  const n = b.length, m = a.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++)
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  const x = Array(n).fill(0);
  for (let c = n - 1; c >= 0; c--) x[c] = (m[c][n] - sum(m[c].slice(c + 1, n).map((v, i) => v * x[c + 1 + i]))) / m[c][c];
  return x;
}

/** The last 24 hourly values at a point, newest first: ordinary kriging of log readings, so near stations count most
 *  and clusters don't count twice. near: stations with .d (km from the point), closest first. */
export function lastDay(near, pol, { kernel, neighbours }) {
  const pts = near.filter((s) => s.h[pol]).slice(0, neighbours);
  if (!pts.length) return null;
  const cov = (d) => sum(kernel.terms.map(([v, len]) => v * Math.exp(-d / len)));
  const K = pts.map((a, i) => pts.map((b, j) => cov(km(a, b)) + (i === j ? kernel.noise : 0)));
  const own = solve(K, pts.map((s) => cov(s.d))), one = solve(K, pts.map(() => 1));
  const spare = (1 - sum(own)) / sum(one);
  const w = own.map((v, i) => v + spare * one[i]);
  return Array.from({ length: 24 }, (_, i) => Math.exp(sum(pts.map((s, j) => w[j] * Math.log(s.h[pol][i])))));
}

/** ug/m3 at hour + lead from the last day at a place and its grid cell, or null where the cell doesn't reach. */
export function forecast(day, cell, pol, hour, lead, model) {
  const cams = cell[pol], n = hour - cell.t0, f = n + lead;
  if (n < 23 || f >= cams.length) return null;
  const window = (end) => Array.from({ length: 24 }, (_, i) => end - 23 + i);
  const sky = (i) => [Math.log(Math.max(cell.mix[i], 20)), Math.log1p(cell.wind[i]), cell.hum[i] / 100, Math.log1p(cell.rain[i])];
  const skyMean = (end) => window(end).map(sky).reduce((t, v) => t.map((x, i) => x + v[i] / 24), [0, 0, 0, 0]);
  if ([...window(n), ...window(f)].some((i) => [cams, cell.mix, cell.wind, cell.hum, cell.rain].some((v) => v[i] == null))) return null;
  const then = sky(f), now24 = skyMean(n), then24 = skyMean(f);
  const clock = (h) => [1, 2, 3].flatMap((k) => [Math.sin, Math.cos].map((fn) => fn((2 * Math.PI * k * ((h + 5.5) % 24)) / 24)));
  const x = [
    log3(day[0]), log3(mean(day.slice(0, 3))), log3(mean(day.slice(0, 6))), log3(mean(day)), log3(day[(24 - (lead % 24)) % 24]),
    log3(mean(window(n).map((i) => cams[i]))), log3(cams[n]), log3(cams[f]), log3(mean(window(f).map((i) => cams[i]))),
    ...then, ...then.map((v, i) => v - now24[i]), ...then24.map((v, i) => v - now24[i]), ...clock(hour + lead), ...clock(hour),
  ];
  const { leads } = model, at = leads.findIndex((v) => v >= lead), hi = at < 0 ? leads.length - 1 : at;
  const lo = Math.max(0, hi - (leads[hi] > lead ? 1 : 0));
  const [a, b] = [lo, hi].map((r) => model[pol][r][0] + sum(x.map((v, i) => v * model[pol][r][i + 1])));
  const share = hi === lo ? 0 : Math.max(0, Math.min(1, (lead - leads[lo]) / (leads[hi] - leads[lo])));
  return Math.exp(a + (b - a) * share);
}
