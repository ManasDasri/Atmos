// The air at any point, blended from the stations around it. Free of the page so tests can run it; scripts/collect.py has the same arithmetic.
const sum = (v) => v.reduce((t, x) => t + x, 0);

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

/** ug/m3 at a point for every published hour: ordinary kriging of log values, so near stations count most and clusters
 *  don't count twice. near: stations with .d (km from the point), closest first. */
export function blend(near, pol, { kernel, neighbours }) {
  const pts = near.filter((s) => s.f[pol]).slice(0, neighbours);
  if (!pts.length) return null;
  const cov = (d) => sum(kernel.terms.map(([v, len]) => v * Math.exp(-d / len)));
  const K = pts.map((a, i) => pts.map((b, j) => cov(km(a, b)) + (i === j ? kernel.noise : 0)));
  const own = solve(K, pts.map((s) => cov(s.d))), one = solve(K, pts.map(() => 1));
  const spare = (1 - sum(own)) / sum(one);
  const w = own.map((v, i) => v + spare * one[i]);
  return pts[0].f[pol].map((_, h) => Math.exp(sum(pts.map((s, j) => w[j] * Math.log(s.f[pol][h])))));
}
