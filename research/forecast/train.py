"""Fits site/model.json: one ridge regression per pollutant and lead time, on what scripts/collect.py sees every hour.

    python3 research/forecast/train.py DATA          learn from times before 13 Sep 2026, score on later ones
    python3 research/forecast/train.py DATA --save   the same, then learn from everything and write the model

DATA comes from fetch.py. The later times are scored with whole forecast runs as they were issued, at least 11 hours
before, so the score doesn't lean on forecasts nobody had yet."""
import json
import sys
from functools import lru_cache
from multiprocessing import Pool
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import collect as C  # noqa: E402

LEADS = (1, 2, 3, 4, 6, 9, 12, 18, 24, 36, 48, 60)
H0, SPLIT, H1 = (C.hour_of(f"{d}T00:00:00+00:00") for d in ("2025-02-01", "2026-09-13", "2026-12-16"))
FIELDS = {"pm25": "pm2_5", "pm10": "pm10", "mix": "boundary_layer_height", "rain": "precipitation", "t": "temperature_2m",
          "d": "dew_point_2m", "u": "wind_u_component_10m", "v": "wind_v_component_10m"}
POLS = tuple(C.POLS)


def derive(w):
    """Humidity (%) and wind speed (km/h) from what the bucket holds."""
    def vapour(t):
        return np.exp(17.625 * t / (243.04 + t))
    hum = np.clip(100 * vapour(w["d"]) / vapour(w["t"]), 1, 100)
    return {**{k: w[k] for k in ("pm25", "pm10", "mix", "rain")}, "hum": hum, "wind": 3.6 * np.hypot(w["u"], w["v"])}


def listed(v):
    return [None if x != x else x for x in v.tolist()]


class Data:
    def __init__(self, folder, start=H0, end=H1):
        self.met, self.start = Path(folder) / "met", start
        o = np.load(Path(folder) / "obs.npz")
        self.v, self.lat, self.lon = np.where(o["v"] > 0.5, o["v"], np.nan), o["lat"], o["lon"]
        cells = [tuple(c) for c in np.load(self.met / "cells.npy")]
        self.cell = [cells.index((round(a / C.CELL), round(b / C.CELL))) for a, b in zip(self.lat, self.lon)]
        raw = {}
        for k, field in FIELDS.items():
            raw[k] = np.full((len(cells), end - start + 400), np.nan, "f4")
            for p in self.met.glob(f"s-{field}-*.npy"):
                x, at = np.load(p), int(p.stem.split("-")[-1]) - start
                x, at = x[:, max(0, -at):], max(0, at)
                x = x[:, :max(0, raw[k].shape[1] - at)]
                raw[k][:, at:at + x.shape[1]] = x
        self.sky = derive(raw)

    @lru_cache(8)
    def run(self, issued):
        """One whole run, hourly for five days: {field: [cell, hour]}, or None if the archive lacks it."""
        out = {}
        for k, field in FIELDS.items():
            p = self.met / f"r-{field}-{issued}.npy"
            x = np.load(p) if p.exists() else np.empty((0, 0))
            if x.shape[1] < 121:
                return None
            if x.shape[1] == 144:
                x = np.c_[x[:, :1], x]  # rain has no hour 0
            if x.shape[1] == 145:  # ECMWF steps: hourly to 90 h, then every 3 h, then every 6 h
                steps = np.r_[0:91, 93:145:3, 150:361:6]
                if k == "rain":  # a total belongs to every hour it covers
                    x = (x / np.r_[1, np.diff(steps)])[:, np.searchsorted(steps, np.arange(121))]
                else:
                    x = np.stack([np.interp(np.arange(121), steps, r) for r in x])
            out[k] = x[:, :121]
        return derive(out)

    def forecast_at(self, s, hour, real):
        """The grid cell as the collector would have had it at that hour."""
        a, c = hour - self.start - 23, self.cell[s]
        cell = {k: v[c, a:a + 24 + max(LEADS)].copy() for k, v in self.sky.items()}
        if real:
            issued = (hour - 11) // 12 * 12
            run = self.run(issued)
            if run is None:
                return None
            behind = hour - issued
            for k, v in cell.items():
                v[23 - behind:] = run[k][c, :len(v) - 23 + behind]
        return {"t0": hour - 23, **{k: listed(v) for k, v in cell.items()}}

    def rows(self, hour, real=False, keep=1.0):
        """Every usable station at that hour: (station, features [pol, lead, :], truth [lead, pol], now, CAMS [lead, pol])."""
        i, out = hour - self.start, []
        y = self.v[:, :, max(0, i - C.PAST + 1):i + 1][:, :, ::-1]
        good = np.isfinite(y[:, :, 0]).all(1) & (np.isfinite(y[:, :, :24]).sum(2) >= 12).all(1)
        good &= (np.random.default_rng(hour).random(len(y)) < keep)
        for s in np.flatnonzero(good):
            if any(C.stuck(listed(y[s, p])) for p in (0, 1)):
                continue
            cell = self.forecast_at(s, hour, real)
            if cell is None:
                return out
            x = []
            for p, pol in enumerate(POLS):
                past = C.habits((listed(y[s, p]) + [None] * C.PAST)[:C.PAST])
                x.append([C.features(past, cell, pol, hour, lead) for lead in LEADS])
            if any(f is None for p in x for f in p):
                continue
            ahead = [[self.v[s, p, i + n] if i + n < self.v.shape[2] else np.nan for p in (0, 1)] for n in LEADS]
            cams = [[cell[pol][23 + n] for pol in POLS] for n in LEADS]
            out.append((s, np.array(x, "f4"), np.array(ahead, "f4"), y[s, :, 0], np.array(cams, "f4")))
        return out


DATA = None


def one_hour(job):
    global DATA
    folder, *args = job
    DATA = DATA or Data(folder)
    return DATA.rows(*args)


def gather(folder, hours, real=False, keep=1.0):
    with Pool() as pool:
        rows = [r for part in pool.imap(one_hour, [(folder, h, real, keep) for h in hours], 8) for r in part]
    return [np.stack(c) for c in zip(*rows)]


def fit(x, y, lam=20):
    mu, sd = x.mean(0), x.std(0) + 1e-9
    z = (x - mu) / sd
    w = np.linalg.solve(z.T @ z + lam * np.eye(z.shape[1]), z.T @ (y - y.mean())) / sd
    return np.r_[y.mean() - mu @ w, w]


def train(x, truth):
    """{pol: [[intercept, weights...] per lead]}"""
    out = {}
    for p, pol in enumerate(POLS):
        out[pol] = []
        for n in range(len(LEADS)):
            ok = np.isfinite(truth[:, n, p])
            out[pol].append(fit(x[ok, p, n].astype(float), np.log(np.maximum(truth[ok, n, p], 3))))
    return out


def aqi(c):
    """c: [..., pollutant]"""
    return np.maximum(*(np.interp(c[..., p], *zip(*C.NAQI[pol])) for p, pol in enumerate(POLS)))


def predict(model, x):
    """[row, lead, pollutant] in ug/m3"""
    return np.exp(np.stack([np.stack([x[:, p, n] @ w[1:] + w[0] for n, w in enumerate(model[pol])], 1) for p, pol in enumerate(POLS)], 2))


def report(x, truth, now, cams, models):
    """Prints the average AQI error of each model; returns the last one's spread and everyone's errors per lead."""
    real, spread, tested = aqi(truth), [], {}  # NaN where either pollutant is missing
    guesses = {"persistence": np.repeat(aqi(now)[:, None], len(LEADS), 1), "cams": aqi(cams),
               **{k: aqi(predict(m, x)) for k, m in models.items()}}
    for n, lead in enumerate(LEADS):
        off = {k: np.abs(g[:, n] - real[:, n]) for k, g in guesses.items()}
        tested[lead] = {k: round(float(np.nanmean(v)), 1) for k, v in off.items()}
        ratio = np.abs(np.log(np.maximum(guesses[list(models)[-1]][:, n], 1) / np.maximum(real[:, n], 1)))
        spread.append(round(float(np.nanquantile(ratio, 2 / 3)), 3))
        print(f"{lead:3d} h  n={int(np.isfinite(real[:, n]).sum()):6d}  {tested[lead]}  two in three within x{np.exp(spread[-1]):.2f}", flush=True)
    return spread, tested


def main():
    folder = sys.argv[1]
    early, late = range(H0 + C.PAST, SPLIT, 13), range(SPLIT + 36, H1 - max(LEADS), 7)  # 13 and 7 reach every hour of the day
    _, x, truth, _, _ = gather(folder, early, keep=0.5)
    print(len(x), "rows to learn from")
    model = train(x, truth)
    _, *test = gather(folder, late, real=True)
    spread, tested = report(*test, {"atmos": model})
    if "--save" in sys.argv:  # what ships has learnt from every season; its score stays the one above
        _, x2, truth2, _, _ = gather(folder, late, keep=0.5)
        model = train(np.r_[x, x2], np.r_[truth, truth2])
        rows = {pol: [[round(float(v), 4) for v in w] for w in ws] for pol, ws in model.items()}
        (ROOT / "site" / "model.json").write_text(json.dumps({"leads": LEADS, "spread": spread, "tested": tested, **rows}, separators=(",", ":")))


if __name__ == "__main__":
    main()
