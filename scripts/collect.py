"""Hourly collector: WAQI station readings across India, the CAMS forecast (Open-Meteo),
how far off CAMS is at each station, and running accuracy checks.
Everything is computed in PM2.5 and PM10 concentrations and reported on India's CPCB AQI scale."""
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(os.environ.get("ATMOS_OUT", ROOT / "site" / "data"))
STATE_URL = os.environ.get("ATMOS_STATE_URL", "https://atmos.nyxenn.xyz/data/skill-state.json")
INDIA = json.loads((Path(__file__).parent / "india.json").read_text())

STATE_V = 2
TAU_H = 24
RATIO_MIN, RATIO_MAX = 1 / 6, 6
STALE_H = 6
LEADS = (1, 6, 24)
SKILL_DAYS = 7
CELL = 0.4
NEIGHBOURS = 30
# How similar two places' CAMS errors are, by distance: (variance, length km) terms plus station noise.
# Chosen by hiding stations within 0/40/100 km of each test station. site/app.js reads these from now.json.
KERNEL = {"terms": [[0.05, 20], [0.2, 300]], "noise": 0.08}
BUCKETS = (2, 10, 40, 100, 10000)
POLS = ("pm25", "pm10")

# WAQI reports the US EPA index on its original (2012) breakpoints; aqicn.org/calculator uses the same.
US = {
    "pm25": [(0, 0), (50, 12), (100, 35.5), (150, 55.5), (200, 150.5), (300, 250.5), (400, 350.5), (500, 500.5)],
    "pm10": [(0, 0), (50, 55), (100, 155), (150, 255), (200, 355), (300, 425), (400, 505), (500, 605)],
}
# CPCB National AQI, concentration (ug/m3) -> index. The browser (site/app.js) carries the same table.
NAQI = {
    "pm25": [(0, 0), (30, 50), (60, 100), (90, 200), (120, 300), (250, 400), (380, 500)],
    "pm10": [(0, 0), (50, 50), (100, 100), (250, 200), (350, 300), (430, 400), (510, 500)],
}


def interp(knots, x):
    if x <= knots[0][0]:
        return knots[0][1]
    for (x0, y0), (x1, y1) in zip(knots, knots[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return knots[-1][1]


def conc_from_us(pol, aqi):
    return interp(US[pol], aqi)


def naqi(conc):
    """conc: {pol: ug/m3}. Returns (index, dominant pollutant)."""
    subs = {p: interp(NAQI[p], c) for p, c in conc.items() if c is not None}
    if not subs:
        return None, None
    dom = max(subs, key=subs.get)
    return round(subs[dom]), dom


def get_json(url, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "atmos-collector"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))


def inside(lon, lat, polys=INDIA):
    hit = False
    for poly in polys:
        j = len(poly) - 1
        for i in range(len(poly)):
            xi, yi = poly[i]
            xj, yj = poly[j]
            if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
                hit = not hit
            j = i
    return hit


def log_ratio(obs, cams):
    if obs is None or not cams:
        return None
    return math.log(min(RATIO_MAX, max(RATIO_MIN, obs / cams)))


def cell_of(lat, lon):
    return f"{round(lat / CELL) * CELL:.1f},{round(lon / CELL) * CELL:.1f}"


def fetch_stations(token):
    tiles = [(la, lo) for la in range(6, 38, 4) for lo in range(68, 98, 4)]
    url = "https://api.waqi.info/v2/map/bounds?latlng={},{},{},{}&networks=all&token=" + token
    with ThreadPoolExecutor(8) as ex:
        pages = list(ex.map(lambda t: get_json(url.format(t[0], t[1], t[0] + 4, t[1] + 4)), tiles))
    found = {}
    for page in pages:
        if page.get("status") != "ok":
            raise RuntimeError(f"WAQI bounds: {page.get('data')}")
        for s in page["data"]:
            if s.get("aqi") not in ("-", "", None) and inside(s["lon"], s["lat"]):
                found[s["uid"]] = s
    return list(found.values())


def fetch_feed(uid, token):
    try:
        d = get_json(f"https://api.waqi.info/feed/@{uid}/?token={token}")
    except Exception:
        return None
    return d["data"] if d.get("status") == "ok" else None


def fetch_cams(cells):
    out = {}
    keys = sorted(cells)
    for i in range(0, len(keys), 50):
        batch = keys[i:i + 50]
        q = urllib.parse.urlencode({
            "latitude": ",".join(k.split(",")[0] for k in batch),
            "longitude": ",".join(k.split(",")[1] for k in batch),
            "hourly": "pm2_5,pm10", "past_days": 1, "forecast_days": 2, "timezone": "GMT",
        })
        res = get_json(f"https://air-quality-api.open-meteo.com/v1/air-quality?{q}")
        for k, r in zip(batch, res if isinstance(res, list) else [res]):
            h = r["hourly"]
            out[k] = {hour_of(t): {"pm25": a, "pm10": b} for t, a, b in zip(h["time"], h["pm2_5"], h["pm10"])}
    return out


def hour_of(iso):
    dt = datetime.fromisoformat(iso)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp()) // 3600


def build_station(s, feed, cams, now_h):
    obs_h = hour_of(feed["time"]["iso"] if feed else s["station"]["time"])
    iaqi = (feed or {}).get("iaqi", {})
    us = {p: iaqi[p]["v"] for p in POLS if isinstance(iaqi.get(p, {}).get("v"), (int, float))}
    if not us:
        # ponytail: with no breakdown, assume PM2.5 drives the index (true at most Indian stations).
        try:
            us = {"pm25": float(feed["aqi"] if feed else s["aqi"])}
        except (TypeError, ValueError):
            return None
    conc = {p: round(conc_from_us(p, v), 1) for p, v in us.items() if v > 0}  # 0 means a dead channel
    if not conc:
        return None
    aqi, dom = naqi(conc)
    if aqi < 5:
        return None  # a stuck sensor: nowhere in India reads this low
    parts = [p.strip() for p in s["station"]["name"].split(",")]
    city = parts[-2] if len(parts) >= 3 and parts[-1] == "India" else parts[-1] if len(parts) > 1 else ""
    series = cams.get(cell_of(s["lat"], s["lon"]), {})
    fresh = now_h - obs_h <= STALE_H
    lr = {p: log_ratio(c, (series.get(obs_h) or {}).get(p)) for p, c in conc.items()} if fresh else {}
    return {
        "id": s["uid"],
        "name": parts[0] if parts[0] else s["station"]["name"],
        "city": city.strip("() "),
        "lat": round(s["lat"], 4),
        "lon": round(s["lon"], 4),
        "aqi": aqi,
        "dom": dom,
        "t": obs_h * 3600,
        "c": conc,
        "_lr": {p: v for p, v in lr.items() if v is not None},
        "_obs_h": obs_h,
        "_series": series,
    }


def km(a, b):
    dy = (a["lat"] - b["lat"]) * 111
    dx = (a["lon"] - b["lon"]) * 111 * math.cos(math.radians((a["lat"] + b["lat"]) / 2))
    return math.hypot(dx, dy)


def fill_cities(stations, radius_km=25):
    named = [s for s in stations if s["city"]]
    for s in stations:
        if not s["city"] and named:
            near = min(named, key=lambda n: km(s, n))
            if km(s, near) <= radius_km:
                s["city"] = near["city"]


def solve(a, b):
    """Gaussian elimination; the kernel plus noise keeps the matrix positive definite."""
    n = len(b)
    m = [[*row, b[i]] for i, row in enumerate(a)]
    for c in range(n):
        for r in range(c + 1, n):
            f = m[r][c] / m[c][c]
            for k in range(c, n + 1):
                m[r][k] -= f * m[c][k]
    x = [0.0] * n
    for c in reversed(range(n)):
        x[c] = (m[c][n] - sum(m[c][k] * x[k] for k in range(c + 1, n))) / m[c][c]
    return x


def cov(d):
    return sum(v * math.exp(-d / length) for v, length in KERNEL["terms"])


def spatial(stations, pol, mean, target, hide_km=0):
    """Kriged log ratio at target from other stations at least hide_km away: (value, nearest km)."""
    lrs = [{**s.get("_fill", {}), **s["_lr"]} for s in stations]
    near = sorted((d, i) for i, s in enumerate(stations)
                  if s is not target and pol in lrs[i] and (d := km(target, s)) >= hide_km)[:NEIGHBOURS]
    if not near:
        return mean, None
    pts = [stations[i] for _, i in near]
    a = [[cov(km(p, q)) + (KERNEL["noise"] if p is q else 0) for q in pts] for p in pts]
    w = solve(a, [lrs[i][pol] - mean for _, i in near])
    return mean + sum(cov(d) * wi for (d, _), wi in zip(near, w)), near[0][0]


def fill_pm10(stations):
    """Many partner sensors report only PM2.5. Where no PM10 station is within 40 km, give them a PM10
    correction from their own PM2.5 plus the regional PM10-to-PM2.5 gap, so a distant one doesn't decide."""
    both = [{"lat": s["lat"], "lon": s["lon"], "_lr": {"gap": s["_lr"]["pm10"] - s["_lr"]["pm25"]}}
            for s in stations if len(s["_lr"]) == 2]
    if not both:
        return
    mean = sum(b["_lr"]["gap"] for b in both) / len(both)
    top = math.log(RATIO_MAX)
    for s in stations:
        if set(s["_lr"]) == {"pm25"} and min(km(s, b) for b in both) > 40:
            gap = spatial(both, "gap", mean, s)[0]
            s["_fill"] = {"pm10": max(-top, min(top, s["_lr"]["pm25"] + gap))}


def spot_check(stations, means, sample=150):
    """Hide a station (and everything within 0/10/40/100 km of it), estimate it from the rest, compare.
    Returns {bucket km: [n, AQI error, CAMS-alone AQI error, log error that two in three estimates stay within]}."""
    rows = {b: [] for b in BUCKETS}
    step = max(1, len(stations) // sample)
    for hide in (0, 10, 40, 100):
        for s in stations[::step]:
            cams = s["_series"].get(s["_obs_h"]) or {}
            ours, raw, nearest = {}, {}, None
            for p in s["_lr"]:
                est, d = spatial(stations, p, means[p], s, hide)
                if d is None:
                    continue
                nearest = d
                ours[p], raw[p] = cams[p] * math.exp(est), cams[p]
            if not ours:
                continue
            truth = naqi({p: s["c"][p] for p in ours})[0]
            bucket = next(b for b in BUCKETS if nearest <= b)
            got = naqi(ours)[0]
            rows[bucket].append((abs(got - truth), abs(naqi(raw)[0] - truth), abs(math.log(max(got, 1) / max(truth, 1)))))
    out = {}
    for b, r in rows.items():
        if len(r) >= 20:
            out[str(b)] = [len(r), round(sum(x[0] for x in r) / len(r), 1), round(sum(x[1] for x in r) / len(r), 1),
                           round(sorted(x[2] for x in r)[int(len(r) * 2 / 3)], 3)]
    return out


def corrected(cams, lr, mean, lead):
    """The local part of the correction fades with lead time; the country-wide CAMS bias stays."""
    return cams * math.exp(mean + (lr - mean) * math.exp(-lead / TAU_H))


def update_skill(state, stations, now_h, means):
    pending, days = state.get("pending", {}), state.get("days", {})
    obs = {(str(s["id"]), s["_obs_h"]): s["aqi"] for s in stations}
    for key in list(pending):
        uid, target = key.split(":")
        target = int(target)
        if (uid, target) in obs:
            truth = obs[(uid, target)]
            day = datetime.fromtimestamp(target * 3600, timezone.utc).strftime("%Y-%m-%d")
            for lead, a, c, p in pending.pop(key):
                bucket = days.setdefault(day, {}).setdefault(str(lead), {})
                for model, pred in (("atmos", a), ("cams", c), ("persistence", p)):
                    tot = bucket.setdefault(model, [0, 0])
                    tot[0] += abs(pred - truth)
                    tot[1] += 1
        elif target < now_h - 48:
            pending.pop(key)
    for s in stations:
        if not s["_lr"]:
            continue
        for lead in LEADS:
            later = s["_series"].get(s["_obs_h"] + lead) or {}
            raw = {p: later.get(p) for p in s["_lr"]}
            if None in raw.values():
                continue
            ours = {p: corrected(raw[p], lr, means[p], lead) for p, lr in s["_lr"].items()}
            entry = [lead, naqi(ours)[0], naqi(raw)[0], s["aqi"]]
            slot = pending.setdefault(f"{s['id']}:{s['_obs_h'] + lead}", [])
            if all(e[0] != lead for e in slot):
                slot.append(entry)
    keep = sorted(days)[-SKILL_DAYS:]
    return {**state, "v": STATE_V, "pending": pending, "days": {d: days[d] for d in keep}}


def summarize(days):
    out = {}
    for lead in map(str, LEADS):
        for model in ("atmos", "cams", "persistence"):
            tot = [0, 0]
            for d in days.values():
                v = d.get(lead, {}).get(model)
                if v:
                    tot[0] += v[0]
                    tot[1] += v[1]
            if tot[1]:
                out.setdefault(lead, {})[model] = {"mae": round(tot[0] / tot[1], 1), "n": tot[1]}
    return {"days": sorted(days), "leads": out}


def main():
    token = os.environ.get("WAQI_TOKEN")
    if not token:
        sys.exit("WAQI_TOKEN is not set")
    now_h = int(time.time()) // 3600
    raw = fetch_stations(token)
    with ThreadPoolExecutor(16) as ex:
        feeds = list(ex.map(lambda s: fetch_feed(s["uid"], token), raw))
    cams = fetch_cams({cell_of(s["lat"], s["lon"]) for s in raw})
    stations = [st for s, f in zip(raw, feeds) if (st := build_station(s, f, cams, now_h))]
    fill_cities(stations)

    try:
        state = get_json(STATE_URL, tries=1)
    except Exception:
        state = {}
    if state.get("v") != STATE_V:
        state = {}
    means = {}
    for p in POLS:
        v = [s["_lr"][p] for s in stations if p in s["_lr"]]
        means[p] = round(sum(v) / len(v), 3) if v else 0.0
    state = update_skill(state, stations, now_h, means)
    fill_pm10(stations)
    check = spot_check(stations, means)

    public = []
    for s in stations:
        row = {k: v for k, v in s.items() if not k.startswith("_")}
        if s["_lr"]:
            row["r"] = {p: round(v, 3) for p, v in {**s.get("_fill", {}), **s["_lr"]}.items()}
        public.append(row)

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "now.json").write_text(json.dumps({
        "updated": now_h * 3600, "tau_h": TAU_H, "mean": means, "kernel": KERNEL, "neighbours": NEIGHBOURS,
        "check": check, "stations": public,
    }, separators=(",", ":"), ensure_ascii=False))
    (OUT / "skill.json").write_text(json.dumps(summarize(state["days"]), separators=(",", ":")))
    (OUT / "skill-state.json").write_text(json.dumps(state, separators=(",", ":")))
    print(f"{len(public)} stations, {sum('r' in s for s in public)} with a correction, means {means}, check {check}")


if __name__ == "__main__":
    main()
