# Atmos

Air quality across India, now and next: [atmos.nyxenn.xyz](https://atmos.nyxenn.xyz)

Search any street, area or city in India and Atmos shows the current AQI, the next 48 hours, the next 5 days, PM2.5 and PM10 levels, what to do about it, and the best time to be outside. It installs as an app from the browser (Add to Home Screen).

## How it works

Every hour a GitHub Action runs [`scripts/collect.py`](scripts/collect.py):

1. Pulls the latest reading from every WAQI station inside India (CPCB, state boards and partner networks, roughly 470 to 620 stations, depending on how many are reporting), and converts them back to µg/m³.
2. Pulls the CAMS PM2.5 and PM10 forecast from Open-Meteo at each station and works out how far off the model is there right now (`observed / model`, clamped to 1/3–3).
3. Logs Atmos's forecast for 1, 6 and 24 hours ahead, and scores the forecasts logged earlier against the readings that just arrived. The scores are published at `data/skill.json` and shown on the site next to the raw model and a "same as now" baseline.
4. Hides real stations, along with everything within 0, 10, 40 and 100 km of them, and estimates them from the rest. That gives the average error by distance from a sensor, and the "likely" range the app shows.
5. Publishes `site/` to GitHub Pages.

In the browser, for any point you pick, Atmos fetches the CAMS forecast for that spot and corrects it by kriging the model's error from the 30 closest stations. Close to a station the correction follows it; far from every station it settles on the country-wide average error, and the app labels the number a rough estimate. The local part of the correction fades with a 24-hour time constant. If a station is within 500 m and reported in the last 3 hours, its reading is shown as-is.

AQI is India's CPCB scale, the higher of the PM2.5 and PM10 sub-indices. It uses hourly concentrations, where the official index uses 24-hour averages, and leaves out the gases.

GitHub runs schedules hours late, so each deploy run queues the next one through the `hourly` environment, which has a 55-minute wait timer. To stop the loop, disable the Deploy workflow.

## Layout

```
site/                  the app: index.html, app.js, style.css, service worker, faces
scripts/collect.py     hourly collector and forecast scoring (stdlib only)
scripts/india.json     India outline used to keep stations in-country (Natural Earth, public domain)
research/placement/    sensor placement study for Bengaluru (MILP)
tests/                 pytest
```

## Run it locally

```bash
WAQI_TOKEN=your-token python3 scripts/collect.py   # writes site/data/
python3 -m http.server -d site 4173
```

Get a WAQI token at https://aqicn.org/data-platform/token/. The deploy workflow reads it from the `WAQI_TOKEN` repository secret.

```bash
pip install -r research/placement/requirements.txt pytest
pytest
```

## Data and credits

- Readings: [World Air Quality Index Project](https://waqi.info/) and the originating agencies.
- Forecast: [Copernicus CAMS](https://atmosphere.copernicus.eu/) via [Open-Meteo](https://open-meteo.com/) (CC BY 4.0). Search uses the Open-Meteo geocoding API.
- Map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
- Faces: [Winkfold](https://winkfold.akoder.xyz) (`@winkfold/avatars`, MIT), pre-rendered to `site/faces/`.
- Ward boundaries (placement study): [DataMeet Municipal Spatial Data](https://github.com/datameet/Municipal_Spatial_Data/blob/master/Bangalore/BBMP.geojson) (CC BY 4.0).

## Authors

Manas Dasari, Anushree Kasturi
