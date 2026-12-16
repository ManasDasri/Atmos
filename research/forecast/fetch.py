"""Downloads what train.py learns from: raw station readings from OpenAQ's public archive, and the CAMS and weather
forecasts for the same hours from Open-Meteo.

    python3 -I research/forecast/fetch.py DATA        about an hour; no key needed"""
import collections
import csv
import gzip
import io
import json
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path

ARCHIVE = "https://openaq-data-archive.s3.amazonaws.com/records/csv.gz"
PERIODS = [("2026-10-25", "2026-12-12"), ("2026-01-05", "2026-01-31"), ("2026-04-10", "2026-04-30"), ("2026-07-10", "2026-07-30")]
SCAN_DAY = date(2026, 12, 10)
LOCATIONS = [*range(1, 13200), *range(3409300, 3409560)]  # id ranges that hold India's stations
STATIONS = 260
WEATHER = {
    "https://air-quality-api.open-meteo.com/v1/air-quality": "pm2_5,pm10",
    "https://historical-forecast-api.open-meteo.com/v1/forecast":
        "wind_speed_10m,boundary_layer_height,relative_humidity_2m,temperature_2m,precipitation",
}


def readings(job):
    """One station's raw rows for one day, or [] if the archive has none."""
    loc, d = job
    url = f"{ARCHIVE}/locationid={loc}/year={d.year}/month={d.month:02d}/location-{loc}-{d:%Y%m%d}.csv.gz"
    for _ in range(3):
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                return list(csv.DictReader(io.StringIO(gzip.decompress(r.read()).decode())))
        except urllib.error.HTTPError:
            return []
        except OSError:
            pass
    return []


def find_stations(pool):
    found = []
    for loc, rows in zip(LOCATIONS, pool.map(readings, [(i, SCAN_DAY) for i in LOCATIONS])):
        if len(rows) > 40 and rows[0]["datetime"].endswith("+05:30") and any(r["parameter"] == "pm25" for r in rows):
            found.append({"id": loc, "name": rows[0]["location"], "lat": float(rows[0]["lat"]), "lon": float(rows[0]["lon"])})
    random.seed(1)
    random.shuffle(found)
    return found[:STATIONS]


def fetch_history(pool):
    stations = find_stations(pool)
    days = []
    for a, b in PERIODS:
        d = date.fromisoformat(a)
        while d <= date.fromisoformat(b):
            days.append(d)
            d += timedelta(1)
    jobs = [(s["id"], d) for s in stations for d in days]
    total = collections.defaultdict(lambda: [0, 0])
    for (loc, _), rows in zip(jobs, pool.map(readings, jobs)):
        for r in rows:
            v = float(r["value"])
            if r["parameter"] in ("pm25", "pm10") and "g/m" in r["units"] and 0 < v < 1500:
                hour = int(datetime.fromisoformat(r["datetime"]).timestamp() - 1) // 3600  # 10:00 closes hour 9
                t = total[loc, r["parameter"], hour]
                t[0] += v
                t[1] += 1
    hist = {str(s["id"]): {"lat": s["lat"], "lon": s["lon"], "name": s["name"], "pm25": {}, "pm10": {}} for s in stations}
    for (loc, pol, hour), (v, n) in total.items():
        hist[str(loc)][pol][hour] = round(v / n, 1)
    return hist


def get(url):
    for i in range(6):
        try:
            with urllib.request.urlopen(url, timeout=90) as r:
                return json.load(r)
        except OSError as e:
            print("retrying:", e, flush=True)
            time.sleep(15 * (i + 1))
    sys.exit("Open-Meteo is not answering")


def fetch_weather(hist):
    ids = [k for k, v in hist.items() if len(v["pm25"]) > 1200]
    out = {k: {} for k in ids}
    for host, fields in WEATHER.items():
        for a, b in PERIODS:
            for i in range(0, len(ids), 25):
                batch = ids[i:i + 25]
                q = {"latitude": ",".join(str(hist[k]["lat"]) for k in batch), "longitude": ",".join(str(hist[k]["lon"]) for k in batch),
                     "hourly": fields, "start_date": a, "end_date": b, "timezone": "GMT", "timeformat": "unixtime"}
                got = get(f"{host}?{urllib.parse.urlencode(q)}")
                for k, x in zip(batch, got if isinstance(got, list) else [got]):  # one place comes back bare
                    hours = x["hourly"].pop("time")
                    for field, values in x["hourly"].items():
                        out[k].setdefault(field, {}).update({t // 3600: v for t, v in zip(hours, values)})
                time.sleep(2.5)
    return out


if __name__ == "__main__":
    data = Path(sys.argv[1])
    data.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(96) as workers:
        history = fetch_history(workers)
    (data / "hist.json").write_text(json.dumps(history))
    (data / "met.json").write_text(json.dumps(fetch_weather(history)))
