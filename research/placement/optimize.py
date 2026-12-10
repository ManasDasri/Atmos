import json
import math
from pathlib import Path
from pulp import LpProblem, LpMaximize, LpVariable, lpSum, LpStatus, HiGHS, value
from shapely import transform as shp_transform
from shapely.geometry import shape, Point
from shapely.ops import unary_union
import numpy as np
import pyproj
from zones import BENGALURU_ZONES
from ml_model import predict_urbanization

HERE = Path(__file__).resolve().parent
WARDS_PATH = HERE / "data" / "wards.geojson"
OUTPUT_PATH = HERE / "data" / "network.json"

TOTAL_BUDGET = 6000000
REF_SENSOR_COST = 200000
MON_SENSOR_COST = 50000
TOTAL_SENSORS = 104
REF_SENSORS = 4
REF_RANGE_KM = 4
MON_RANGE_KM = 3
GRID_SPACING_KM = 1.5

TO_UTM = pyproj.Transformer.from_crs("EPSG:4326", "EPSG:32643", always_xy=True)


def to_utm(geom):
    return shp_transform(geom, lambda xy: np.column_stack(TO_UTM.transform(xy[:, 0], xy[:, 1])))


def get_city_boundary():
    with open(WARDS_PATH) as f:
        wards = json.load(f)["features"]
    return unary_union([shape(w["geometry"]) for w in wards])


def generate_grid_candidates(polygon):
    minx, miny, maxx, maxy = polygon.bounds
    lat_step = GRID_SPACING_KM / 111.0
    lon_step = lat_step / math.cos(math.radians((miny + maxy) / 2))

    candidates = []
    lon = minx
    while lon <= maxx:
        lat = miny
        while lat <= maxy:
            if polygon.contains(Point(lon, lat)):
                nearest_zone, min_dist = min(
                    ((z, math.dist((lat, lon), z["center"]) * 111) for z in BENGALURU_ZONES),
                    key=lambda t: t[1],
                )
                traffic_str = nearest_zone["traffic"]
                traffic_val = {"High": 0.9, "Medium": 0.6, "Low": 0.3}.get(traffic_str, 0.5)
                decay = max(0.2, 1.0 - (min_dist / 15.0))
                simulated_pm25 = int((100 * decay) + 20)
                simulated_pop_density = int((20000 * decay) + 1000)
                urban_score = predict_urbanization(lat, lon, simulated_pop_density, traffic_val)
                candidates.append({
                    "id": f"G{len(candidates):03d}",
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                    "pm25": simulated_pm25,
                    "traffic": traffic_str,
                    "pop_density": simulated_pop_density,
                    "urbanization_score": round(float(urban_score), 3),
                    "nearest_zone": nearest_zone["name"],
                })
            lat += lat_step
        lon += lon_step
    return candidates


def run_milp_optimization():
    polygon = get_city_boundary()
    city_utm = to_utm(polygon)
    area_km2 = city_utm.area / 1e6
    candidates = generate_grid_candidates(polygon)
    print(f"City area {area_km2:.1f} km², {len(candidates)} candidate sites")

    prob = LpProblem("Atmos_Sensor_Deployment", LpMaximize)
    ref_vars = {c["id"]: LpVariable(f"ref_{c['id']}", cat="Binary") for c in candidates}
    mon_vars = {c["id"]: LpVariable(f"mon_{c['id']}", cat="Binary") for c in candidates}

    priority = {}
    for c in candidates:
        t_mult = {"High": 1.5, "Medium": 1.0, "Low": 0.5}.get(c["traffic"], 1.0)
        ml_multiplier = 1.0 + c["urbanization_score"]
        priority[c["id"]] = (c["pm25"] * 0.4 + (c["pop_density"] / 100) * 0.4 + (t_mult * 50) * 0.2) * ml_multiplier
        c["priority"] = round(priority[c["id"]], 1)

    prob += lpSum(priority[c["id"]] * (ref_vars[c["id"]] * 1.5 + mon_vars[c["id"]]) for c in candidates)
    prob += lpSum(ref_vars[i] * REF_SENSOR_COST + mon_vars[i] * MON_SENSOR_COST for i in ref_vars) <= TOTAL_BUDGET
    prob += lpSum(mon_vars.values()) + lpSum(ref_vars.values()) == TOTAL_SENSORS
    prob += lpSum(ref_vars.values()) == REF_SENSORS
    for i in ref_vars:
        prob += mon_vars[i] + ref_vars[i] <= 1

    buckets = {}
    for c in candidates:
        buckets.setdefault((math.floor(c["lat"] / 0.04), math.floor(c["lon"] / 0.04)), []).append(c["id"])
    density = TOTAL_SENSORS / len(candidates)
    for ids in buckets.values():
        placed = lpSum(mon_vars[i] + ref_vars[i] for i in ids)
        prob += placed >= math.floor(density * len(ids) * 0.7)
        prob += placed <= math.ceil(density * len(ids) * 1.5)

    prob.solve(HiGHS(msg=False))
    if LpStatus[prob.status] != "Optimal":
        raise RuntimeError(f"MILP status {LpStatus[prob.status]}")

    sensors = []
    for c in candidates:
        if value(ref_vars[c["id"]]) > 0.5:
            sensors.append({**c, "type": "reference", "range_km": REF_RANGE_KM, "cost": REF_SENSOR_COST})
        elif value(mon_vars[c["id"]]) > 0.5:
            sensors.append({**c, "type": "monitoring", "range_km": MON_RANGE_KM, "cost": MON_SENSOR_COST})

    discs = [to_utm(Point(s["lon"], s["lat"])).buffer(s["range_km"] * 1000, 64) for s in sensors]
    theoretical = sum(d.area for d in discs) / 1e6
    covered = unary_union(discs).intersection(city_utm).area / 1e6

    output = {
        "budget": TOTAL_BUDGET,
        "total_cost": sum(s["cost"] for s in sensors),
        "total_sensors": len(sensors),
        "reference_sensors": sum(s["type"] == "reference" for s in sensors),
        "monitoring_sensors": sum(s["type"] == "monitoring" for s in sensors),
        "reference_sensor_cost": REF_SENSOR_COST,
        "monitoring_sensor_cost": MON_SENSOR_COST,
        "candidate_sites": len(candidates),
        "grid_spacing_km": GRID_SPACING_KM,
        "city_area_km2": round(area_km2, 1),
        "covered_km2": round(covered, 1),
        "coverage_percentage": round(covered / area_km2 * 100, 1),
        "theoretical_coverage_km2": round(theoretical, 1),
        "sensors": sensors,
    }
    OUTPUT_PATH.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(sensors)} sensors, ₹{output['total_cost']:,}, covers {output['coverage_percentage']}% of the city")
    return output


if __name__ == "__main__":
    run_milp_optimization()
