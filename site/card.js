// The picture people forward: tomorrow's air as a planet, with the day's hours rising off it like a corona.
import { threshold } from "./dither.js";
import { density, renderer } from "./orb.js";

const W = 1080, H = 1350, M = 72;
const FROM = 5, HOURS = 18; // the corona runs 5am to 11pm
const CX = W / 2, CY = 1300, PLANET = 292, RAY = 326, REACH = 200, ARC = (126 * Math.PI) / 180;
const SANS = '"Mona Sans", system-ui, sans-serif';
const BG = "#0c0c0d", INK = "#f0efec", SOFT = "#95938f";
const HUE = { good: "#7fd6a0", satisfactory: "#c3de76", moderate: "#f5cf5a", poor: "#f6a55b", verypoor: "#ee6f5f", severe: "#b34a74" };
const angle = (column) => -Math.PI / 2 - ARC / 2 + ((column + 0.5) * ARC) / (HOURS * 3);
let orb, drawn;

function wrap(g, text, width) {
  const rows = [""];
  for (const w of text.split(" ")) {
    const next = `${rows.at(-1)} ${w}`.trim();
    if (g.measureText(next).width > width) rows.push(w); else rows[rows.length - 1] = next;
  }
  return rows;
}

/** hours: 24 of {aqi, key}. marks: the hours that matter, [{hour, label}], the first one setting the colour. grow: 0 to 1, for the opening. */
export function drawCard(canvas, { hours, marks, says, font, leading, place, date, made, grow = 1 }) {
  const g = canvas.getContext("2d"), lead = hours[marks[0].hour], thick = density(lead.aqi);
  canvas.width = W;
  canvas.height = H;
  const write = (text, x, y, size, weight, colour, align = "left") => {
    g.font = `${weight} ${size}px ${SANS}`;
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(text, x, y);
  };
  g.fillStyle = BG;
  g.fillRect(0, 0, W, H);

  // Haze: the worse the air, the higher the dots climb.
  g.fillStyle = HUE[lead.key];
  for (let y = 0; y * 12 < H; y++) for (let x = 0; x * 12 < W; x++) {
    const px = x * 12 + 6, py = y * 12 + 6, away = (Math.hypot(px - CX, py - CY) - PLANET) / (430 + 420 * thick);
    const drift = 0.12 * Math.sin(px * 0.011 + py * 0.004) + 0.08 * Math.sin(px * 0.027 - py * 0.013 + 2);
    if ((1 - away) * 0.6 + drift < threshold(x, y) + 0.12) continue;
    g.globalAlpha = grow * 0.5 * Math.max(0, Math.min(1, 1.1 - away, (H - 90 - py) / 160));
    g.fillRect(px - 2.5, py - 2.5, 5, 5);
  }
  g.globalAlpha = 1;

  // The corona: three columns of dots an hour, as long as that hour's AQI.
  const day = hours.slice(FROM, FROM + HOURS).map((h) => h.aqi), top = Math.max(150, ...day), lit = new Set(marks.map((m) => m.hour));
  const reach = (aqi) => (aqi / top) * REACH;
  g.save();
  g.fillStyle = BG;
  g.beginPath();
  for (let c = 0; c <= HOURS * 3; c++) g.lineTo(CX + Math.cos(angle(c - 0.5)) * (RAY + REACH + 16), CY + Math.sin(angle(c - 0.5)) * (RAY + REACH + 16));
  g.lineTo(CX, CY);
  g.fill(); // clear sky behind the rays
  for (let c = 0; c < HOURS * 3; c++) {
    const hour = FROM + Math.floor(c / 3), h = hours[hour], on = lit.has(hour);
    const open = Math.max(0, Math.min(1, grow * 2 - c / (HOURS * 3))); // sweeps from morning to night
    g.setTransform(1, 0, 0, 1, CX, CY);
    g.rotate(angle(c));
    for (let r = RAY; r < RAY + REACH; r += 14) {
      const size = 9.5 * (r / (RAY + REACH * 0.35)), full = r - RAY <= Math.max(14, reach(h.aqi) * (1 - (1 - open) ** 3)) - 7;
      g.fillStyle = full ? (on ? INK : HUE[h.key]) : "#1d1d1f";
      g.fillRect(r, -size / 2, 10, size);
    }
  }
  g.restore();

  orb ??= renderer();
  if (orb) {
    if (drawn !== lead.key + thick) orb.draw(720, lead.key, thick, { steps: 60, t: 11, dark: true });
    drawn = lead.key + thick;
    const full = PLANET * 2 * 1.06;
    g.drawImage(orb.canvas, CX - full / 2, CY - full / 2, full, full);
  }

  for (const { hour, label } of marks) {
    const a = angle((hour - FROM) * 3 + 1), r = RAY + REACH + 62;
    const x = Math.max(M + 40, Math.min(W - M - 40, CX + Math.cos(a) * r)), y = CY + Math.sin(a) * r;
    g.globalAlpha = Math.max(0, grow * 3 - 2);
    write(hours[hour].aqi, x, y, 46, 600, INK, "center");
    write(label, x, y + 36, 28, 400, SOFT, "center");
    g.globalAlpha = 1;
  }

  g.font = `600 34px ${SANS}`;
  while (g.measureText(place).width > 440) place = `${place.slice(0, -2).trimEnd()}\u2026`;
  write(place, M, 106, 34, 600, INK);
  write(date, M + g.measureText(`${place} `).width + 8, 106, 34, 400, SOFT);
  write("atmos.nyxenn.xyz", W - M, 106, 28, 500, INK, "right");
  write("Forecast from", M, H - 88, 24, 400, SOFT);
  write(made, M, H - 56, 24, 400, SOFT); // pictures get forwarded for days, so they carry their age

  g.textAlign = "left";
  g.fillStyle = INK;
  let size = 140, rows; // the biggest type that fits the sky, then the narrowest column that keeps as few lines
  do {
    size -= 4;
    g.font = `${size}px ${font}`;
    g.letterSpacing = `${-size * 0.02}px`;
    rows = wrap(g, says, W - 2 * M);
  } while (size > 48 && rows.length * size * leading > 440);
  for (let w = W - 2 * M; w > 400; w -= 12) {
    const tight = wrap(g, says, w);
    if (tight.length > rows.length || tight.some((r) => g.measureText(r).width > w)) break;
    rows = tight;
  }
  rows.forEach((r, i) => g.fillText(r, M - 4, 164 + size * 0.84 + i * size * leading));
  g.letterSpacing = "0px";
}
