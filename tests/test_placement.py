import sys
from pathlib import Path

import pytest

pytest.importorskip("pulp")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "research" / "placement"))

import optimize  # noqa: E402
from shapely.geometry import Point  # noqa: E402


def test_network_respects_budget_counts_and_boundary(tmp_path, monkeypatch):
    monkeypatch.setattr(optimize, "OUTPUT_PATH", tmp_path / "network.json")
    out = optimize.run_milp_optimization()
    city = optimize.get_city_boundary()
    assert out["total_cost"] <= optimize.TOTAL_BUDGET
    assert out["total_sensors"] == optimize.TOTAL_SENSORS
    assert out["reference_sensors"] == optimize.REF_SENSORS
    assert all(city.contains(Point(s["lon"], s["lat"])) for s in out["sensors"])
    assert 0 < out["coverage_percentage"] <= 100
