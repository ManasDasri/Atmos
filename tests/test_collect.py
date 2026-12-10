import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import collect  # noqa: E402


def test_india_boundary():
    assert collect.inside(77.59, 12.97)
    assert collect.inside(77.21, 28.61)
    assert not collect.inside(90.41, 23.81)
    assert not collect.inside(85.32, 27.71)


def test_ratio_is_clamped_and_decays_to_raw_model():
    assert collect.ratio(300, 50) == 3
    assert collect.ratio(10, 100) == 1 / 3
    assert collect.ratio(150, None) is None
    assert collect.corrected(100, 2, 0) == 200
    assert 100 < collect.corrected(100, 2, 24) < 200
    assert round(collect.corrected(100, 2, 24 * 20)) == 100
    assert collect.corrected(100, None, 6) == 100


def test_skill_scores_forecasts_once_truth_arrives():
    series = {h: 100 for h in range(990, 1040)}
    st = {"id": 7, "aqi": 150, "r": 1.5, "_obs_h": 1000, "_series": series}
    state = collect.update_skill({}, [st], now_h=1000)
    assert "7:1001" in state["pending"] and "7:1024" in state["pending"]

    later = {**st, "aqi": 140, "_obs_h": 1001}
    state = collect.update_skill(state, [later], now_h=1001)
    lead1 = next(iter(state["days"].values()))["1"]
    assert lead1["persistence"] == [10, 1]
    assert lead1["cams"] == [40, 1]
    assert lead1["atmos"][1] == 1 and lead1["atmos"][0] < 40

    summary = collect.summarize(state["days"])
    assert summary["leads"]["1"]["cams"] == {"mae": 40.0, "n": 1}
