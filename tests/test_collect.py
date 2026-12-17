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
INFO = {"id": 7, "name": "A", "city": "", "lat": 28.6, "lon": 77.2}


def series(value, last=HOUR):
    """Two weeks of readings with a daily swing, ending at hour last."""
    return {str(last - i): round(value + 20 * math.sin((last - i) * math.pi / 12), 1) for i in range(collect.PAST)}


def station(i, lat, lon, pm25, pm10=None):
    c = {p: v for p, v in (("pm25", pm25), ("pm10", pm10)) if v}
    return {"id": i, "lat": lat, "lon": lon, "t": HOUR, "c": c, "f": {p: [v, v * 1.5] for p, v in c.items()}}


def test_india_boundary():
    assert collect.inside(77.59, 12.97) and collect.inside(77.21, 28.61)
    assert not collect.inside(90.41, 23.81) and not collect.inside(85.32, 27.71)


def test_station_names():
    assert collect.split_name("Sector - 62, Noida - UPPCB") == ("Sector - 62", "Noida")
    assert collect.split_name("North Campus, DU, Delhi - IMD") == ("North Campus, DU", "Delhi")
    assert collect.split_name("Haldia") == ("Haldia", "")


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
    assert collect.last_day([41.3, None, None, None, 20] + [None] * 19)[:5] == [41.3, 41.3, 41.3, 20, 20]


def test_place_near_a_severe_station_never_reads_clean():
    around = [station(i + 2, 28.12 + i / 2, 76.2, 60) for i in range(4)]
    now, later = collect.blend([station(1, 28.12, 75.40, 400), *around], "pm25", {"lat": 28.13, "lon": 75.41})
    assert math.exp(now) > 110 and later > now


def test_a_late_station_is_brought_up_to_the_hour_not_passed_off_as_now():
    late = collect.build_station(INFO, {"7": {"pm25": series(80, HOUR - 3), "pm10": series(120)}}, HOUR, CELL)
    assert late["t"] == HOUR and len(late["f"]["pm25"]) == collect.AHEAD
    past = collect.habits([series(80, HOUR - 3).get(str(HOUR - 3 - i)) for i in range(collect.PAST)])
    assert late["f"]["pm25"][0] == collect.forecast(past, CELL, "pm25", HOUR - 3, 3)
    assert late["f"]["pm10"][0] == late["c"]["pm10"] == series(120)[str(HOUR)]


def test_a_sensor_far_cleaner_than_its_neighbours_is_marked_and_pulled_towards_them():
    stations = [station(1, 28.1, 75.4, 5, 10), *(station(i + 2, 28.1 + i / 50, 75.45, 200, 300) for i in range(5))]
    collect.doubt_lone_clean(stations)
    assert [s.get("odd", False) for s in stations] == [True] + [False] * 5
    assert 5 < stations[0]["f"]["pm25"][0] < 200 and stations[1]["f"]["pm25"][0] == 200


def test_stuck_and_silent_stations_are_dropped():
    stuck = {h: 50 for h in series(80) if int(h) % 5}  # with hours missing
    assert collect.build_station(INFO, {"7": {"pm25": stuck}}, HOUR, CELL) is None
    assert collect.build_station(INFO, {"7": {"pm25": series(80, HOUR - collect.STALE_H - 1)}}, HOUR, CELL) is None


def test_a_few_hours_of_history_are_enough():
    new = {str(HOUR - i): 60 + i for i in range(5)}
    assert all(v > 3 for v in collect.build_station(INFO, {"7": {"pm25": new}}, HOUR, CELL)["f"]["pm25"])


def test_missing_pollutant_comes_from_neighbours():
    stations = [station(i, 20 + i / 5, 75, 60, 120) for i in range(6)] + [station(9, 20.5, 75.1, 120)]
    collect.fill_missing(stations)
    assert 120 < stations[-1]["f"]["pm10"][0] < 240 and "pm10" not in stations[-1]["c"]


def test_skill_scores_a_forecast_once_the_reading_arrives(monkeypatch):
    monkeypatch.setattr(collect, "read_cell", lambda *_: CELL)
    state, hist = {}, {"7": {"pm25": series(80), "pm10": series(100)}}
    collect.update_skill(state, [collect.build_station(INFO, hist, HOUR, CELL)], hist)
    assert f"7:{HOUR + 6}" in state["pending"]
    was = collect.naqi({p: hist["7"][p][str(HOUR)] for p in collect.POLS})[0]
    hist["7"]["pm25"][str(HOUR + 6)], hist["7"]["pm10"][str(HOUR + 6)] = 200, 100
    collect.update_skill(state, [collect.build_station(INFO, hist, HOUR + 6, CELL)], hist)
    score = collect.summarize(state["days"])["leads"]["6"]["persistence"]
    assert score == {"mae": abs(collect.naqi({"pm25": 200, "pm10": 100})[0] - was), "n": 1}


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_browser_and_collector_blend_the_same():
    stations = [station(i, 20 + i / 7, 75 + (i * i % 5) / 6, 40 + 25 * i) for i in range(7)]
    spot = {"lat": 20.3, "lon": 75.2}
    near = sorted(({**s, "d": collect.km(spot, s)} for s in stations), key=lambda s: s["d"])
    script = f"""import {{ blend }} from {json.dumps((ROOT / 'site' / 'blend.js').as_uri())};
console.log(JSON.stringify(blend({json.dumps(near)}, "pm25", {json.dumps({"kernel": collect.KERNEL, "neighbours": 30})})));"""
    run = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    assert json.loads(run.stdout) == pytest.approx([math.exp(v) for v in collect.blend(stations, "pm25", spot)], rel=1e-6)
