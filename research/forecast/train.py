"""Fits site/model.json: one ridge regression per pollutant and lead time, on raw station history.

    python3 research/forecast/train.py DATA          score on unseen stations and weeks
    python3 research/forecast/train.py DATA --save   the same, then fit on everything and write the model

DATA holds hist.json {station: {lat, lon, pm25: {hour: ug/m3}, pm10}} from the OpenAQ archive and
met.json {station: {Open-Meteo field: {hour: value}}}."""
import json
import math
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import collect as C  # noqa: E402

LEADS = C.MODEL["leads"]
TEST_FROM = C.hour_of("2026-11-24T00:00:00+00:00")
STEP = 7  # hours between samples; 7 doesn't divide 24, so every hour of day is covered


def samples(args):
    """Rows of (pollutant, lead, test weeks?, station, hour, features, truth, now, CAMS, old method)."""
    station, hist, met = args
    hours = sorted(map(int, met["pm2_5"]))
    runs = np.split(hours, np.where(np.diff(hours) > 1)[0] + 1)
    rows = []
    for run in runs:
        t0, t1 = int(run[0]), int(run[-1])
        cell = {"t0": t0, **{k: [met[f].get(str(h)) for h in run] for k, f in {"pm25": "pm2_5", "pm10": "pm10", **C.SKY}.items()}}
        for pol in C.POLS:
            raw = {h: v for h, v in hist[pol].items() if v > 0.5}
            for hour in range(t0 + 24, t1, STEP):
                if sum(str(hour - i) in raw for i in range(24)) < 12 or str(hour) not in raw:
                    continue
                day = C.last_day({str(h): raw[str(h)] for h in range(hour - 23, hour + 1) if str(h) in raw}, hour)
                for lead in LEADS:
                    truth = raw.get(str(hour + lead))
                    x = C.features(day, cell, pol, hour, lead) if truth else None
                    if x:
                        cams = cell[pol][hour + lead - t0]
                        ratio = max(-math.log(6), min(math.log(6), math.log(day[0] / max(cell[pol][hour - t0], .1))))
                        rows.append((pol, lead, hour >= TEST_FROM, station, hour, x, truth, day[0], cams, cams * math.exp(ratio * math.exp(-lead / 24))))
    return rows


def fit(x, y, lam=20):
    mu, sd = x.mean(0), x.std(0) + 1e-9
    z = (x - mu) / sd
    w = np.linalg.solve(z.T @ z + lam * np.eye(z.shape[1]), z.T @ (y - y.mean())) / sd
    return np.r_[y.mean() - mu @ w, w]


def main():
    data = Path(sys.argv[1])
    hist, met = (json.loads((data / f"{n}.json").read_text()) for n in ("hist", "met"))
    with ProcessPoolExecutor() as ex:
        rows = [r for part in ex.map(samples, [(s, hist[s], met[s]) for s in met]) for r in part]
    groups = {}
    for r in rows:
        groups.setdefault(r[:2], []).append(r)
    print(len(met), "stations,", len(rows), "samples")
    held = {s: zlib.crc32(s.encode()) % 2 for s in met}
    spread, tested = [], {}
    for lead in LEADS:
        guess = {}
        for pol in C.POLS:
            g = groups[pol, lead]
            train, test = [r for r in g if not r[2] and not held[r[3]]], [r for r in g if r[2] and held[r[3]]]
            w = fit(np.array([r[5] for r in train]), np.log([max(r[6], 3) for r in train]))
            new = np.exp(np.array([r[5] for r in test]) @ w[1:] + w[0])
            for r, v in zip(test, new):
                guess.setdefault(r[3:5], {})[pol] = (r[6], r[7], r[8], r[9], float(v))
        both = [g for g in guess.values() if len(g) == 2]
        aqi = np.array([[C.naqi({p: v[i] for p, v in g.items()})[0] for i in range(5)] for g in both])
        off = np.abs(aqi[:, 1:] - aqi[:, :1]).mean(0)
        cat = np.digitize(aqi, [51, 101, 201, 301, 401])
        same = (cat[:, 1:] == cat[:, :1]).mean(0) * 100
        print(f"{lead:3d} h  n={len(both):5d}  " + "  ".join(f"{n} {e:5.1f} ({c:.0f}%)" for n, e, c in zip(("same as now", "CAMS", "old Atmos", "new Atmos"), off, same)), flush=True)
        spread.append(round(float(np.quantile(np.abs(np.log(np.maximum(aqi[:, 4], 1) / np.maximum(aqi[:, 0], 1))), 2 / 3)), 3))
        tested[lead] = {"atmos": round(float(off[3]), 1), "cams": round(float(off[1]), 1), "persistence": round(float(off[0]), 1)}
    if "--save" in sys.argv:  # the model ships trained on everything; its score stays the one from unseen data
        weights = {p: [[round(float(v), 4) for v in fit(np.array([r[5] for r in groups[p, l]]), np.log([max(r[6], 3) for r in groups[p, l]]))] for l in LEADS] for p in C.POLS}
        (ROOT / "site" / "model.json").write_text(json.dumps({"leads": LEADS, "spread": spread, "tested": tested, **weights}, separators=(",", ":")))


if __name__ == "__main__":
    main()
