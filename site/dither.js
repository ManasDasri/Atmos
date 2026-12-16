const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
export const threshold = (x, y) => (BAYER[(y & 7) * 8 + (x & 7)] + 0.5) / 64;

/** Draw square dots on a `cell` px grid wherever pick(x, y) gives a colour. */
function dots(canvas, cell, dot, pick) {
  const dpr = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const g = canvas.getContext("2d");
  g.scale(dpr, dpr);
  for (let y = 0; y * cell < h; y++) for (let x = 0; x * cell < w; x++) {
    const c = pick(x, y, threshold(x, y));
    if (c) { g.fillStyle = c; g.fillRect(x * cell, y * cell, dot, dot); }
  }
}

/** The header: dots drip from the top, further down the worse the air is. level is 0 to 1. */
export function drip(canvas, colour, level) {
  const rows = canvas.clientHeight / 4;
  dots(canvas, 4, 3, (x, y, t) => {
    const n = 0.5 + 0.2 * Math.sin(x * 0.09 + 1) + 0.17 * Math.sin(x * 0.23 + 4) + 0.13 * Math.sin(x * 0.61);
    const reach = rows * (0.6 + 0.4 * level) * (0.55 + 0.75 * n);
    return 1 - y / reach > t * 0.95 ? colour : null;
  });
}

/** Fade down from a curve; pts are [x, y] in CSS pixels, with one colour per point. */
export function under(canvas, pts, colours) {
  const step = pts[1][0] - pts[0][0], h = canvas.clientHeight;
  dots(canvas, 3, 2, (x, y, t) => {
    const f = (x * 3 - pts[0][0]) / step, i = Math.floor(f), k = f - i;
    if (f < 0 || i >= pts.length - 1) return null;
    const top = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k * k * (3 - 2 * k), depth = (y * 3 - top) / (h - top);
    return depth > 0.02 && 0.85 - depth > t ? colours[k > t ? i + 1 : i] : null;
  });
}

/** One column per hour, filling the strip: solid dots up to each hour's level v (0 to 1), checkered where dim, a faint grid above. */
export function strip(canvas, hours) {
  const w = canvas.clientWidth, h = canvas.clientHeight, line = getComputedStyle(canvas).getPropertyValue("--line").trim();
  dots(canvas, 4, 3, (x, y) => {
    const c = hours[Math.min(hours.length - 1, Math.floor(((x * 4 + 1.5) / w) * hours.length))];
    if (1 - (y * 4 + 2) / h > Math.max(0.08, c.v)) return line;
    return c.dim && (x + y) % 2 ? line : c.dim ? `color-mix(in srgb, ${c.c} 50%, transparent)` : c.c;
  });
}
