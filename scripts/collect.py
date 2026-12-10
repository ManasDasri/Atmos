"""Hourly collector: WAQI station readings across India + CAMS forecast (Open-Meteo),
per-station correction ratios, and a running skill score for the corrected forecast."""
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

TAU_H = 24
RATIO_MIN, RATIO_MAX = 1 / 3, 3
STALE_H = 6
LEADS = (1, 6, 24)
SKILL_DAYS = 7
CELL = 0.4
POLLUTANTS = ("pm25", "pm10", "no2", "o3", "so2", "co")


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


def ratio(obs, cams):
    if obs is None or not cams:
        return None
    return min(RATIO_MAX, max(RATIO_MIN, obs / cams))


def corrected(cams, r, lead_h):
    return cams * (r ** math.exp(-lead_h / TAU_H)) if r else cams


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
    d = get_json(f"https://api.waqi.info/feed/@{uid}/?token={token}")
    return d["data"] if d.get("status") == "ok" else None


def fetch_cams(cells):
    out = {}
    keys = sorted(cells)
    for i in range(0, len(keys), 50):
        batch = keys[i:i + 50]
        q = urllib.parse.urlencode({
            "latitude": ",".join(k.split(",")[0] for k in batch),
            "longitude": ",".join(k.split(",")[1] for k in batch),
            "hourly": "us_aqi", "past_days": 1, "forecast_days": 2, "timezone": "GMT",
        })
        res = get_json(f"https://air-quality-api.open-meteo.com/v1/air-quality?{q}")
        for k, r in zip(batch, res if isinstance(res, list) else [res]):
            h = r["hourly"]
            out[k] = {hour_of(t): v for t, v in zip(h["time"], h["us_aqi"]) if v is not None}
    return out


def hour_of(iso):
    dt = datetime.fromisoformat(iso)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp()) // 3600


def build_station(s, feed, cams, now_h):
    obs_t = feed["time"]["iso"] if feed else s["station"]["time"]
    obs_h = hour_of(obs_t)
    try:
        aqi = int(feed["aqi"] if feed else s["aqi"])
    except (TypeError, ValueError):
        return None
    parts = [p.strip() for p in s["station"]["name"].split(",")]
    city = parts[-2] if len(parts) >= 3 and parts[-1] == "India" else parts[-1] if len(parts) > 1 else ""
    iaqi = (feed or {}).get("iaqi", {})
    series = cams.get(cell_of(s["lat"], s["lon"]), {})
    fresh = now_h - obs_h <= STALE_H
    return {
        "id": s["uid"],
        "name": parts[0] if parts[0] else s["station"]["name"],
        "city": city,
        "lat": round(s["lat"], 4),
        "lon": round(s["lon"], 4),
        "aqi": aqi,
        "t": obs_h * 3600,
        "dom": (feed or {}).get("dominentpol"),
        "p": {k: iaqi[k]["v"] for k in POLLUTANTS if k in iaqi},
        "w": {k: iaqi[k]["v"] for k in ("t", "h", "w") if k in iaqi},
        "r": round(ratio(aqi, series.get(obs_h)), 3) if fresh and ratio(aqi, series.get(obs_h)) else None,
        "_obs_h": obs_h,
        "_series": series,
    }


def km(a, b):
    dy = (a["lat"] - b["lat"]) * 111
    dx = (a["lon"] - b["lon"]) * 111 * math.cos(math.radians(a["lat"]))
    return math.hypot(dx, dy)


def fill_cities(stations, radius_km=25):
    named = [s for s in stations if s["city"]]
    for s in stations:
        if not s["city"] and named:
            near = min(named, key=lambda n: km(s, n))
            if km(s, near) <= radius_km:
                s["city"] = near["city"]


def update_skill(state, stations, now_h):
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
        if s["r"] is None:
            continue
        for lead in LEADS:
            target = s["_obs_h"] + lead
            cams = s["_series"].get(target)
            if cams is None:
                continue
            entry = [lead, round(corrected(cams, s["r"], lead)), round(cams), s["aqi"]]
            slot = pending.setdefault(f"{s['id']}:{target}", [])
            if all(e[0] != lead for e in slot):
                slot.append(entry)
    keep = sorted(days)[-SKILL_DAYS:]
    days = {d: days[d] for d in keep}
    return {"pending": pending, "days": days}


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
    state = update_skill(state, stations, now_h)

    OUT.mkdir(parents=True, exist_ok=True)
    public = [{k: v for k, v in s.items() if not k.startswith("_")} for s in stations]
    (OUT / "now.json").write_text(json.dumps({
        "updated": now_h * 3600, "tau_h": TAU_H, "stations": public,
    }, separators=(",", ":"), ensure_ascii=False))
    (OUT / "skill.json").write_text(json.dumps(summarize(state["days"]), separators=(",", ":")))
    (OUT / "skill-state.json").write_text(json.dumps(state, separators=(",", ":")))
    print(f"{len(public)} stations, {sum(s['r'] is not None for s in public)} with a correction, "
          f"{len(state['pending'])} forecasts awaiting truth")


if __name__ == "__main__":
    main()
