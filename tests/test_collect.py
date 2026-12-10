import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import collect  # noqa: E402


def test_india_boundary():
    assert collect.inside(77.59, 12.97)
    assert collect.inside(77.21, 28.61)
    assert not collect.inside(90.41, 23.81)
    assert not collect.inside(85.32, 27.71)


def test_indian_aqi_from_us_readings():
    assert collect.conc_from_us("pm25", 100) == 35.5
    assert collect.naqi({"pm25": 60, "pm10": 100}) == (100, "pm25")
    assert collect.naqi({"pm25": 45, "pm10": 250}) == (200, "pm10")
    assert collect.naqi({"pm25": 9999})[0] == 500
    assert collect.naqi({}) == (None, None)


def test_correction_fades_to_the_country_wide_bias():
    assert collect.log_ratio(900, 50) == math.log(6)
    assert collect.log_ratio(150, None) is None
    assert round(collect.corrected(100, math.log(2), 0, 0)) == 200
    assert round(collect.corrected(100, math.log(2), 0, 24 * 20)) == 100


def test_spatial_follows_near_stations_and_falls_back_far_away():
    near = [{"lat": 20 + i / 100, "lon": 75, "_lr": {"pm25": 0.8}} for i in range(8)]
    assert collect.spatial(near, "pm25", 0, {"lat": 20.03, "lon": 75.01})[0] > 0.6
    value, dist = collect.spatial(near, "pm25", 0, {"lat": 32, "lon": 90})
    assert abs(value) < 0.05 and dist > 1000


def test_pm25_only_sensors_are_not_overruled_by_a_far_pm10_station():
    local = [{"lat": 23.2 + i / 20, "lon": 85.9, "_lr": {"pm25": -1.5}} for i in range(4)]
    far = {"lat": 24.5, "lon": 85.9, "_lr": {"pm25": -0.4, "pm10": 0.5}}
    stations = [*local, far]
    spot = {"lat": 23.21, "lon": 85.91}
    before = collect.spatial(stations, "pm10", 0.5, spot)[0]
    collect.fill_pm10(stations)
    assert "_fill" not in far
    assert collect.spatial(stations, "pm10", 0.5, spot)[0] < before - 0.4


def test_skill_scores_forecasts_once_truth_arrives():
    series = {h: {"pm25": 60.0} for h in range(990, 1040)}
    st = {"id": 7, "aqi": 200, "_lr": {"pm25": math.log(1.5)}, "_obs_h": 1000, "_series": series}
    means = {"pm25": 0.0}
    state = collect.update_skill({}, [st], 1000, means)
    assert "7:1001" in state["pending"] and "7:1024" in state["pending"]

    later = {**st, "aqi": 190, "_obs_h": 1001}
    state = collect.update_skill(state, [later], 1001, means)
    lead1 = next(iter(state["days"].values()))["1"]
    assert lead1["persistence"] == [10, 1]
    assert lead1["cams"] == [90, 1]
    assert lead1["atmos"][1] == 1 and lead1["atmos"][0] < 90

    summary = collect.summarize(state["days"])
    assert summary["leads"]["1"]["cams"] == {"mae": 90.0, "n": 1}
