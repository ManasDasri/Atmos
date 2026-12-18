// The air at any point, blended from the stations around it. Free of the page so tests can run it; scripts/collect.py has the same arithmetic.
export function km(a, b) {
  return Math.sqrt(((a.lat - b.lat) * 111) ** 2 + ((a.lon - b.lon) * 111 * Math.cos(((a.lat + b.lat) * Math.PI) / 360)) ** 2); // hypot is several times slower
}

/** ug/m3 at a point for every published hour: ordinary kriging of log values, so near stations count most and clusters
 *  don't count twice. near: stations with .d (km from the point), closest first. only: the one hour to work out, leaving the others empty. */
export function blend(near, pol, { kernel, neighbours }, only) {
  const pts = near.filter((s) => s.f[pol]).slice(0, neighbours), n = pts.length;
  if (!n) return null;
  const cov = (d) => { let v = 0; for (let i = 0; i < kernel.terms.length; i++) v += kernel.terms[i][0] * Math.exp(-d / kernel.terms[i][1]); return v; };
  const m = pts.map((a) => { const row = new Float64Array(n + 2); row[n] = cov(a.d); row[n + 1] = 1; return row; }); // [stations | this point | ones]
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) m[i][j] = m[j][i] = cov(km(pts[i], pts[j])) + (i === j ? kernel.noise : 0);
  for (let c = 0; c < n; c++) for (let r = c + 1; r < n; r++) {
    const from = m[c], to = m[r], f = to[c] / from[c];
    for (let k = c; k < n + 2; k++) to[k] -= f * from[k];
  }
  let own = 0, one = 0;
  for (let c = n - 1; c >= 0; c--) {
    for (const k of [n, n + 1]) {
      for (let j = c + 1; j < n; j++) m[c][k] -= m[c][j] * m[j][k];
      m[c][k] /= m[c][c];
    }
    own += m[c][n];
    one += m[c][n + 1];
  }
  const w = m.map((row) => row[n] + ((1 - own) / one) * row[n + 1]);
  return pts[0].f[pol].map((_, h) => { if (only != null && h !== only) return; let t = 0; for (let j = 0; j < n; j++) t += w[j] * Math.log(pts[j].f[pol][h]); return Math.exp(t); });
}
