"""Hourly collector. Raw station readings across India (OpenAQ), a forecast grid (CAMS and weather via Open-Meteo),
and running accuracy checks, all written as static files so the app makes no API calls of its own.
Everything is computed in PM2.5 and PM10 concentrations and reported on India's CPCB AQI scale."""
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(os.environ.get("ATMOS_OUT", ROOT / "site" / "data"))
STATE_URL = os.environ.get("ATMOS_STATE_URL", "https://atmos.nyxenn.xyz/data/state.json")
INDIA = json.loads((Path(__file__).parent / "india.json").read_text())
MODEL = json.loads((ROOT / "site" / "model.json").read_text())

STALE_H = 6  # a station this late still beats its neighbours, once its own forecast carries it to the present
PAST = 24 * 14  # hours of readings behind a forecast
AHEAD = 54  # hours published from the current one: the 48 the app shows, and slack for a late run
LEADS = (1, 6, 24)
SKILL_DAYS = 7
CELL = 0.4
GRID_MAX_AGE_H = 12  # CAMS updates twice a day; 2 x 2,112 cells x 2 calls stays inside Open-Meteo's free daily quota
NEIGHBOURS = 30
# How alike two stations' log readings are, by distance: (variance, length km) terms plus station noise.
# Chosen by hiding each station in turn. site/blend.js reads these from now.json.
KERNEL = {"terms": [[0.1, 20], [0.25, 300]], "noise": 0.15}
# How far a station's unusual PM10 tells of its PM2.5, and the other way round, where it only measures one.
BORROW = {"pm25": 0.7, "pm10": 0.5}
BUCKETS = (2, 10, 40, 100, 10000)
POLS = {"pm25": 2, "pm10": 1}  # OpenAQ parameter ids
AIR = {"pm25": "pm2_5", "pm10": "pm10", "no2": "nitrogen_dioxide", "o3": "ozone", "so2": "sulphur_dioxide",
       "co": "carbon_monoxide"}
SKY = {"temp": "temperature_2m", "hum": "relative_humidity_2m", "wind": "wind_speed_10m", "rain": "precipitation",
       "mix": "boundary_layer_height"}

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


def naqi(conc):
    """conc: {pol: ug/m3}. Returns (index, dominant pollutant)."""
    subs = {p: interp(NAQI[p], c) for p, c in conc.items() if c is not None}
    if not subs:
        return None, None
    dom = max(subs, key=subs.get)
    return round(subs[dom]), dom


def get_json(url, tries=4, headers=None):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "atmos-collector", **(headers or {})})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            if i == tries - 1 or getattr(e, "code", None) == 404:
                raise
            time.sleep(15 * (i + 1))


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


def cell_of(lat, lon):
    return f"{round(lat / CELL) * CELL:.1f}_{round(lon / CELL) * CELL:.1f}"


def hour_of(iso):
    return int(datetime.fromisoformat(iso).timestamp()) // 3600


def openaq(path, tries=4, **query):
    return get_json(f"https://api.openaq.org/v3/{path}?{urllib.parse.urlencode(query)}", tries,
                    headers={"X-API-Key": os.environ["OPENAQ_KEY"]})["results"]


def split_name(full):
    """"Sector - 62, Noida - UPPCB" is ("Sector - 62", "Noida"): the board goes, and the last part is the city."""
    parts = [p.strip() for p in full.replace("_", " ").rsplit(" - ", 1)[0].removesuffix(", India").split(",")]
    return ", ".join(parts[:-1]) or parts[0], parts[-1] if len(parts) > 1 else ""


def fetch_stations():
    out = {}
    for loc in openaq("locations", iso="IN", limit=1000):
        lat, lon = loc["coordinates"]["latitude"], loc["coordinates"]["longitude"]
        if loc["isMobile"] or not inside(lon, lat):
            continue
        name, city = split_name(loc["name"])
        out[loc["id"]] = {"id": loc["id"], "name": name, "city": city, "lat": round(lat, 4), "lon": round(lon, 4),
                          "sensors": {s["id"]: s["parameter"]["name"] for s in loc["sensors"]
                                      if s["parameter"]["name"] in POLS}}
    return out


def add_reading(hist, station, pol, iso, value):
    """hist: {station: {pol: {hour: ug/m3}}}. A reading stamped 10:00 covers the hour before it, so it belongs to hour 9."""
    if value is not None and 0.5 < value < 1500:  # 0 means a dead channel
        hour = (int(datetime.fromisoformat(iso).timestamp()) - 1) // 3600
        hist.setdefault(str(station), {}).setdefault(pol, {})[str(hour)] = round(value, 1)


def fetch_latest(stations, hist, now_h):
    since = datetime.fromtimestamp((now_h - STALE_H) * 3600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for pol, pid in POLS.items():
        page, rows = 1, [None] * 1000
        while len(rows) == 1000:
            rows = openaq(f"parameters/{pid}/latest", limit=1000, page=page, datetime_min=since)
            page += 1
            for r in rows:
                if r["locationsId"] in stations:
                    add_reading(hist, r["locationsId"], pol, r["datetime"]["utc"], r["value"])


def backfill(stations, hist, now_h):
    """The last two weeks of stations new to us, one sensor a second to stay under OpenAQ's 60 requests a minute."""
    since = datetime.fromtimestamp((now_h - PAST) * 3600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for s in stations.values():
        for sensor, pol in s["sensors"].items():
            started = time.monotonic()
            try:
                for r in openaq(f"sensors/{sensor}/hours", datetime_from=since, limit=PAST + 24, tries=2):
                    add_reading(hist, s["id"], pol, r["period"]["datetimeTo"]["utc"], r["value"])
            except OSError as e:  # OpenAQ fails on the odd sensor; its history then builds up hour by hour
                print(f"no history for sensor {sensor}: {e}", flush=True)
            time.sleep(max(0, 1.02 - time.monotonic() + started))


def fetch_grid(now_h):
    """Forecast for every cell over India, one small file each: the app downloads only the cell it needs."""
    folder, stamp = OUT / "grid", OUT / "grid" / "at.json"
    if stamp.exists() and now_h - json.loads(stamp.read_text()) < GRID_MAX_AGE_H:
        return
    folder.mkdir(parents=True, exist_ok=True)
    half = CELL / 2
    cells = [(i * CELL, j * CELL) for i in range(15, 94) for j in range(170, 245)
             if any(inside(j * CELL + dx, i * CELL + dy) for dx in (-half, 0, half) for dy in (-half, 0, half))]
    for n in range(0, len(cells), 100):
        batch = cells[n:n + 100]
        q = {"latitude": ",".join(f"{a:.1f}" for a, _ in batch), "longitude": ",".join(f"{b:.1f}" for _, b in batch),
             "past_days": 2, "forecast_days": 5, "timezone": "GMT", "timeformat": "unixtime"}
        air, sky = (get_json(f"https://{host}?{urllib.parse.urlencode({**q, 'hourly': ','.join(names.values())})}")
                    for host, names in (("air-quality-api.open-meteo.com/v1/air-quality", AIR),
                                        ("api.open-meteo.com/v1/forecast", SKY)))
        for (a, b), x, y in zip(batch, air, sky):
            row = {"t0": x["hourly"]["time"][0] // 3600}
            for names, src in ((AIR, x), (SKY, y)):
                for k, field in names.items():
                    row[k] = [None if v is None else round(v, 1) for v in src["hourly"][field]]
            (folder / f"{cell_of(a, b)}.json").write_text(json.dumps(row, separators=(",", ":")))
        time.sleep(21)  # 200 calls per batch against a limit of 600 a minute
    stamp.write_text(json.dumps(now_h))


def read_cell(lat, lon):
    path = OUT / "grid" / f"{cell_of(lat, lon)}.json"
    return json.loads(path.read_text()) if path.exists() else None


def km(a, b):
    dy = (a["lat"] - b["lat"]) * 111
    dx = (a["lon"] - b["lon"]) * 111 * math.cos(math.radians((a["lat"] + b["lat"]) / 2))
    return math.hypot(dx, dy)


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


def weigh(target, near):
    """Ordinary kriging weights for [(km, station)]."""
    a = [[cov(km(p, q)) + (KERNEL["noise"] if p is q else 0) for _, q in near] for _, p in near]
    own, one = solve(a, [cov(d) for d, _ in near]), solve(a, [1] * len(near))
    spare = (1 - sum(own)) / sum(one)
    return [w + spare * v for w, v in zip(own, one)]


def blend(stations, pol, target, hide_km=0):
    """Log readings at target, one per published hour, from other stations at least hide_km away. None if there are none."""
    near = sorted(((d, s) for s in stations if s is not target and pol in s["f"] and (d := km(target, s)) >= hide_km),
                  key=lambda x: x[0])[:NEIGHBOURS]
    if not near:
        return None
    weights = weigh(target, near)
    return [sum(w * math.log(v) for w, v in zip(weights, hour)) for hour in zip(*(s["f"][pol] for _, s in near))]


def last_day(y):
    """The newest 24 of y (newest first), gaps filled from the nearest hour that has a reading."""
    have = [i for i, v in enumerate(y[:24]) if v is not None]
    return [y[min(have, key=lambda k: abs(k - i))] for i in range(24)]


def log(v):
    return math.log(max(v, 3))


def mean(v, default=None):
    v = [x for x in v if x is not None]
    return sum(v) / len(v) if v else default


def stuck(y):
    """Whether a sensor only repeats itself. y: hourly values, newest first, None where missing."""
    seen = [v for v in y[:24] if v is not None][:12]
    return len(seen) >= 8 and len(set(seen)) == 1


def habits(y):
    """What a station's last two weeks say. y: PAST hourly ug/m3, newest first, None where missing. Everything in logs."""
    day = last_day(y)
    y = [None if v is None else log(v) for v in y]
    days = [y[i:i + 24] for i in range(0, PAST, 24)]
    level = [mean(d) if sum(v is not None for v in d) >= 8 else None for d in days]
    level[0] = level[0] or mean(days[0])
    round_hour = [mean(y[max(0, i - 1):i + 2]) for i in range(PAST)]  # an hour either side, so one spike isn't a habit
    out = {"day": [log(v) for v in day], "recent": [log(sum(day[:n]) / n) for n in (1, 3, 6, 24)]}
    week = mean(level[:7])
    out["level"] = [level[1] if level[1] is not None else out["recent"][3], week, mean(level)]
    out["same3"] = [mean([round_hour[i + 24 * d] for d in range(3)], out["day"][i]) for i in range(24)]
    out["same7"] = [mean([round_hour[i + 24 * d] for d in range(7)], out["day"][i]) for i in range(24)]
    out["shape"] = [mean([round_hour[i + 24 * d] - level[d] for d in range(PAST // 24)
                          if level[d] is not None and round_hour[i + 24 * d] is not None], 0) for i in range(24)]
    out["rise"] = out["recent"][0] - (out["recent"][0] if round_hour[24] is None else round_hour[24])
    return out


def features(past, cell, pol, hour, lead):
    """What the forecast looks at, or None if the cell doesn't reach. past: habits() of readings up to hour."""
    n, f = hour - cell["t0"], hour - cell["t0"] + lead
    if n < 23 or f >= len(cell[pol]):
        return None
    cams = cell[pol]
    try:
        sky = [[math.log(max(cell["mix"][i], 20)), math.log1p(cell["wind"][i]), cell["hum"][i] / 100,
                math.log1p(cell["rain"][i])]
               for i in (*range(n - 23, n + 1), *range(f - 23, f + 1))]
        cams_now, cams_then = sum(cams[n - 23:n + 1]) / 24, sum(cams[f - 23:f + 1]) / 24
    except TypeError:  # a gap in the grid
        return None
    sky_now = [sum(v) / 24 for v in zip(*sky[:24])]
    sky_then = [sum(v) / 24 for v in zip(*sky[24:])]

    def clock(h):
        return [fn(2 * math.pi * k * ((h + 5.5) % 24) / 24) for k in (1, 2, 3) for fn in (math.sin, math.cos)]

    ago, year = -lead % 24, 2 * math.pi * (hour + lead) / 24 / 365.25
    return [*past["recent"], past["day"][ago],
            log(cams_now), log(cams[n]), log(cams[f]), log(cams_then),
            *sky[-1], *(a - b for a, b in zip(sky[-1], sky_now)), *(a - b for a, b in zip(sky_then, sky_now)),
            *clock(hour + lead), *clock(hour),
            *past["level"], past["same3"][ago], past["same7"][ago], past["shape"][ago] - past["shape"][0],
            past["shape"][ago], past["rise"], math.sin(year), math.cos(year)]


def forecast(past, cell, pol, hour, lead):
    """ug/m3 at hour + lead, blending the two trained leads either side."""
    x = features(past, cell, pol, hour, lead)
    if x is None:
        return None
    leads, rows = MODEL["leads"], MODEL[pol]
    hi = next((i for i, v in enumerate(leads) if v >= lead), len(leads) - 1)
    lo = max(hi - (leads[hi] > lead), 0)
    at = [row[0] + sum(w * v for w, v in zip(row[1:], x)) for row in (rows[lo], rows[hi])]
    share = (lead - leads[lo]) / (leads[hi] - leads[lo]) if hi != lo else 0
    return math.exp(at[0] + (at[1] - at[0]) * max(0, min(1, share)))


def build_station(s, hist, now_h, cell):
    """c: the last measured values, at hour t. f: ug/m3 for AHEAD hours from now_h, forecast from each pollutant's own
    last reading, so nothing old is ever passed off as now."""
    c, f, ends = {}, {}, {}
    for pol, readings in hist.get(str(s["id"]), {}).items():
        own = max((int(h) for h in readings if int(h) <= now_h), default=0)
        if now_h - own > STALE_H:
            continue
        y = [readings.get(str(own - i)) for i in range(PAST)]
        if stuck(y):
            continue
        past = habits(y)
        ahead = [y[0] if h == own else forecast(past, cell, pol, own, h - own) for h in range(now_h, now_h + AHEAD)]
        if None not in ahead:
            c[pol], f[pol], ends[pol] = y[0], ahead, own
    if not c:
        return None
    return {**{k: s[k] for k in ("id", "name", "city", "lat", "lon")}, "t": max(ends.values()), "c": c, "f": f}


def fill_missing(stations):
    """A station with one pollutant gets the other from its neighbours, shifted by how unusual its own one is there."""
    filled = []
    for s in stations:
        for pol, other in (("pm25", "pm10"), ("pm10", "pm25")):
            if pol not in s["f"]:
                theirs, usual = blend(stations, pol, s), blend(stations, other, s)
                if theirs and usual:
                    filled.append((s, pol, [math.exp(a + BORROW[pol] * (math.log(v) - b))
                                            for a, b, v in zip(theirs, usual, s["f"][other])]))
    for s, pol, values in filled:  # only now, so no guess feeds another
        s["f"][pol] = values


def spot_check(stations, sample=150):
    """Hide a station (and everything within 0/10/40/100 km of it), estimate it from the rest, compare.
    Returns {bucket km: [n, AQI error, error of using the nearest station as is, log error that two in three stay within]}."""
    rows = {b: [] for b in BUCKETS}
    full = [s for s in stations if len(s["c"]) == 2]
    for s in full:
        s["now"] = naqi({p: v[0] for p, v in s["f"].items()})[0]
    for hide in (0, 10, 40, 100):
        for s in full[::max(1, len(full) // sample)]:
            est = {p: blend(full, p, s, hide) for p in POLS}
            if None in est.values():
                continue
            got = naqi({p: math.exp(v[0]) for p, v in est.items()})[0]
            d, near = min((km(s, o), o["now"]) for o in full if o is not s and km(s, o) >= hide)
            off = abs(math.log(max(got, 1) / max(s["now"], 1)))
            rows[next(b for b in BUCKETS if d <= b)].append((abs(got - s["now"]), abs(near - s["now"]), off))
    for s in full:
        del s["now"]
    return {str(b): [len(r), round(sum(x[0] for x in r) / len(r), 1), round(sum(x[1] for x in r) / len(r), 1),
                     round(sorted(x[2] for x in r)[int(len(r) * 2 / 3)], 3)] for b, r in rows.items() if len(r) >= 20}


def doubt_lone_clean(stations):
    """A sensor far cleaner than everything around it may be right, or broken: mark it "odd" and give its neighbours a say."""
    leaned = []
    for s in stations:
        others = naqi({p: math.exp(blend(stations, p, s)[0]) for p in POLS})[0]
        if others > 2 * naqi({p: s["f"][p][0] for p in POLS})[0] + 20:
            here = {"lat": s["lat"], "lon": s["lon"]}  # not the station itself, so its own reading still counts
            leaned.append((s, {p: [math.exp(v) for v in blend(stations, p, here)] for p in POLS}))
    for s, f in leaned:
        s.update(f=f, odd=True)


def update_skill(state, stations, hist):
    """pending: {station:hour: [[lead, Atmos, CAMS, same as now]]}, each scored once that hour's reading is in."""
    pending, days = state.setdefault("pending", {}), state.setdefault("days", {})
    for key in list(pending):
        sid, hour = key.split(":")
        real = {p: r.get(hour) for p, r in hist.get(sid, {}).items()}
        if len(real) < 2 or None in real.values():
            continue
        day = datetime.fromtimestamp(int(hour) * 3600, timezone.utc).strftime("%Y-%m-%d")
        for lead, *guesses in pending.pop(key):
            for model, guess in zip(("atmos", "cams", "persistence"), guesses):
                tot = days.setdefault(day, {}).setdefault(str(lead), {}).setdefault(model, [0, 0])
                tot[0] += abs(guess - naqi(real)[0])
                tot[1] += 1
    for s in stations:
        cell, now = read_cell(s["lat"], s["lon"]), {p: hist[str(s["id"])][p].get(str(s["t"])) for p in s["c"]}
        if cell is None or len(now) < 2 or None in now.values():
            continue
        past = {p: habits([hist[str(s["id"])][p].get(str(s["t"] - i)) for i in range(PAST)]) for p in POLS}
        for lead in LEADS:
            ours = {p: forecast(past[p], cell, p, s["t"], lead) for p in POLS}
            slot = pending.setdefault(f"{s['id']}:{s['t'] + lead}", [])
            if None not in ours.values() and all(e[0] != lead for e in slot):
                raw = {p: cell[p][s["t"] + lead - cell["t0"]] for p in POLS}
                slot.append([lead, naqi(ours)[0], naqi(raw)[0], naqi(now)[0]])
    newest = max(s["t"] for s in stations)
    state["pending"] = {k: v for k, v in pending.items() if v and int(k.split(":")[1]) > newest - 12}
    state["days"] = {d: days[d] for d in sorted(days)[-SKILL_DAYS:]}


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
    if not os.environ.get("OPENAQ_KEY"):
        sys.exit("OPENAQ_KEY is not set")
    now_h = int(time.time()) // 3600
    try:
        state = get_json(STATE_URL)
    except urllib.error.HTTPError as e:
        if e.code != 404:  # anything else would throw away the history and the scores
            raise
        state = {}  # first run
    known = fetch_stations()
    hist = state.setdefault("hist", {})
    had = {i for i, pols in hist.items() if any(pols.values())}
    fetch_latest(known, hist, now_h)
    backfill({i: s for i, s in known.items() if str(i) in hist and str(i) not in had}, hist, now_h)
    state["hist"] = hist = {s: {p: {h: v for h, v in r.items() if int(h) >= now_h - PAST - STALE_H} for p, r in pols.items()}
                            for s, pols in hist.items()}
    try:
        fetch_grid(now_h)
    except OSError as e:
        if not (OUT / "grid" / "at.json").exists():
            raise
        print(f"kept the last forecast grid: {e}")  # good for two days
    stations = [st for s in known.values() if (cell := read_cell(s["lat"], s["lon"]))
                and (st := build_station(s, hist, now_h, cell))]
    # One station listed twice, under an old and a new id: the fresher one stays.
    stations = list({(s["lat"], s["lon"]): s for s in sorted(stations, key=lambda s: s["t"])}.values())
    if len(stations) < 100:
        sys.exit(f"only {len(stations)} stations: keeping the last good files")
    update_skill(state, stations, hist)
    check = spot_check(stations)
    fill_missing(stations)
    doubt_lone_clean(stations)
    for s in stations:
        s["f"] = {p: [round(v) if v >= 10 else round(v, 1) for v in vs] for p, vs in s["f"].items()}

    OUT.mkdir(parents=True, exist_ok=True)
    now = {"updated": int(time.time()), "hour": now_h, "kernel": KERNEL, "neighbours": NEIGHBOURS, "check": check,
           **{k: MODEL[k] for k in ("leads", "spread", "tested")}, "stations": stations}
    for name, body in (("now", now), ("skill", summarize(state["days"])), ("state", state)):
        (OUT / f"{name}.json").write_text(json.dumps(body, separators=(",", ":"), ensure_ascii=False))
    print(f"{len(stations)} of {len(known)} stations fresh, check {check}")


if __name__ == "__main__":
    main()
