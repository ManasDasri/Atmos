# Sensor placement for Bengaluru

Where should a city with a fixed budget put its air quality sensors? This study answers that for Bengaluru with a mixed-integer linear program.

## Setup

- **City:** the union of the 243 BBMP wards ([DataMeet](https://github.com/datameet/Municipal_Spatial_Data/blob/master/Bangalore/BBMP.geojson), CC BY 4.0), 709.7 km². Simplified copy in `data/wards.geojson`.
- **Candidates:** a 1.5 km grid inside the boundary, 313 sites.
- **Sensors:** reference grade (₹2 lakh, 4 km radius) and monitoring grade (₹50,000, 3 km radius).
- **Constraints:** budget ₹60 lakh, exactly 104 sensors, exactly 4 reference sensors, at most one sensor per site, and per 4 km block between 0.7x and 1.5x the city-wide average density, so sensors don't cluster.
- **Objective:** maximise the summed priority of covered sites. Priority mixes PM2.5, population density and traffic, scaled by a predicted urbanisation score (reference sensors count 1.5x).

Solved with HiGHS through PuLP.

## Result

From `data/network.json` (`python optimize.py` regenerates it byte-for-byte):

| | |
|---|---|
| Sensors | 104 (4 reference, 100 monitoring) |
| Cost | ₹58 lakh of ₹60 lakh |
| Area covered | 626.2 km² of 709.7 km² (88.2%) |
| Sum of all sensor circles | 3,028.2 km² |

Coverage is the actual union of the sensor circles intersected with the city boundary, computed in UTM zone 43N.

## Limits

The per-site inputs are not measurements yet:

- PM2.5 and population density are modelled from the distance to the nearest of 55 named zones (`zones.py`).
- The urbanisation score comes from a random forest trained on synthetic data (`ml_model.py`).

So the result shows how the method behaves, not a deployable plan.

## Next

The Atmos app now logs real station readings and its own forecast errors every hour across India. The next version of this study replaces the modelled inputs with that data, and places sensors where they would cut forecast error the most: put the next sensor where the map is most uncertain.
