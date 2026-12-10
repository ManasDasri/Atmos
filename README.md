# Atmos

Air quality across India, now and next: [atmos.nyxenn.xyz](https://atmos.nyxenn.xyz)

Search any street, area or city in India and Atmos shows the current AQI, the next 48 hours, the next 5 days, the pollutant breakdown from the nearest station, and the best time to be outside. It installs as an app from the browser (Add to Home Screen).

## How it works

Every hour a GitHub Action runs [`scripts/collect.py`](scripts/collect.py):

1. Pulls the latest reading from every WAQI station inside India (CPCB, state boards and partner networks, about 470 stations).
2. Pulls the CAMS forecast from Open-Meteo at each station and works out how far off the model is there right now (`observed / model`, clamped to 1/3–3).
3. Logs Atmos's forecast for 1, 6 and 24 hours ahead, and scores the forecasts logged earlier against the readings that just arrived. The scores are published at `data/skill.json` and shown on the site next to the raw model and a "same as now" baseline.
4. Publishes `site/` to GitHub Pages.

In the browser, for any point you pick, Atmos fetches the CAMS forecast for that exact spot and applies the correction from stations within 40 km, weighted by distance. The correction fades toward the raw model with a 24-hour time constant. If a station is within 2 km and reported in the last 3 hours, its reading is shown as-is.

AQI is the US EPA scale throughout, the same one WAQI and Open-Meteo use.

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
