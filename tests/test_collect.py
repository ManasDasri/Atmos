import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import collect  # noqa: E402

HOUR = 500000
CELL = {"t0": HOUR - 48, **{k: [base + amp * math.sin(i / 3) for i in range(168)] for k, base, amp in
        (("pm25", 60, 30), ("pm10", 90, 40), ("mix", 400, 350), ("wind", 8, 5), ("hum", 55, 20), ("rain", 1, 1))}}
DAY = [80 + 30 * math.cos(i / 4) for i in range(24)]


def station(i, lat, lon, value):
    return {"id": i, "lat": lat, "lon": lon, "aqi": collect.naqi({"pm25": value})[0], "t": HOUR * 3600,
            "c": {"pm25": value}, "h": {"pm25": [value] * 24}}


def test_india_boundary():
    assert collect.inside(77.59, 12.97) and collect.inside(77.21, 28.61)
    assert not collect.inside(90.41, 23.81) and not collect.inside(85.32, 27.71)


def test_indian_aqi():
    assert collect.naqi({"pm25": 60, "pm10": 100}) == (100, "pm25")
    assert collect.naqi({"pm25": 45, "pm10": 250}) == (200, "pm10")
    assert collect.naqi({"pm25": 9999})[0] == 500
    assert collect.naqi({}) == (None, None)


def test_a_reading_belongs_to_the_hour_it_measured_and_dead_channels_are_dropped():
    hist = {}
    collect.add_reading(hist, 7, "pm25", "1970-01-01T10:00:00+00:00", 41.26)
    collect.add_reading(hist, 7, "pm25", "1970-01-01T12:00:00+00:00", 0)
    assert hist == {"7": {"pm25": {"9": 41.3}}}
    assert collect.last_day({"9": 41.3, "5": 20}, 9)[:5] == [41.3, 41.3, 41.3, 20, 20]


def test_place_near_a_severe_station_never_reads_clean():
    severe = station(1, 28.12, 75.40, 400)
    around = [station(i + 2, 28.12 + i / 2, 76.2, 60) for i in range(4)]
    value, dist = collect.spatial([severe, *around], "pm25", {"lat": 28.13, "lon": 75.41})
    assert value > 120 and dist < 3


def test_skill_scores_a_forecast_once_the_reading_arrives(monkeypatch):
    monkeypatch.setattr(collect, "read_cell", lambda *_: CELL)
    state = {}
    now = {**station(7, 20, 75, 80), "h": {"pm25": DAY}}
    collect.update_skill(state, [now], HOUR)
    assert f"7:{HOUR + 6}" in state["pending"]
    later = {**now, "aqi": now["aqi"] + 10, "t": (HOUR + 6) * 3600}
    collect.update_skill(state, [later], HOUR + 6)
    leads = collect.summarize(state["days"])["leads"]
    assert leads["6"]["persistence"] == {"mae": 10.0, "n": 1}


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_browser_and_collector_forecast_the_same():
    cases = [(p, lead) for p in collect.POLS for lead in (1, 5, 24, 31, 96, 110)]
    page = [DAY, CELL, collect.MODEL, cases, NEAR, {"kernel": collect.KERNEL, "neighbours": 30}]
    script = f"""import {{ forecast, lastDay }} from {json.dumps((ROOT / 'site' / 'forecast.js').as_uri())};
const [day, cell, model, cases, near, opts] = {json.dumps(page)};
const ahead = cases.map(([p, l]) => forecast(day, cell, p, {HOUR}, l, model));
console.log(JSON.stringify([...ahead, lastDay(near, "pm25", opts)[0]]));"""
    run = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    got = json.loads(run.stdout)
    want = [collect.forecast(DAY, CELL, p, HOUR, lead) for p, lead in cases] + [collect.spatial(STATIONS, "pm25", SPOT)[0]]
    assert got == pytest.approx(want, rel=1e-6)


STATIONS = [station(i, 20 + i / 7, 75 + (i * i % 5) / 6, 40 + 25 * i) for i in range(7)]
SPOT = {"lat": 20.3, "lon": 75.2}
NEAR = sorted(({**s, "d": collect.km(SPOT, s)} for s in STATIONS), key=lambda s: s["d"])


def test_stations_share_a_clock_and_keep_a_slightly_late_pollutant():
    info = {"id": 1, "name": "A", "city": "", "lat": 28.6, "lon": 77.2}
    pm25 = {str(HOUR - i): 50 + i for i in range(1, 25)}  # an hour behind the network
    pm10 = {str(HOUR - i): 90 + i for i in range(25)}
    both = collect.build_station(info, {"1": {"pm25": pm25, "pm10": pm10}}, HOUR)
    assert both["c"] == {"pm25": 51, "pm10": 90} and both["h"]["pm25"][:3] == [51, 51, 52] and both["t"] == HOUR * 3600
    late = collect.build_station(info, {"1": {"pm25": pm25}}, HOUR)
    assert late["t"] == (HOUR - 1) * 3600 and late["h"]["pm25"][2] == 52
    assert collect.build_station(info, {"1": {"pm25": pm25}}, HOUR + 2) is None
    early = collect.build_station(info, {"1": {"pm25": {**pm25, str(HOUR + 1): 400}}}, HOUR)  # the unfinished hour
    assert early["c"] == {"pm25": 51}
