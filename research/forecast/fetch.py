"""Downloads what train.py learns from: Indian stations' raw readings from OpenAQ's public archive, and the CAMS and
ECMWF forecasts for the same hours from Open-Meteo's public bucket (CC BY 4.0).

    pip install numpy omfiles
    OPENAQ_KEY=your-key python3 research/forecast/fetch.py DATA      a few hours, about 1.5 GB; run it again to resume

DATA/obs.npz              v [station, PM2.5 or PM10, hour], ids, lat, lon
DATA/met/cells.npy        the grid cells that hold a station
DATA/met/s-FIELD-HOUR.npy the freshest forecast for every hour, from HOUR on
DATA/met/r-FIELD-HOUR.npy whole runs as issued at HOUR; Open-Meteo keeps them for three months"""
import csv
import gzip
import http.client
import io
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from omfiles import OmFileReader

from train import C, FIELDS, H0, H1, SPLIT

OPENAQ, OPEN_METEO = "openaq-data-archive.s3.amazonaws.com", "openmeteo.s3.amazonaws.com"
HELD_OUT = ("20251115", "20251215")  # the final check was made on these days, so nothing may learn from them
open_to = threading.local()


def request(host, path, headers={}, method="GET"):
    """(headers, body) over a connection each thread keeps open, or None for a 404."""
    for i in range(7):
        try:
            c = getattr(open_to, host, None) or http.client.HTTPSConnection(host, timeout=40)
            setattr(open_to, host, c)
            c.request(method, f"/{path}", headers=headers)
            r = c.getresponse()
            body = r.read()
            if r.status in (200, 206):
                return r.headers, body
            if r.status == 404:
                return None
        except (OSError, http.client.HTTPException):
            pass
        setattr(open_to, host, None)
        time.sleep(0.5 + i)
    raise OSError(f"{host}/{path} is not answering")


def archive_days(loc):
    found, after = [], f"records/csv.gz/locationid={loc}/year=2025/month=01/z"
    while True:
        page = re.findall(r"<Key>([^<]*)", request(OPENAQ, f"?list-type=2&prefix=records/csv.gz/locationid={loc}/&start-after={after}")[1].decode())
        found += [k for k in page if not HELD_OUT[0] <= k[-15:-7] <= HELD_OUT[1]]
        if len(page) < 1000:
            return found
        after = page[-1]


def hourly(loc):
    """[PM2.5 or PM10, hour] means of one station's raw rows. A row stamped 10:00 closes hour 9."""
    total, n = np.zeros((2, H1 - H0)), np.zeros((2, H1 - H0))
    for key in archive_days(loc):
        got = request(OPENAQ, key)
        for r in csv.DictReader(io.StringIO(gzip.decompress(got[1]).decode())) if got else ():
            if r["parameter"] in C.POLS and "g/m" in r["units"] and 0.5 < float(r["value"]) < 1500:
                hour = int(datetime.fromisoformat(r["datetime"]).timestamp() - 1) // 3600 - H0
                if 0 <= hour < H1 - H0:
                    total[list(C.POLS).index(r["parameter"]), hour] += float(r["value"])
                    n[list(C.POLS).index(r["parameter"]), hour] += 1
    v = np.where(n > 0, total / np.maximum(n, 1), np.nan).astype("f4")
    for pol in v:  # twelve equal hours in a row: a stuck sensor, dropped as in collect.build_station
        same = np.r_[False, pol[1:] == pol[:-1]]
        stuck = np.convolve(same, np.ones(11))[:len(pol)] >= 11
        pol[stuck] = np.nan
    return v


class Remote:
    """One .om file in the bucket, read by byte range. Its index sits at the end, so those blocks are kept."""
    BLOCK = 65536

    def __init__(self):
        self.length, self.blocks, self.lock = 0, {}, threading.Lock()

    def size(self, path):
        head = request(OPEN_METEO, path, method="HEAD")
        if head is None:
            raise FileNotFoundError(path)
        self.length = int(head[0]["Content-Length"])
        return self.length

    def read(self, path, a, b):
        return request(OPEN_METEO, path, {"Range": f"bytes={a}-{b - 1}"})[1]

    def cat_file(self, path, start, end):
        if start < self.length * 0.995 or end - start > self.BLOCK:
            return self.read(path, start, end)
        out, first = b"", start // self.BLOCK
        for k in range(first, (end - 1) // self.BLOCK + 1):
            with self.lock:
                if k not in self.blocks:
                    self.blocks[k] = self.read(path, k * self.BLOCK, min(self.length, (k + 1) * self.BLOCK))
            out += self.blocks[k]
        return out[start - first * self.BLOCK:][:end - start]


def grid_index(kind, lat, lon):
    if kind == "cams_global":
        return round((lat + 90) / 0.4), round((lon + 180) / 0.4)
    n = 1280  # ECMWF's octahedral grid: rows from the north pole, each four points longer than the last
    step = 180 / (2 * n + 0.5)
    y = round(n - 1 - (lat - step / 2) / step)
    around = 20 + 4 * y
    return 0, 2 * y * (y - 1) + 20 * y + round(lon / (360 / around)) % around


def save_field(kind, path, out, cells, pool):
    if out.exists():
        return
    try:
        om = OmFileReader.from_fsspec(Remote(), path)
    except FileNotFoundError:
        return
    at = [grid_index(kind, a * C.CELL, b * C.CELL) for a, b in cells]
    np.save(out, np.array(list(pool.map(lambda i: np.asarray(om[i[0], i[1], :]).ravel(), at)), "f4"))


def main():
    data = Path(sys.argv[1])
    (data / "met").mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(64) as pool:
        if not (data / "obs.npz").exists():
            stations = list(C.fetch_stations().values())
            v = np.stack(list(pool.map(hourly, [s["id"] for s in stations])))
            ok = np.isfinite(v).sum((1, 2)) > 500
            np.savez(data / "obs.npz", v=v[ok], **{f: np.array([s[k] for s in stations])[ok] for f, k in (("ids", "id"), ("lat", "lat"), ("lon", "lon"))})
        o = np.load(data / "obs.npz")
        cells = sorted({(round(a / C.CELL), round(b / C.CELL)) for a, b in zip(o["lat"], o["lon"])})
        np.save(data / "met" / "cells.npy", cells)
        held = [C.hour_of(f"{d[:4]}-{d[4:6]}-{d[6:]}T00:00:00+05:30") for d in HELD_OUT]
        for name in FIELDS.values():
            kind, size = ("cams_global", 217) if name.startswith("pm") else ("ecmwf_ifs", 504)
            for c in range(H0 // size, H1 // size + 1):
                if (c + 1) * size <= held[0] or c * size >= held[1] + 24:
                    save_field(kind, f"data/{kind}/{name}/chunk_{c}.om", data / "met" / f"s-{name}-{c * size}.npy", cells, pool)
            for hour in range(SPLIT, H1, 12):
                run = datetime.fromtimestamp(hour * 3600, timezone.utc)
                if run > datetime.now(timezone.utc) - timedelta(1):
                    break
                save_field(kind, f"data_run/{kind}/{run:%Y/%m/%d/%H}00Z/{name}.om", data / "met" / f"r-{name}-{hour}.npy", cells, pool)
            print(name, "done", flush=True)


if __name__ == "__main__":
    main()
