"""Builds site/places/, the static search index that site/search.js reads, from GeoNames (CC BY 4.0) and,
for city localities GeoNames lacks, Wikidata (CC0; scripts/localities.csv, queried 2026-12-16).

Run: python3 -I scripts/places.py <folder for downloads>. Files already in the folder are reused.

Each shard holds every place with a name starting with its prefix, most important first. A prefix too big for
one file keeps its top places, is listed in split-prefixes.json, and the rest go into longer prefixes."""
import csv
import gzip
import io
import json
import math
import re
import shutil
import sys
import unicodedata
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "site" / "places"
GEONAMES = "https://download.geonames.org/export/dump/"
SOURCES = {
    "IN.zip": GEONAMES + "IN.zip",
    "admin1CodesASCII.txt": GEONAMES + "admin1CodesASCII.txt",
    "admin2Codes.txt": GEONAMES + "admin2Codes.txt",
}
MAX_GZ = 55_000
TOP = 1000
GONE = {"PPLQ", "PPLH", "PPLW"}  # abandoned, historical, destroyed
ALSO = {"ADM3", "RSTN"}  # subdistricts and railway stations, which are often named after a locality
BIG_CITY = 300_000
CITY_KM = 30


def key(name):
    """Same as key() in site/search.js. Names in other scripts give ""."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return re.sub("[^a-z0-9]", "", plain.lower()) if plain.isascii() else ""


def download(src):
    for file, url in SOURCES.items():
        if not (src / file).exists():
            req = urllib.request.Request(url, headers={"User-Agent": "place-index/1.0", "Accept": "text/csv, */*"})
            with urllib.request.urlopen(req, timeout=300) as r:
                (src / file).write_bytes(r.read())


def place(name, admin, lat, lon, others, pop=0, populated=True):
    return {"name": name, "admin": admin, "lat": round(float(lat), 3), "lon": round(float(lon), 3), "pop": pop,
            "populated": populated, "keys": {k for k in map(key, (name, *others)) if len(k) > 1}}


def geonames(src):
    admin = {}
    for file in ("admin1CodesASCII.txt", "admin2Codes.txt"):
        for line in (src / file).read_text("utf-8").splitlines():
            code, _, name, _ = line.split("\t")
            admin[code] = re.sub(r"\bdistrict\b", "", name, flags=re.I).strip()
    with zipfile.ZipFile(src / "IN.zip").open("IN.txt") as f:
        for line in io.TextIOWrapper(f, "utf-8"):
            r = line.rstrip("\n").split("\t")
            populated = r[6] == "P" and r[7] not in GONE
            state = f"IN.{r[10]}"
            if not (populated or r[7] in ALSO) or state not in admin:  # no state: mostly across the border
                continue
            where = ", ".join(filter(None, (admin.get(f"{state}.{r[11]}"), admin[state])))
            yield place(r[2], where, r[4], r[5], r[3].split(","), int(r[14]) if populated else 0, populated)


def wikidata(known):
    """Localities, each in the district of the nearest known place. Ones with no place nearby are misplaced."""
    cells = defaultdict(list)
    for p in known:
        cells[round(p["lat"], 1), round(p["lon"], 1)].append(p)
    with open(Path(__file__).with_name("localities.csv"), encoding="utf-8") as f:
        for r in csv.DictReader(f):
            lon, lat = map(float, re.findall(r"-?[\d.]+", r["coord"]))
            name = re.split(r"\s*[,(]", r["label"])[0]  # "Kasba, Kolkata"
            near = cells[round(lat, 1), round(lon, 1)]
            if near and key(name):
                nearest = min(near, key=lambda p: math.hypot(p["lat"] - lat, p["lon"] - lon))
                yield place(name, nearest["admin"], lat, lon, r["alts"].split(","))


def rank(places):
    """Most people first. Localities rarely have a population, so being in a big city counts as 1% of the city's:
    Andheri in Mumbai beats the villages called Andheri."""
    cities = [p for p in places if p["pop"] >= BIG_CITY]

    def weight(p):
        best = p["pop"]
        share = 0.01 if p["populated"] else 0.005
        for c in cities:
            dy = abs(p["lat"] - c["lat"]) * 111
            if dy < CITY_KM:
                d = math.hypot(dy, (p["lon"] - c["lon"]) * 111 * math.cos(math.radians(c["lat"])))
                best = max(best, c["pop"] * share * (1 - d / CITY_KM))
        return best

    return sorted(places, key=weight, reverse=True)


def unique(places):
    """One per name and district: the list couldn't tell two apart."""
    seen = {}
    for p in places:
        seen.setdefault((key(p["name"]), p["admin"]), p)
    return list(seen.values())


def encode(prefix, places):
    """{admins, places: [[name, admin index, lat, lon, ...other names with this prefix]]}"""
    admins = {}
    rows = [[p["name"], admins.setdefault(p["admin"], len(admins)), p["lat"], p["lon"],
             *sorted(k for k in p["keys"] if k.startswith(prefix) and k != key(p["name"]))] for p in places]
    return json.dumps({"admins": list(admins), "places": rows}, separators=(",", ":")).encode()


def write(prefix, places, splits):
    data = encode(prefix, places)
    if len(gzip.compress(data)) > MAX_GZ:
        splits.append(prefix)
        data = encode(prefix, [p for i, p in enumerate(places) if i < TOP or prefix in p["keys"]])
        for longer, group in by_prefix(places, len(prefix) + 1, prefix).items():
            write(longer, group, splits)
    (OUT / f"{prefix}.json").write_bytes(data)


def by_prefix(places, n, start=""):
    groups = defaultdict(list)
    for p in places:
        for prefix in {k[:n] for k in p["keys"] if len(k) >= n and k.startswith(start)}:
            groups[prefix].append(p)
    return groups


def main(src):
    download(src)
    known = list(geonames(src))
    places = unique(rank(known + list(wikidata(known))))
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    splits = []
    for prefix, group in by_prefix(places, 2).items():
        write(prefix, group, splits)
    (OUT / "split-prefixes.json").write_text(json.dumps(sorted(splits)))
    print(f"{len(places)} places, {len(list(OUT.iterdir()))} files")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
