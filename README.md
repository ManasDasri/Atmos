# Atmos

Air quality across India, now and next: [atmos.nyxenn.xyz](https://atmos.nyxenn.xyz)

Search any place, area or city in India and Atmos shows the current AQI, the next 48 hours, PM2.5 and PM10 levels and what to do about it. Slide your walk, school run or market trip to see the air while you're out, with the cleanest morning, afternoon and evening hour for each. Send someone tomorrow's plan as a picture in English, Hindi or Kannada, or drag a ring to find the nearest decent air. It installs as an app from the browser (Add to Home Screen).

## How it works

Every hour a GitHub Action runs [`scripts/collect.py`](scripts/collect.py), which writes everything the app needs as static files:

1. Pulls raw PM2.5 and PM10 readings from OpenAQ for every live station in India (mostly CPCB and state boards, about 530 to 570) and keeps the last day of each.
2. About twice a day, pulls the CAMS air quality forecast and the weather forecast from Open-Meteo for the 0.4° cells that cover India, one small file per cell.
3. Logs Atmos's forecast for 1, 6 and 24 hours ahead, and scores earlier ones against the readings that just arrived, next to raw CAMS and a "same as now" baseline (`data/skill.json`).
4. Hides real stations, along with everything within 0, 10, 40 and 100 km of them, and estimates them from the rest. That gives the error by distance from a sensor, and the "likely" range the app shows.
5. Publishes `site/` to GitHub Pages.

**Now.** For any point, the app kriges the log readings of the 30 closest stations. A station within 500 m is shown as is.

**Next.** [`site/model.json`](site/model.json) holds a ridge regression per pollutant and lead time. It starts from the last day at that point and adds the CAMS forecast, wind, humidity, rain, mixing height and time of day. [`fetch.py`](research/forecast/fetch.py) downloads raw readings from 250 stations across four seasons, and [`train.py`](research/forecast/train.py) fits the model to them. Average error in AQI points, on stations and weeks it was not trained on (24 November to 12 December 2026):

| Hours ahead | Atmos | Same as now | CAMS alone |
| --- | --- | --- | --- |
| 1 | 18.2 | 20.2 | 78.2 |
| 6 | 35.2 | 57.7 | 77.3 |
| 24 | 38.6 | 40.8 | 78.0 |
| 48 | 43.2 | 48.6 | 78.2 |

That test uses archived CAMS and weather forecasts, which were made closer to the hour than a live 48-hour forecast is, so expect live errors at long range to be somewhat higher.

AQI is India's CPCB scale, the higher of the PM2.5 and PM10 sub-indices. It uses hourly concentrations, where the official index uses 24-hour averages, and leaves out the gases.

**Scale.** The browser calls no data API. It downloads the station file, one grid cell and the app itself, so the number of visitors only matters to the CDN.

GitHub runs schedules hours late, so `hourly.yml` waits 55 minutes on the `hourly` environment, starts a deploy and queues itself again. To stop the loop, disable the Hourly workflow.

## Layout

```
site/                  the app: index.html, app.js, style.css, forecast.js, yours.js (your hours), tell.js and card.js (the picture you send), far.js (nearest decent air), orb.js (the marble), map.js (the dotted map), service worker
scripts/collect.py     hourly collector and forecast scoring (stdlib only)
scripts/places.py      builds site/places/, the static search index
scripts/india.json     India outline used to keep stations in-country and drawn on the map (Natural Earth, India view, public domain)
research/forecast/     trains site/model.json
research/placement/    sensor placement study for Bengaluru (MILP)
tests/                 pytest
```

## Run it locally

```bash
OPENAQ_KEY=your-key python3 scripts/collect.py   # writes site/data/; the first run takes about half an hour
python3 -m http.server -d site 4173
```

Get a free OpenAQ key at https://explore.openaq.org/register. The deploy workflow reads it from the `OPENAQ_KEY` repository secret.

```bash
pip install -r research/placement/requirements.txt pytest
pytest
```

## Data and credits

- Readings: CPCB, state pollution control boards and partner networks, via [OpenAQ](https://openaq.org/).
- Forecast: [Copernicus CAMS](https://atmosphere.copernicus.eu/) via [Open-Meteo](https://open-meteo.com/) (CC BY 4.0).
- Place names: [GeoNames](https://www.geonames.org/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), modified) and Wikidata (CC0).
- Map outline: [Natural Earth](https://www.naturalearthdata.com/), India view (public domain).
- Ward boundaries (placement study): [DataMeet Municipal Spatial Data](https://github.com/datameet/Municipal_Spatial_Data/blob/master/Bangalore/BBMP.geojson) (CC BY 4.0).

## Authors

Manas Dasari, Anushree Kasturi
