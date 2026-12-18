# Atmos

Air quality across India, now and next: [atmos.nyxenn.xyz](https://atmos.nyxenn.xyz)

Search any place, area or city in India and Atmos shows the AQI for the current hour, what to do about it, the next 48 hours with the best morning, afternoon and evening hour to be out, and what's in the air. Send someone tomorrow's plan as a picture in English, Hindi or Kannada, or drag a ring to find the nearest decent air. It installs as an app from the browser (Add to Home Screen).

## How it works

Every hour a GitHub Action runs [`scripts/collect.py`](scripts/collect.py), which writes everything the app needs as static files:

1. Pulls raw PM2.5 and PM10 readings from OpenAQ for every live station in India (mostly CPCB and state boards, about 550) and keeps the last two weeks of each.
2. About twice a day, pulls the CAMS air quality forecast and the ECMWF weather forecast from Open-Meteo for the 0.4° cells that cover India, one small file per cell.
3. Forecasts every station from its own last reading, for the current hour and the 53 after it. A station that only measures PM2.5 or only PM10 gets the other one from its neighbours.
4. Scores its earlier 1, 6 and 24 hour forecasts against the readings that just arrived, next to raw CAMS and a "same as now" baseline (`data/skill.json`). It also hides real stations, along with everything within 0, 10, 40 and 100 km of them, and estimates them from the rest. That gives the error by distance from a sensor, and the "likely" range the app shows.
5. Publishes `site/` to GitHub Pages.

**Now.** Readings reach OpenAQ one to three hours late, and air changes a lot in three hours, so the app never shows an old reading as the present. It shows the forecast for the current hour, made from that reading.

**Anywhere.** For a point without a sensor, the app kriges the log values of the 30 closest stations, for now and for every hour ahead. Within 500 m of a station it uses that station alone.

**Next.** [`site/model.json`](site/model.json) holds a ridge regression per pollutant and lead time. It looks at the station's last day, its last two weeks (daily levels and the usual shape of its day), the CAMS forecast, wind, humidity, rain, mixing height, time of day and season. [`fetch.py`](research/forecast/fetch.py) downloads 22 months of readings and forecasts, and [`train.py`](research/forecast/train.py) fits the model. Plain regression did as well as boosted trees, so it stays small enough to run anywhere.

We kept 15 November to 15 December 2025 aside: nothing was trained or tuned on it. Average error there, in AQI points, at 486 stations:

| Hours ahead | Atmos | Same as now | CAMS alone |
| --- | --- | --- | --- |
| 1 | 18.6 | 21.1 | 84.3 |
| 3 | 30.0 | 44.2 | 84.7 |
| 6 | 33.7 | 60.8 | 84.4 |
| 24 | 37.5 | 41.6 | 85.1 |
| 48 | 41.9 | 49.6 | 84.9 |

Between stations the error is larger: about 50 points within 10 km of a sensor when the readings are three hours old, and about 70 when the nearest is over 100 km away. Two sensors 2 to 3 km apart often differ by 50 themselves.

That month was scored with archived forecasts made close to each hour. From 14 September to 12 December 2026 we could use the forecasts as they were really issued, and there Atmos was off by 15.3 at 1 hour, 29.4 at 6, 33.0 at 24 and 37.5 at 48.

AQI is India's CPCB scale, the higher of the PM2.5 and PM10 sub-indices. It uses hourly concentrations, where the official index uses 24-hour averages, and leaves out the gases.

**Scale.** The browser calls no data API. It downloads the station file, one grid cell and the app itself, so the number of visitors only matters to the CDN.

GitHub runs schedules hours late, so `hourly.yml` waits 55 minutes on the `hourly` environment, starts a deploy and queues itself again. To stop the loop, disable the Hourly workflow.

## Layout

```
site/                  the app: index.html, app.js, style.css, blend.js (the air between stations), tell.js and card.js (the picture you send), far.js (nearest decent air), orb.js (the marble), map.js (the dotted map), service worker
scripts/collect.py     hourly collector and forecast scoring (stdlib only)
scripts/places.py      builds site/places/, the static search index
scripts/india.json     India outline used to keep stations in-country and drawn on the map (Natural Earth, India view, public domain)
research/forecast/     trains site/model.json
research/placement/    sensor placement study for Bengaluru (MILP)
tests/                 pytest
```

## Run it locally

```bash
OPENAQ_KEY=your-key python3 scripts/collect.py   # writes site/data/; the first run takes about 40 minutes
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
