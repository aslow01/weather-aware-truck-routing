# Weather-Aware Truck Routing

[![CI](https://github.com/aslow01/weather-aware-truck-routing/actions/workflows/ci.yml/badge.svg)](https://github.com/aslow01/weather-aware-truck-routing/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-informational.svg)](LICENSE)

Plan a truck trip, compare up to three routes by weather risk and travel time, and see the weather along the corridor for the next 48 hours.

- **Live demo:** https://rutas.matiasormeno.com.ar (free Render instance: the first request after a pause can take up to a minute)
- **Video 1, the demo:** VIDEO_1_URL
- **Video 2, how it works:** VIDEO_2_URL

![Denver to Salt Lake City: the recommended route, the checkpoints and the weather heatmap](docs/screenshot.png)

*Denver to Salt Lake City, 35,000 lb, in the Demo storm example (synthetic storms on a calm day).*

## What it does

1. You enter an origin, a destination, a departure time, a time zone, the load weight and a checkpoint spacing (10, 25 or 50 miles).
2. The app finds up to three distinct routes and puts a checkpoint every N miles on each one.
3. Each checkpoint gets the forecast for the hour the truck is expected to be there (the ETA, including mandatory breaks), and is classified Low, Moderate, High, Severe or No Travel. Load weight can raise the wind level.
4. One route is recommended, and the reason says why in numbers ("Route B avoids No Travel conditions (Route A: 100.0 mi). It is 46 min slower than Route A").
5. A heatmap of the corridor plays the weather hour by hour from now to +48 h, so you can see whether leaving later helps.
6. Every level has its reason: "Why this level?" names the variable that decided it and the threshold it crossed; "Why this score?" shows miles x weight = points per level, the same numbers the recommendation compares.
7. A trip cost estimate (fuel, driver, delay) with editable assumptions is shown next to each route. It never changes the ranking.
8. Export the plan: print sheet (two pages), CSV of the checkpoints, JSON, or a share link.
9. Watch a trip: while the tab is open the forecast is re-checked every 15 minutes and a change is explained ("Route B mile 150: High to Severe"). Plans are kept in History (last 10, in the browser only) and can be compared side by side.
10. Fleet board and Driver view (`?view=fleet`, `?view=driver`): sample trips for a dispatcher, one big-type trip for a driver. They are views, not logins, and the data is fictitious.
11. On request, truck stops, rest areas and fuel near each Hours-of-Service stop, from OpenStreetMap (the server queries Overpass; nothing is looked up until you ask).

12. **The road, not only the route.** Routes are named by the roads they use (`I-25 · US 287 · I-80`), and a stretch of 20 miles or more on a US or state highway is flagged. Each checkpoint reads the forecast at the road's own height: passes and summits get a checkpoint of their own with the name and height on the road ("Snoqualmie Pass · 3,022 ft"), with a table of well-known crossings and the Eisenhower Tunnel behind it. Every checkpoint shows temperature, wind chill, sky and visibility. Advisories that never change a level: ice possible, high gusts, low visibility, snow on a pass. Active National Weather Service alerts are intersected with the road and the time the truck gets there ("NWS High Wind Warning · mile 95-130 · until 8:00 AM MST"). Origin and destination show the nearest station's thermometer reading, with the station and the time, and fall back to the forecast. Times are in the zone of each place (Dallas to Atlanta arrives in Eastern time), there is a Leave now button, a metric switch, and a note on how old the forecast is and where the high-resolution model run ends.

13. **Languages:** English, Spanish, French and Portuguese (Brazil), with a switch in the header. Everything is translated, including the reason for the recommendation, the warnings, the errors and the map; units stay mi, mph, in/hr and lb.

Everything on screen can be reproduced without any network in **fixture mode** (recorded routes and truck-stop searches, synthetic storms, a frozen clock).

## How it works

```mermaid
flowchart LR
  UI["React + Leaflet (Vite)"] -->|"GET /api/plan"| API["Django (no DRF, no database)"]
  UI -->|"GET /api/heatmap"| API
  UI -->|"GET /api/stops"| API
  API --> NOM["Nominatim: places"]
  API --> OSRM["OSRM: routes"]
  API --> OM["Open-Meteo: hourly forecast"]
  API -->|"on request"| OVP["Overpass (OpenStreetMap): truck stops"]
```

The plan, then the heatmap:

```mermaid
flowchart TD
  A["Form: origin, destination, departure, weight"] --> B["Geocode both places (cached)"]
  B --> C["OSRM: up to 3 routes, then detours if fewer"]
  C --> D["Filter routes: trip time, spurs, distinct"]
  D --> E["Checkpoints every N miles + ETA with Hours-of-Service stops"]
  E --> F["Open-Meteo: forecast for the ETA hour"]
  F --> G["Risk level per checkpoint (load rule included)"]
  G --> H["Rank routes, write the recommendation"]
  H --> I["/api/plan: routes, checkpoints, reason"]
  I --> J["Page draws map, cards and table"]
  J --> K["/api/heatmap: 49 hourly frames on a lattice along the corridor"]
  K --> L["Canvas heatmap; the slider only changes the frame, no request"]
```

- `backend/planner/domain/` is pure logic with no Django, network or clock: risk rules, Hours of Service, sampling and ETAs, recommendation, heatmap lattice.
- `backend/planner/services/` joins the domain with the clients (`clients/` are ports plus adapters, so tests and fixture mode swap them).
- `backend/planner/views.py` and `middleware.py` are HTTP only: validation errors, one JSON error shape, security headers.
- `frontend/` is a React 19 single page. The map is plain Leaflet created once and driven by an imperative handle; the heatmap is a small raster classified pixel by pixel on a canvas.
- A contract test compares the backend golden files with the frontend mock samples, so the two sides cannot drift apart.

More on the choices and assumptions: [docs/DECISIONS.md](docs/DECISIONS.md).

## Risk rules as implemented

The **exact** value is classified; the screen shows it truncated (wind 54.9 mph shows 54 and is Severe, never rounded up). Shared limits go to the higher level; the No Travel limits of rain and snow are strict (`>`), as the brief writes them.

| Level | Wind (mph) | Rain (in/hr) | Snow (in/hr) |
| --- | --- | --- | --- |
| Low | under 25 | under 0.10 | under 0.5 |
| Moderate | 25 to under 35 | 0.10 to under 0.25 | 0.5 to under 1.0 |
| High | 35 to under 45 | 0.25 to under 0.50 | 1.0 to under 2.0 |
| Severe | 45 to under 55 | 0.50 to 1.00 | 2.0 to 3.0 |
| No Travel | 55 or more | over 1.00 | over 3.0 |

**Load rules** change only the wind level, only upward, using the cargo weight as entered (exactly 30,000 or 40,000 lb does not trigger a rule):

| Wind | up to 30,000 lb | 30,001 to 40,000 lb | over 40,000 lb |
| --- | --- | --- | --- |
| 35 to under 45 mph | High | High | **Severe** |
| 45 to under 55 mph | Severe | **No Travel** | **No Travel** |

A checkpoint's level is the highest of wind (after the load rule), rain and snow. Its popup lists the reasons with the numbers that decided it.

## Recommendation logic

Routes are compared on this key, smaller is better, **at the precision shown on screen** so the explanation always matches the cards:

1. No Travel miles. No Travel is worse than any amount of Severe, so a route with any No Travel is never recommended while another route has none.
2. Severe miles, 3. High miles, 4. mile-weighted average risk (0.01), 5. travel time in whole minutes (breaks included), 6. distance, then the route id.

The route options themselves are filtered: no option may take more than 1.5 times the fastest route's trip time (Hours-of-Service stops included), share 80% or more of its length with another option, or contain an out-and-back spur. When OSRM returns fewer than three, up to six waypoint detours are tried, and the app says "Only 2 distinct routes were found" instead of padding the list.

## Assumptions and limits

- Routing is OSRM's car profile with a **65 mph truck speed cap**. No traffic, no truck restrictions (height, weight, hazmat), ferries are not excluded.
- ETAs follow the US Hours-of-Service minimum for a driver who starts with full hours: a 30-minute break after 8 hours of driving and a 10-hour rest after 11. The 14-hour window and the 60/70-hour limits never bind on a trip of at most 3,000 miles, so they are not modeled.
- Wind is the sustained 10 m wind, not gusts (gusts are shown in the popup). A checkpoint stands for the stretch around it; per-level miles are rounded separately, so they can differ from the total by 0.1.
- The forecast covers about 5 days; accuracy drops with lead time. A departure outside the forecast is rejected with a clear message.
- **Closures and chain laws are not checked.** The page says so and links the traveler-information site of each state the route crosses.
- **The routing is a car profile unless you give it a key.** Set `WTR_ORS_API_KEY` (a free [OpenRouteService](https://openrouteservice.org/) key) to route as a heavy goods vehicle; OSRM stays as the fallback when ORS cannot answer, and `meta.routing_engine` says which one drew the trip. Without a key, a truck can be sent over a two-lane US highway or a county road; the page names the roads, flags US and state highway stretches of 20 miles or more, and does not claim to know lanes, grades or truck restrictions. A self-hosted router with a truck profile is the real fix.
- **How far the forecast can be trusted.** Open-Meteo's high-resolution HRRR run covers 18 to 48 hours; after it a coarser global model answers, and the page says "then a global model" when a route arrives later. A forecast 24 to 72 hours ahead is marked a trend and beyond that an outlook. HRRR itself exists only over the contiguous United States.
- **National Weather Service data is for the United States** (Alaska and Hawaii included, Canada not). An alert is shown where its zones (the machine-readable part) cover the road; an alert whose words name a road its zones do not cover is not shown. If the NWS is slow or down the plan is complete and says "NWS alerts unavailable". The station thermometer needs a report under two hours old; otherwise the model's value is shown.
- **Elevation comes from a 90 m ground model.** It reads the mountain above a tunnel, so well-known passes and the Eisenhower Tunnel take the height on the road from a table; a pass outside the table can be off by a few hundred feet, and a tunnel outside it by more. If the elevation lookup fails the plan says "passes not checked" instead of looking fine.
- **The made-up weather is labeled.** The Demo storm and fixture mode have no forecast model: the page says "Demo weather · not a real forecast" and the alerts say "Demo".
- Free public APIs have rate limits; results are cached (plans 5 minutes, geocodes 30 days, truck-stop searches 6 hours). The hosted instance is a free Render service and sleeps when idle.
- The "Demo storm" example and fixture mode use **synthetic** storms. They are labeled on screen and exist so every risk level and the load rule can be seen on a calm day.

## Run it locally

You need Python 3.11 with [uv](https://docs.astral.sh/uv/) and Node 24.

```powershell
# Backend (PowerShell)
cd backend
uv sync
$env:DJANGO_DEBUG = "1"
uv run python manage.py runserver 127.0.0.1:8000
```

```bash
# Backend (bash)
cd backend && uv sync
DJANGO_DEBUG=1 uv run python manage.py runserver 127.0.0.1:8000
```

```bash
# Frontend, in another terminal (proxies /api to 127.0.0.1:8000)
cd frontend && npm ci && npm run dev    # http://localhost:5173
```

**Fixture mode** (no network, two recorded trips: Denver to Salt Lake City and Chicago to Minneapolis, frozen clock 2026-12-10 15:00 UTC):

```bash
cd frontend && npm run build
cd ../backend && WTR_MODE=fixture DJANGO_DEBUG=1 uv run python manage.py runserver 127.0.0.1:8000   # http://127.0.0.1:8000
```

In PowerShell, set `$env:WTR_MODE = "fixture"` and `$env:DJANGO_DEBUG = "1"` first. To work on the UI without a backend: `npm run dev:mock`.

## Tests

```bash
cd backend && uv run pytest && uv run ruff check . && uv run ruff format --check .
cd frontend && npm run typecheck && npm test && npm run e2e && npm run check:bundle
```

- **Backend (pytest):** risk classification at every boundary with exact values, load rules, ETA-hour weather slots, Hours of Service, route filters and detours, recommendation ordering and its structured explanation, the stops endpoint and its Overpass client (mirrors, throttle, deadline, cache), API contract and errors, security headers, fixture mode with golden files.
- **Frontend (Vitest):** formatting, time zones, validation, heatmap raster, route labels, popup and truck models, API client, the contract drift test, and the pure modules of the newer features (risk explanation, trip cost, CSV/JSON export, watch diff, history, compare, fleet, driver view, the browser store, stop search).
- **End to end (Playwright, Chromium, desktop and 360 px):** the whole app against Django in fixture mode. Every test fails on a console error, a page error, a CSP violation or a request to any host but the app and the map tiles.

## Quality

CI (`.github/workflows/ci.yml`) runs on every push and pull request: backend (ruff, ruff format, pytest), frontend (typecheck, Vitest, build, bundle budget), **end to end in Linux** (Playwright with its own Chromium and system fonts), dependency audit (`npm audit` and `pip-audit`) and the Docker build. The same e2e suite also passes on Windows.

### What is tested

| Layer | Tool | Count |
| --- | --- | --- |
| Backend: domain, services, clients, API, fixtures | pytest | 1,270 tests |
| Frontend: pure modules, API client, contract drift, catalogs of the four languages, no loose text | Vitest | 501 tests in 52 files |
| Weather relay (Cloudflare Worker rules, no network) | node --test | 14 tests |
| Whole app, desktop and 360 px, including each language | Playwright | 158 passed, 54 skipped on purpose (a test written for one viewport is skipped in the other; the screenshot spec only runs on request), 0 failed, on Windows and in Linux (Docker) |
| Lint and format | ruff | 95 files clean |
| Types | TypeScript strict | 0 errors |
| Dependencies | npm audit, pip-audit | 0 known vulnerabilities |

### Measured results

Measured on 10 Dec 2026 on a Windows laptop, in fixture mode (no network), for Denver to Salt Lake City, 35,000 lb, 25 mi checkpoints. Numbers that need the hosted URL are not measured yet and are marked so.

| What | Result |
| --- | --- |
| Plan response time, fixture mode | about 90 ms for the first request; about 11 ms when it is repeated (cached) |
| Plan response size | 87.8 KB raw, 43.2 KB gzipped (2 routes, 22 and 23 checkpoints, with the explanation data) |
| Stops response (one stop, 10 mi) | about 1 KB, a few ms from the recorded search |
| Frontend bundle (`dist`) | entry JS 184.4 KB gzipped (the English catalog included) plus three language chunks of about 13 KB loaded on demand; CSS 25.9 KB gzipped; fonts 44 KB (budgets 185 / 27 / 150 KB, 15 KB per language chunk, checked in CI) |
| Plan time, live mode on a laptop, empty caches (11 Dec) | Seattle to Spokane 16.3 s (places 2.0, routing 6.8, elevation 2.3, forecast 5.2); Denver to Salt Lake City 10.0 s (routing 6.8, elevation 1.3, forecast 1.9). The NWS alerts and the station readings are asked for while the forecast is, and added under 10 ms. OSRM's public server is most of it. |
| Plan time on Render, awake and after a cold start | to measure on Render (add up to 50 s for a cold start) |
| Heatmap time on Render | to measure on Render |
| Lighthouse (mobile) on the hosted URL | to measure on Render |

### Speed

Measured on 11 Dec 2026 on a Windows laptop, live mode (Open-Meteo through the relay, the public OSRM server), headless Chromium, timed from the click. Before this work, Seattle to Spokane took 16.3 s with nothing on screen until the end.

| Trip | Empty caches: first route on the map | all routes and cards | weather on every card | final plan | Same trip again |
| --- | --- | --- | --- | --- | --- |
| Seattle to Spokane | 2.1 s | 6.8 s | 8.1 s | 10.1 s | 0.10 s |
| Denver to Salt Lake City | 2.4 s | 7.8 s | 10.1 s | 11.1 s | 0.08 s |
| Chicago to Minneapolis | 2.0 s | 4.4 s | 5.4 s | 5.4 s | 0.08 s |
| An example card after `/api/prewarm` | | | | 0.09 to 0.10 s | |

What changed: the plan streams (`/api/plan/stream`), so the page shows a step tracker at once, the first route at about 2 s and each route's weather as it arrives; the keep-warm call (`/api/prewarm`, every 10 minutes from a cron) plans the example trips ahead; the scripts and the places list are served gzipped (the entry script goes from 599 KB to 184 KB on the wire); places typed from the suggestion list go as coordinates and skip a geocode; and a second request for a trip that is already being built joins that build instead of starting another. What is left is the detour search on the public OSRM server (one request a second, 4 to 8 s between the first route and all of them). Two ways to remove it: a free OpenRouteService key (`WTR_ORS_API_KEY`, also routes trucks as heavy goods vehicles; not exercised live here) or an OSRM of your own (`WTR_OSRM_URL`, `WTR_OSRM_MIN_INTERVAL_S=0`). Render's free plan has less CPU than this laptop, so expect somewhat higher numbers there. Under load, at most `WTR_MAX_PLAN_BUILDS` different trips are built at once; one more is answered `busy` (503, `Retry-After: 5`) and the page offers to try again.

### Languages

`frontend/src/i18n/` has one catalog per language (`en.ts` is the source; `es.ts`, `fr.ts`, `pt.ts` must have the same keys, which the type checker and a test enforce). The language comes from `?lang=`, then the saved choice, then the browser, then English. The sentences the API used to write (reasons, warnings, errors) are built in the browser from their data, so no language needs a new backend. A CI test fails on any visible text written straight into a component. End-to-end tests (`e2e/i18n.spec.ts`) walk the same trip in each language at 1366 and 360 px, and `e2e/i18n-shots.spec.ts` takes the screenshots. See `docs/DECISIONS.md`, "Languages".

## Structure

```text
backend/    Django project: planner/domain, planner/services, planner/clients, tests, recorded fixtures
frontend/   Vite + React + Leaflet, unit tests, Playwright e2e, dev-samples for mock mode
shared/     risk-cases.json: the same risk cases run by pytest and Vitest
Dockerfile  builds the frontend, then serves it with gunicorn and WhiteNoise
render.yaml Render blueprint
```

## Deployment

One Docker web service on Render's free plan serves the API and the built frontend from a single origin (so no CORS). `render.yaml` holds the settings: `DJANGO_SECRET_KEY` is generated, `WTR_MODE=live`, health check at `/api/health`. It runs one gunicorn worker with eight threads on purpose: the cache lives in the process, so a second worker would split it.

**Keeping it fast.** A plan streams as it is built (`/api/plan/stream`, newline-delimited JSON: places, a first route, the routes, each route's weather, alerts, then the plan). Call `GET /api/prewarm` every 10 minutes (a cron, a free Cloudflare Worker): it plans the three example trips for the next two hours, so a click on one is answered from the cache, and it keeps the free instance awake. Optional settings: `WTR_MAX_PLAN_BUILDS` (different trips planned at once, 4), `WTR_STREAM_MAX_CONCURRENT` (plan requests open at once, 6; Render runs 8 threads), `WTR_ORS_API_KEY` (heavy goods vehicle routing, see Assumptions), `WTR_OSRM_URL` and `WTR_OSRM_MIN_INTERVAL_S` (an OSRM of your own). The container runs as a non-root user; the Content Security Policy allows the app itself, the OpenStreetMap tile host and, for the anonymous usage beacon, `metricas.matiasormeno.com.ar` (the browser talks to nothing else). The access log omits query strings, so the places a user types never reach the logs.

## Data sources and licenses

- Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), through a small Cloudflare Worker relay (`infra/weather-proxy`) on the hosted demo, so the free tier's per-IP limit is not spent by a shared host. Alerts and station observations from the [National Weather Service](https://www.weather.gov/) (`api.weather.gov`, US public domain).
- Routing by [OSRM](https://project-osrm.org/) public demo server; geocoding by [Nominatim](https://nominatim.org/); truck stops by [Overpass](https://overpass-api.de/) (OpenStreetMap data, ODbL; names are volunteer data and are shown as text only).
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL), tiles by the OpenStreetMap Foundation. The recorded fixtures are OSM-derived data.
- Typefaces: [Geist and Geist Mono](https://github.com/vercel/geist-font) by Vercel (SIL Open Font License 1.1), subset to Latin and served from the app itself; the license text is in `frontend/src/assets/fonts/OFL.txt`.
- Code: MIT, see `LICENSE`.

## Author

I designed, directed and verified this project, and I build with AI tools.
