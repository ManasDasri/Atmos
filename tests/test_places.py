import gzip
import json
import shutil
import subprocess
from pathlib import Path

import pytest

SITE = Path(__file__).resolve().parents[1] / "site"
PLACES = SITE / "places"

# query -> first result's name, lat, lon
SEARCHES = {
    "Bangalore": ("Bengaluru", 12.97, 77.59),
    "bombay": ("Mumbai", 19.07, 72.88),
    "gurgaon": ("Gurugram", 28.46, 77.03),
    "Allahabad": ("Prayagraj", 25.44, 81.84),
    "Dillī": ("Delhi", 28.65, 77.23),
    "Andheri": ("Andheri", 19.13, 72.85),
    "dwarka": ("Dwarka", 28.59, 77.05),
    "salt lake": ("Salt Lake", 22.58, 88.42),
    "gachibowli": ("Gachibowli", 17.44, 78.34),
    "mumbia": ("Mumbai", 19.07, 72.88),
    "ahemdabad": ("Ahmedabad", 23.03, 72.59),
    "koramangala bangalore": ("Koramangala", 12.93, 77.62),
    "andheri, mumbai": ("Andheri", 19.13, 72.85),
}

NODE = """
import { existsSync, readFileSync } from "node:fs";
globalThis.fetch = async (url) =>
  existsSync(url) ? new Response(readFileSync(url)) : new Response("", { status: 404 });
const { searchPlaces } = await import(process.argv[1]);
const found = {};
for (const q of JSON.parse(process.argv[2])) found[q] = await searchPlaces(q);
const typing = await Promise.all(["le", "leh"].map(searchPlaces));
globalThis.fetch = async () => { throw new Error("offline"); };
console.log(JSON.stringify({ found, typing, offline: await searchPlaces("zirakpur") }));
"""


def test_shards_are_small_and_in_india():
    files = list(PLACES.glob("*.json"))
    assert 400 < len(files) < 2000
    for f in files:
        assert len(gzip.compress(f.read_bytes())) < 60_000, f.name
        if f.name == "split-prefixes.json":
            continue
        shard = json.loads(f.read_text())
        for name, admin, lat, lon, *_ in shard["places"]:
            assert name and shard["admins"][admin], f.name
            assert 6 < lat < 37.5 and 68 < lon < 97.5, name


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_searches():
    queries = [*SEARCHES, "a", "qqqq"]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", NODE, (SITE / "search.js").as_uri(), json.dumps(queries)],
        capture_output=True, text=True, check=True)
    out = json.loads(run.stdout)
    for q, (name, lat, lon) in SEARCHES.items():
        top = out["found"][q][0]
        assert top["name"].startswith(name), (q, top)
        assert abs(top["lat"] - lat) < 0.03 and abs(top["lon"] - lon) < 0.03, (q, top)
        assert len(out["found"][q]) <= 8
    assert out["found"]["a"] == out["found"]["qqqq"] == out["offline"] == []
    assert out["typing"][0] == out["typing"][1] and out["typing"][0][0]["name"] == "Leh"
