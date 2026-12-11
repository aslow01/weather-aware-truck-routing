# Decisions and assumptions

This page lists how I read the brief where it was open, the pipeline, and what I assumed. It is short on purpose.

## How I read the brief

| Topic | What I decided | Why |
| --- | --- | --- |
| Risk bands | Half-open bands. The exact value is classified; the screen shows it truncated (54.9 mph shows 54 and is Severe). | The shown number never contradicts the level. |
| Boundaries | A shared limit goes to the higher level. The No Travel limits of rain (1.00) and snow (3.00) are strict (`>`), as the brief writes them. | Follows the table word by word. |
| Wind | Sustained 10 m wind, not gusts. Gusts are shown in the popup only. | The rule table has one wind value and no gust rule. |
| Rain | Rain plus showers. Not total precipitation. | Total precipitation includes melted snow, so snow would count twice. |
| Snow | Snowfall depth per hour, in inches. | It is the value the snow bands use. |
| Load rules | They change only the wind level, only upward, with the weight as entered. Exactly 30,000 or 40,000 lb does not trigger a rule. | The brief says "over". |
| Checkpoint level | The highest of wind (after the load rule), rain and snow. | One level per checkpoint, with the reasons listed in the popup. |
| Weather time | The forecast for the hour of the ETA, not for now. The hour is the one that contains the ETA. | A truck that arrives at 6 pm drives in the 6 pm weather. |
| Truck time | OSRM segment times, capped at 65 mph, plus the US Hours-of-Service minimum: a 30-minute break after 8 h of driving, a 10-hour rest after 11 h. | OSRM has only a car profile; breaks change ETAs a lot on long trips. |
| Three routes | OSRM alternatives first; if fewer than three pass the filters, up to six waypoint detours are tried. The app says "Only 2 distinct routes were found" instead of padding. | Honest result over a fake third route. |
| Route filters | An option must not take more than 1.5 times the fastest trip time (breaks included), share 70% or more of its miles with another option, contain an out-and-back spur, or (for an alternative, not the main route) run less than half of its miles on numbered highways. | Avoids near-copies, silly detours and "different" routes that only swap an Interstate for farm roads. |
| Recommendation | Smaller is better, in this order: No Travel miles, Severe miles, High miles, mile-weighted average risk, travel time, distance. Compared at the precision shown on screen. | Any No Travel is worse than any amount of Severe. The reason sentence always matches the cards. |
| Heatmap | A lattice of at most 200 nodes along the corridor, 49 hourly frames loaded at once, drawn on one canvas. The slider makes no request. | Smooth scrubbing and a small response. |
| Demo storm | A synthetic storm set, labeled on screen. Fixture mode and the "Demo storm" example use it. | A calm day would never show every risk level. |

## Pipeline

```mermaid
flowchart LR
  P["Places"] --> R["Routes (OSRM)"]
  R --> F["Filters and detours"]
  F --> C["Checkpoints and ETAs (Hours of Service)"]
  C --> W["Forecast at each ETA hour (Open-Meteo)"]
  W --> K["Risk per checkpoint (bands + load rule)"]
  K --> M["Route summary"]
  M --> Q["Ranking and reason"]
  F --> H["Heatmap lattice, 49 frames"]
```

The domain steps (checkpoints, ETAs, risk, ranking, lattice) are pure functions with unit tests. The network steps sit behind small interfaces, so tests and fixture mode replace them.

## Assumptions and limits

- The driver starts with full Hours-of-Service hours and drives as soon as allowed. The 14-hour window and the 60/70-hour limits never bind on a trip of at most 3,000 miles, so they are not modeled.
- No traffic, no truck restrictions (height, weight, hazmat). Ferries are not excluded.
- A checkpoint stands for the stretch of road around it. Miles per level are rounded separately, so they can differ from the total by 0.1.
- Forecast accuracy drops with lead time. A departure outside the forecast range is rejected with a clear message. Gaps in the data use the nearest forecast hour, and the popup says so.
- Free public APIs have rate limits, so results are cached (plans 5 minutes, geocodes 30 days).
- The hosted instance is a free Render service. It sleeps when idle, so the first request can take up to a minute.
- Fixture mode has two recorded trips: Denver to Salt Lake City and Chicago to Minneapolis.

## Watching, history and the fleet board

- Everything saved in the browser (`wtr.watch`, `wtr.history`, `wtr.fleet`) goes through one versioned store with a schema check. A blocked, full, oversized or tampered value is dropped silently; the app never fails because of it. When storage is blocked, watching and the fleet board say so and History keeps its plans only until the tab closes.
- Watching re-checks every 15 minutes while the tab is open and when the tab becomes visible again after 15 minutes. A new result never replaces the plan on screen: a strip offers "Show updated plan". Browser notifications are asked for only after a click on "Allow notifications".
- Dispatcher and driver are views of the same static app (`?view=fleet`, `?view=driver`), not logins. The sample fleet is fictitious and labelled once on the board ("Sample fleet loaded"); rows that run on the made-up storm say "Demo storm".
- The change strip is compact (title, one line of text, actions) so that, with a change pending, the first route card title is still above the fold at 1366x768; an e2e checks it.

## Explaining the risk, and trip cost

- **"Why this level?" and "Why this score?" use the numbers the recommendation uses.** The API sends, per route, `score_breakdown` (miles x weight = points per level) and, per checkpoint, `decider` (the variable that set the level and the threshold it crossed). The UI never re-derives the verdict. If a route arrives without a breakdown the UI rebuilds it from `miles_by_level`, and shows it only when it reproduces `avg_risk` to the cent: an explanation that does not add up to the number on the card is worse than none.
- **Trip cost is shown, not ranked.** The recommendation keeps the order of the recommendation key (No Travel miles, Severe, High, average risk, time, distance). Cost uses assumptions a person can change, and ranking by it would let a fuel price flip a safety verdict. The cards show the cost and the difference to the cheapest route; the order does not move.
- **Cost defaults are planning figures, not market data:** diesel 3.75 USD/gal, 6.5 mpg, driver 32 USD/h, 65 USD/h for each hour slower than the fastest route. I chose round numbers in the usual range and did not cite a price source, because the panel says "estimates, not quotes" and all four are editable (they travel in the URL as `fuel`, `mpg`, `pay`, `delay`).
- **Export:** CSV cells that start with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe (CSV injection); numbers are written as numbers. The print sheet exists only in the print stylesheet and fits two Letter pages.

## Suggested truck stops

- **On request, never automatic.** The plan does not depend on stops: "Find truck stops nearby" on a rest or break row calls `GET /api/stops` for that stop's coordinates (radius 10 mi, nearest first). Results are remembered for the session per point (about 100 m), not stored. A failure says so and offers Retry; no places is a sentence, not an error.
- **Overpass is queried by the server**, with a named User-Agent, one fixed query shape, a throttle shared by three mirrors, 3 s connect and 8 s read timeouts, the request deadline and a 6 h cache that also remembers "no places". The browser never talks to Overpass, so the CSP stays as it was.
- **OSM names are volunteer data.** They are rendered as React text children and, on the map, as DOM elements, never as an HTML string (Leaflet writes a string tooltip as markup). Only `https://www.openstreetmap.org/` links are followed.
- **Map:** square pins (a place; a circle is an event) for the selected route only, from zoom 9. In demo mode the places come from four recorded searches and the row says "(recorded)".

## Quality budgets

- (CSS limit later raised to 27 KB, see "The page for the road and weather detail".) The original budget for the built bundle was JS 160 KB and CSS 20 KB gzipped. The later features (explanations, cost, export and print, watching, history and compare, fleet and driver views, stops) were measured at JS 170.5 KB and CSS 23.5 KB. I raised the limits to **JS 180 KB and CSS 25 KB** instead of cutting features: the app is still a single static page that loads in well under a second on a normal connection. `npm run check:bundle` enforces them in CI, with the font limit of 150 KB (woff2).
- CI also runs `npm audit` (high and critical) and `pip-audit` on the exported Python requirements. `pip-audit` runs through `uvx`: a CI tool, not a project dependency.

## Languages: English, Spanish, French, Portuguese

- **Own i18n, no library.** `frontend/src/i18n/`: `en.ts` is the source of truth; `es.ts`, `fr.ts` and `pt.ts` (Brazil) must have every key, and the type checker plus a Vitest suite say so (same keys, same `{placeholders}`, plurals where English has plurals, no voseo in Spanish, no loose `? ! : ;` in French). Plurals use `Intl.PluralRules` of the active language. English is bundled; the other three are separate chunks (about 9.5 KB gzipped each) loaded when the language is first used, so the entry bundle stays inside its budget. `npm run check:bundle` now measures the entry chunk (180 KB) and each language chunk (15 KB) separately.
- **Choosing the language:** `?lang=` in the address, then the saved choice (`wtr.lang`), then `navigator.languages`, then English. Choosing in the header (ES | EN | FR | PT; a menu button under 600 px) switches without a reload, saves the choice, writes `?lang=` and `<html lang>` (`pt-BR` for Portuguese), and says "Language: ..." in the new language.
- **The API's sentences are written in the browser, from data.** The recommendation reason, the checkpoint reasons, the warnings, the errors and every field error arrive as codes and parameters (`reason_data`, `reasons_data`, `warnings[].code`, `error.code`, `fields_data`); the interface builds the sentence in the active language. In English it reads like the server's text (a test compares every sample plan sentence by sentence). A code the interface does not know shows the API's English message as plain text, so a newer API never breaks an older page.
- **Units stay US:** mi, mph, in/hr, lb, USD. The text is translated, the unit is not (the trade, and the brief, use them). Numbers, dates and money follow the language through `Intl` (decimal comma in es/fr/pt, `US$ 1.681` in pt-BR). Times keep the US zone abbreviation (MST, CDT) in every language and use a 24-hour clock outside English.
- **Level name:** "No Travel" is "No viajar", "Trajet déconseillé", "Não viajar" (the same word on the badge, the legend, the print sheet and the sentences).
- **The load weight field** reads and writes the language's grouping (35,000 / 35.000 / 35 000) and still accepts commas; a dot or a space is a separator only outside English.
- **CSV:** the header row is translated (the file is for the person who opens it); the values stay data (codes such as `severe`, ISO times, plain numbers). The JSON export keeps its English keys and translates only its note.
- **Guard in CI:** a Vitest test (`i18n/hardcoded.test.ts`) reads the components and fails on JSX text, text attributes (`aria-label`, `title`, `placeholder`, `alt`) or announcements written as literals. It found a real one in the map popup ("Close").
- **Not translated on purpose:** place names (they come from the geocoder and OpenStreetMap), the sources line of the print sheet (names of services), recorded example labels.

## Usage metrics (privacy-friendly, first party)

- **What for:** to see whether the demo is opened and which features people try (plan, "why this route", cost, exports, fleet, languages), and whether the free instance is awake. Not for profiling anyone.
- **How:** a small Cloudflare Worker with a D1 database on `metricas.matiasormeno.com.ar` (`infra/metrics/`) and a 100-line client (`frontend/src/lib/track.ts`). No third-party analytics script, no cookies, no `localStorage`. The page makes one cross-origin `POST` per event (`sendBeacon`, `text/plain`, so no preflight); the CSP allows exactly that host in `connect-src`.
- **Collected:** the event name from a fixed list; a random per-tab session id (`sessionStorage`, gone when the tab closes); view (`home`, `fleet`, `driver`); language; desktop or mobile by window width; the referrer host (only the host); the country the request came from (two letters, from Cloudflare); an optional `?ref=` label I put in links I share; and a few closed values such as `format=csv`, `ms`, `routes` and an error code.
- **Not collected:** origins, destinations, coordinates, addresses, truck weight, anything typed, the user agent, or the IP. The client never sends free text, and the server drops any property outside its allowlist or whose value does not match its pattern.
- **Opt-out:** Do Not Track and Global Privacy Control are respected twice: the client sends nothing, and the Worker also discards any request that carries those headers. Known bots are discarded too.
- **Rate limit:** 60 events per minute per client, through Cloudflare's rate-limit binding. The IP is used for that check only; it is never written to the database or to any log. Body size is capped as well.
- **Off by default:** without `VITE_METRICS_URL` at build time (dev, tests, fixture mode, e2e) nothing is sent and the footer line does not appear. The Docker build sets it for production; the footer says "Anonymous usage metrics, no cookies." in the four languages.
- **Events wired:** the 20 events of the allowlist, including `leave_now` (the Leave now button) and `metric_toggle` (`metric` = the unit system chosen with `view=units`, or the heatmap layer with `view=heatmap`). The NWS chips are plain links and are not tracked.
- **Bundle:** the cost panel is now a lazy chunk (it only opens on a click) to pay for the `track` client; the entry stays under the 185 KB gzip budget.
- **Uptime check:** the same Worker pings `/api/health` every 10 minutes (keeps the free instance warm) and keeps 30 days of results.

## Review round (10 Dec night)

Two reviews of the finished build (a rubric review and a QA/security/accessibility review) produced these decisions.

- **One clock for everything that is saved or scheduled.** Saved times (plans, checks, changes), the 15-minute watch schedule and the driver view's position now come from the server's time in `/api/config`, running on from there as an offset from the browser's clock (`makeOffsetClock`, so it follows the system clock through sleep), not from `Date.now()` directly. In the demo that is the recorded day at 8:00 MST, so a trip that leaves at 10:00 says "Departs in 2 h", not "mile 466 of 526". The form validation still uses the frozen demo clock.
- **The sample fleet shows alerts without waiting for a forecast to change.** The recorded forecast never changes, so one sample trip is watched and starts with a pending change made up by `worsenSnapshot` (one checkpoint of the recommended route goes to Severe by snow). It is labelled "Sample change" on the board and in the alerts panel, a refresh does not undo it, and accepting it makes it the plan. A second sample trip is watched with nothing new. Loading the sample twice replaces the first sample, and truck numbers are always the next free ones.
- **Honesty about the demo storm.** A sample trip that runs on the made-up storm says "Demo storm" on its row; a "Sample fleet loaded" pill says once that the board holds sample data (it replaces a "Sample" pill on every row).
- **The cost model charges the late-delivery penalty on top of driver pay, and says so.** Driver cost is trip hours x pay; the second term is hours over the fastest route x the penalty rate. It is a different thing (a missed delivery window), so it is named "Late-delivery penalty" with a one-line note, instead of "Delay cost". Compare shows an "Est. cost" row with the difference between the two columns.
- **Suggested stops say where they are.** The server finds places around a point and does not know the route, so the browser places each one against the route line (`lib/placeOnRoute.ts`): "Ahead on route", "Behind on route", or "9 mi off route, 18 mi round trip". Places on the road ahead come first, then off-road ahead, then behind; inside a group the nearest stays first.
- **The Driver view link opens a trip.** The last trip opened there, else the board trip that is the plan on screen; with none, it lists the board's trips to pick from (and offers to add the plan on screen).
- **Bundle budget: entry JS 185 KB (was 180).** The review fixes added the placement geometry, the board insight and the trip picker (about 2 KB gzipped, plus strings). CSS (25 KB) and language chunks (15 KB) are unchanged.
- **CSV defence also covers leading line breaks and invisible spaces** (`\n=1+1`, a no-break or zero-width space before `=`). A stored value of more than 600,000 characters is now removed, not only ignored.
- **`historyId` is a 32-bit hash (djb2) of the query.** Two different trips colliding is about 1 in 4 billion for a list of 10; the worst case is that one replaces the other in History. Accepted and documented; the full query would also work as the id if it ever matters.
- **Cost fields take at most 6 characters** (the largest valid value, 1000, has 4), so a pasted 99999999 cannot run under the unit.

## Making the routes feel real (11 Dec)

A live check of the hosted app (Seattle to Spokane, Denver to Salt Lake City, Dallas to Atlanta, Toronto to Chicago) found things a dispatcher would notice in the first minute. These are the decisions for the route side of the fix.

- **Routes are named by the roads they use.** "Route A / B / C" told nothing, because the first OSRM calls asked for no steps. Now the steps are read, each road reference is weighted by the miles driven on it, and the route is called `I-25 · I-80`. A second route that starts like the first one says where it splits ("follows A for the first 138 mi"), because Seattle to Spokane showed three routes that are the same road for 125 miles. The step geometry is thrown away before anything is cached or recorded: it is about a megabyte per route and nothing reads it.
- **The routing is still a car profile.** The public OSRM server cannot be told "this is a truck". I do not hide that: the 65 mph cap and the Hours-of-Service breaks are the truck part, the new "half of the miles on numbered highways" filter drops alternatives that only escape through county roads, and the sources line says "car profile". Keeping a lookalike route when it crosses a different mountain pass is not done: it needs the pass detection of the elevation work. A self-hosted router with a truck profile is the real fix and is out of scope for a take-home.
- **The time zone is found, not asked.** With `tz` missing, the departure is read on the clock of the origin. The zone comes from the forecast provider (`timezone=auto` returns the IANA zone of each location), so it is the right one at DST changes and in Arizona. Every checkpoint carries the zone of its own place and the route carries the zone of the destination: Dallas to Atlanta now arrives in Eastern time. `tz` is still accepted and still places the departure. When the provider names no zone (recorded trips, demo storm) a longitude and latitude rule stands in and the response says `estimated`; I accepted that approximation only where the weather is made up anyway.
- **Places read like a dispatcher writes them.** "Denver, CO", not "Denver, Colorado, United States". "Springfield" still picks the most important result (Illinois), but the answer lists the other four states and the page can offer them; "Toronto" lists none, because the Ontario city is far more important than the others. A place outside the US adds a warning: border waits, the time change at the border and Canadian alerts are not included.
- **NWS alerts are advice, not scoring.** The scoring rules of the brief are untouched; an alert adds a chip and never moves a level, a score or the recommendation (a test compares both runs). The server fetches them (the browser's security policy only allows its own origin), for the states the route crosses, and keeps only the kinds that matter on a road: wind, winter, cold, visibility, flood, storms. An alert reaches a stretch of road only if the road is inside its area *and* the truck gets there while it is in force. If the NWS is slow or down the plan is complete without alerts and says "NWS alerts unavailable": the alerts step has its own 8 second budget and a one-minute memory of a failure, so a bad day at the NWS costs one slow plan, not all of them.
- **The NWS data is not always what its text says.** On the day I recorded it, a High Wind Warning listed one zone (`WYZ106`, near Wheatland) while its text says "including the Interstate 80 Summit", which is in another zone (`WYZ116`); the API's own point query agrees with the zones. The app follows the zones, because they are the machine-readable part, and the text is shown as the headline.
- **Fixture mode replays alerts as if recorded "now".** The recorded alerts are real but belong to the day of the recording; on a clock frozen at another moment they would be over or not started. Their times are shifted by the gap, so what was in force is in force. None of the recorded alerts touches the two example routes that day, so fixture mode and the Demo storm also carry two made-up alerts (sender "Demo") that match the made-up storms. They are labelled as such and have no link.
- **No partial plan.** Showing routes first and weather later would show a verdict that the next answer changes. The only stage that can be late without harm is the alerts, and it already is: it fails soft inside the same response. The loading stages shown on screen are timed from the typical cold times (`meta.timings_ms` reports each stage of every plan).

## Making the weather feel real (11 Dec)

The same live check showed that the forecast was read at the wrong place: Snoqualmie Pass said "light rain, Low" because the 5 km cell around the checkpoint sits in the valley, while the road at the crest is 2,500 ft higher and the forecast there is heavy snow at 31 °F. These are the decisions for the weather side of the fix.

- **The forecast is read where the road is.** A plan asks Open-Meteo for each checkpoint's own spot (0.01 degree, about 1 km) and sends the road's elevation (`elevation`, to 10 m), which changes the temperature and the grid point. The heatmap keeps its 0.05 degree cells and five variables: it is a picture of the whole map and costs one call per cell.
- **The elevation profile is every 5 miles, then refined.** Every coordinate counts against Open-Meteo's 600 calls a minute, so a plan spends about 150 to 400 coordinates and the free tier is the limit, not the code. Candidates for a high point need 1,000 ft of relief on one side; the crest is then looked at again every mile and kept with 1,500 ft on one side and 300 ft on the other, at most 4 per route. On trips so long that the step would pass 8 miles, only the profile is made (no passes). A failed or late elevation lookup (12 s budget) gives a plan exactly like the old one, without the profile.
- **A high point has its own checkpoint.** It replaces a regular checkpoint within a third of the interval, so the miles still add up, and it is scored like any other. The name comes from OpenStreetMap through Overpass and may be missing: the page writes "High point 3,022 ft".
- **Names are not worth keeping the driver waiting.** The pass search and the model run time get a 2 second grace after the weather; the search goes on in the background and fills a 24 hour cache, so the second plan through the same pass has the name. The mirrors of Overpass are tried in order, but one that just failed waits behind the others for 5 minutes, and the first one never spends the time the next one needs: on the day of the check, the first mirror hung for 8 seconds and the pass names never arrived.
- **`temp_f` is shown to the nearest degree** (first it was rounded up, so that "32 °F or less" agreed with the ice limit; a check against real stations found every reading about half a degree warm, which a dispatcher notices). The ice advisory still uses the exact value, 32.0 °F included, so a 32.3 °F reading shows 32 and is not flagged: the page does not say "ice" above freezing.
- **Gusts and ice are advisories, not scoring.** `ice_possible` and `high_gusts` never move a level, a score or the recommendation (a test compares both runs). A checkpoint can therefore say "heavy snow, 0.4 mi visibility" and still be Low, because the scoring rules of the brief only know wind, rain and snowfall; a visibility advisory would close that gap and is the first thing to add if the rules may grow.
- **Tunnels.** The elevation model reads the mountain above a tunnel (the Eisenhower Tunnel on I-70 came out as "Loveland Pass, 12,205 ft"; the road is at 11,158 ft). A table of well-known crossings now gives the name and height on the road (see the next section); a tunnel that is not in the table still reads the mountain.
- **Not checked, and the page says so:** road closures and chain laws. The footer links to the traveler site of each state the route crosses (`routes[].states[].road_info_url`); several of those addresses could not be opened from the build machine and need a look before the launch.

## The page for the road and weather detail (11 Dec)

- **Advisories live where the driver already looks, not in the verdict.** The chips (NWS alert, ice, gusts) sit on each route card, in the checkpoint rows, the popup, the driver view, the fleet board, the print sheet and the CSV. On a wide screen the chips of the route on the map are also in a glass strip at the top of the map, next to the weather now at both ends and the age of the forecast; on a phone that strip is the block between the verdict and the map. The verdict itself stays as short as before: the first card's title still ends above 768 px at 1366 x 768 (an e2e test says so).
- **One zone for "the trip", one per place.** The page rewrites `request.tz` (and `departure_local`) to the origin's zone as soon as a plan arrives (`withOriginZone`, in `getPlan`), without moving the instant. Every checkpoint is written in its own `tz`, the arrival in `arrival_tz`, and the zone abbreviation shows only where it changes. The time zone field is now "Automatic" by default and leaves `tz` out of the link.
- **Leave now before the origin's zone is known.** The browser cannot know the clock of a city it has not geocoded yet, so "Leave now" sends the instant (rounded up to 5 minutes) written in UTC, and the form and the link are rewritten on the origin's clock when the answer arrives. An untouched default departure with the automatic zone is read on the browser's clock for the same reason.
- **Units: the readings switch, the rules do not.** Metric changes distances, speeds, temperatures, heights, visibility and rain or snow rates, everywhere a number is a reading. It does not change the mile markers (an address on a US road), the risk thresholds and their explanations (written in mph and in/hr), the load (pounds, as the form and the API) or the CSV (raw API units). The choice is saved and travels in the link (`?units=metric`).
- **"Freezing level", not "snow level".** The forecast gives the height of the 0 degree isotherm; the snow level is usually a few hundred feet lower. The pass row says what the number is.
- **Loading stages are timed on the page.** The server answers once, so the four steps (places, routing, weather, alerts) follow the typical cold times; they never show a percentage and stop on the last step. After 20 seconds the card says it is slow and offers to try again.
- **Budgets.** The secondary views and drawers (fleet board, driver view, compare, history, alerts) are now separate chunks, which keeps the entry at 183 KB gzipped (limit 185 KB). CSS is 25.4 KB, so its limit goes from 25 to 27 KB; the language chunks are 12 KB each (limit 15 KB).

## What the live check found, and what was done (11 Dec, second round)

Three independent checks of the live build (a numbers check against Open-Meteo, the NWS and OSRM; a security and
accessibility review; a dispatcher's read) agreed on a short list. Decisions, in the order of how much a dispatcher
would notice.

- **The page says what it could not look at.** When the elevation lookup fails (the relay of the day did not know
  `/v1/elevation` yet) the plan used to be silently a plan without passes: Snoqualmie came back "Low" with no hint. Now
  `meta.elevation` and the warning `elevation_unavailable` say it, in the strip next to the weather, not in the footer.
  The relay has to be deployed **before** the backend that asks it for elevation; its README has the three URLs to check.
- **A table of signed crossings beats the ground model and OpenStreetMap.** About 45 passes and the Eisenhower Tunnel,
  each with the name and height on the road (`domain/crossings.py`). The model is 150 ft off at some passes and 1,000 ft
  off over a tunnel; OpenStreetMap named the next road over (Loveland Pass for the tunnel) or arrived too late (the first
  plan of a pass-day got "High point" because the search is cached, not awaited). The table is used only when the
  model's own height agrees within 700 ft (1,500 ft for a tunnel), so a wrong coordinate cannot move a forecast far. A
  pass outside the table still gets its OpenStreetMap name when the search is in time. A tunnel caps the profile.
- **"Now" is a thermometer where there is one.** At the origin and the destination the page shows the nearest NWS
  station's latest report (at most 2 hours old) and says who and when: "Flagstaff now 25°F clear (KFLG 4:55 AM MST)".
  The model grid was 11 °F warm at Flagstaff and 8 °F cold at Reno. With no fresh report the strip falls back to the
  forecast, unlabelled. Fixture mode and the Demo storm never use stations (a real clear night would contradict the
  made-up storm). It costs three calls per end, cached 24 h and 10 min, made while the forecast is fetched.
- **A label never contradicts its numbers.** The slot's sky code is the code of the hour its rain and snow come from
  (the T + 1 record), not the worse of two hours: "Heavy snow" next to 0.00 in/hr happened in 6 of 612 slots. Because
  the scoring rules only know wind, rain and snowfall, visibility under a mile and snow at a pass are now advisories
  (`low_visibility`, `snow_on_pass`); the level is unchanged, a test compares both runs.
- **A road that leaves the Interstate says so.** The router is a car profile, and the answer to "I-25 · I-80" was that
  46 of its miles were US-287, often two lanes. A US or state highway with 20 miles or more is part of the route name and a
  chip ("US 287 · mile 83–129 · not an Interstate"); the page does not claim to know the lanes, it says to check. A
  route that goes over the same named pass as all the others says "every route crosses Snoqualmie Pass".
- **The demo says it is a demo.** Fixture mode and the Demo storm have no forecast model: the strip says "Demo weather ·
  not a real forecast", the alert chips say "Demo", the sources say "Demo alerts (made up)". The made-up storm was also made
  to agree with itself (no heavy rain at 20 °F, visibility falls with heavy snow, the freezing level follows the
  temperature); the amounts the scoring scenario depends on did not change.
- **"HRRR" is true only for about two days.** After the end of the run (`hrrr_until_utc`, from the run's own file) Open-Meteo
  answers from a global model; a route that arrives later says "then a global model after …".
- **NWS work is off the critical path and bounded.** Alerts and observations run while the forecast is fetched (a slow NWS
  used to add 7 s of dead time); a polygon is tested only against the road samples near it; the text is cleaned of control
  and invisible characters and an event must be plain words. Alaska and Hawaii are asked for.
- **A busy upstream is called busy.** Open-Meteo's per-minute limit used to read "not available right now"; it now says
  "busy, try again in about a minute" (`upstream_limited`) and offers Retry. There is no automatic 60 s wait: a request
  has about 50 s.
- **The relay can no longer be used to spend the shared quota**: each parameter once, values of the kind the app sends,
  equal-length lists of at most 100 points, a fixed list of variables, and a limit for all clients together that only
  answers going to Open-Meteo spend.
- **Small ones.** NaN or an impossible elevation from the provider is a missing value, not a 500 or an elevation of
  328,000 ft; an upstream answer over 8 MB is refused; "Spokane County" is not an alternative to Spokane; the router's
  "no road near" no longer blames Denver for an origin of 0,0; the Idaho panhandle is on Pacific time in the fallback; the
  outside-the-US warning no longer says the time zone change is left out (it is not); ranges are whole miles; a freezing
  level above the road is not printed next to a temperature at or under 32 °F; the checkpoint table folds Wind, Rain and
  Snow into a line under each row when it is narrow (they were behind a sideways scroll, and they decide the level); the
  Driver view opens the plan on screen without a second click.

## Waiting less (11 Dec, third round)

- **The page can show progress, so there is a second endpoint, not a changed one.** `/api/plan/stream` sends events as the
  plan is built and ends with the object `/api/plan` returns; the plain endpoint stays for tests, for scripts and as the page's
  fallback. Both run the same function, so they cannot drift.
- **One worker, eight threads, kept.** The cache is per process; more workers would split it and make the keep-warm useless.
  A stream occupies a thread for the time of a plan, as a plan always did.
- **Gzip is done by the stream itself.** Django's gzip middleware keeps its output until a buffer fills, which would have
  held the first events back until the end; the stream compresses one flushed block per event.
- **The routes are not shown before the detour search ends, only a preview.** Ids and order depend on every route, and
  the search for the other two is where most of the time goes (one request a second to the public OSRM server, three to
  six detours): the page gets the first route at about 2 s and the set at 3 to 8 s.
- **Detours are not sent in parallel to the public OSRM server.** Its limit is one request a second and the spacing, not
  the answer time, is what the detours wait for. A router without that limit (an OSRM of your own with
  `WTR_OSRM_MIN_INTERVAL_S=0`, or OpenRouteService) sends them together, in batches no larger than the routes still missing.
- **Keep-warm plans the examples for two hours.** The next full hour and the one after it, with the page's defaults, for 15
  minutes. A visitor who clicks just after the hour turns still finds a plan. It takes no input and honors one call every five minutes.
- **OpenRouteService is an upgrade with a net, and off by default.** It needs a free key; without one nothing changes. With
  it, trucks are routed on a heavy-goods profile; a failure falls back to OSRM in the same request and rests ORS for two
  minutes. It was written from the public API description and tested with answers written by hand (there was no key to call it).
  Its alternatives are limited to short trips by the service, so a long trip gets one best route and the detours.
- **The OSRM edge cache was not built.** The relay would reach the public OSRM server from shared Cloudflare addresses, against
  a server that asks for one request a second per client; a deployed relay cannot be tried from here; and the backend's own
  24-hour route cache plus the keep-warm already make a repeated trip, and a restart followed by the cron, cheap.
- **Examples go to the server by name; a picked city goes as coordinates.** The keep-warm plans the examples under their
  names, and the cache key of a place differs between a name and a pair of coordinates. A click on an example therefore sends
  the names even when the place index is already loaded (`byName` in `planRun.ts`); any other place typed as `City, ST` or picked
  from the list goes as coordinates, which saves the geocode. Measured after the keep-warm: example click 90 to 100 ms in the browser.
- **One build per trip, and a ceiling.** Before, every stream request started its own builder thread that ran to the end
  even if the visitor left, so N different cold trips meant N builds against OSRM, Open-Meteo and NWS with no limit, and two
  identical requests (including the page falling back to `/api/plan` after a cut stream) computed the plan twice. Now
  `services/flight.py` keeps one build per plan cache key (a later request joins it and hears its events) and counts the
  builds running: more than `WTR_MAX_PLAN_BUILDS` (4) different trips answers `busy` (503, `Retry-After: 5`). Four, not three,
  because a build is mostly waiting on the network and a few visitors at once are legitimate. Heatmap and stops are not covered:
  they are cheaper and the page asks for them after a plan.
- **An open-request cap besides the build ceiling, and cancel only when alone.** The build ceiling counts builds, but a
  request that joins a running build still holds one of gunicorn's 8 threads while it waits. `planner/capacity.py` caps the
  plan requests open at once (`/api/plan` and the stream, joined or not) at `WTR_STREAM_MAX_CONCURRENT` (6), so two threads stay
  free for config, suggestions and health; over the cap the answer is the same `busy`. When a stream's reader leaves, its
  build is cancelled between stages only if no other request joined it (`followers == 0`, checked under the flight lock);
  otherwise the leader just stops sending to that reader and the build finishes for the others and fills the cache. The
  simpler alternative, never cancelling, would keep paying for plans nobody reads. The page also aborts the stream on `pagehide`.
- **Scripts and the places list are gzipped at build time.** WhiteNoise answers before Django's gzip middleware, so the
  entry script went out at 599 KB and the places list at 353 KB as `application/octet-stream`. The Dockerfile now runs
  `python -m whitenoise.compress` on the build (gzip only: brotli would be a new dependency) and settings give `.tsv` its
  text type. Measured in the container: 599 KB to 184 KB and 353 KB to 152 KB on the wire.
- **`/api/prewarm` still answers 200 when it ignores a call.** The body says `recent`; a cron does not need more, and a
  token or a 429 would add a secret to configure for an endpoint that takes no input and is limited to one run in five minutes.
- **A stream `error` event keeps its own status; a plan must have routes.** The client reads `status` from the event
  (the response itself is 200) and refuses a `plan` with no routes or a route with no id, falling back to the plain endpoint.
- **Suggestion lists keep one label.** Naming each list after its field ("Suggested places: Origin") makes
  `getByLabel("Origin")` match both the input and its list, so any tool that finds a field by its label breaks; the
  nice-to-have was dropped. Option ids are now `origin-option-N` instead of the generated `_r_8_-1`.
- **What is still slow.** A trip nobody asked for in the last day costs a geocode (two Nominatim calls, a second apart), the
  OSRM call (1.5 to 2.5 s), the detours (about a second each; 0 to 6 of them), the elevation (0.4 to 0.8 s) and the forecast
  (0.5 to 2 s). Only a router of its own or a key removes the detour time.

### Not done, and why

- **Closures and chain laws** are still not checked; the page says so and links each state's 511 site.
- **A text fallback for NWS alerts** whose words name a road their zones do not cover (the Cheyenne High Wind Warning for
  "the I-80 Summit" lists one zone that is more than 20 miles from the road). The app follows the zones; matching words
  against road names would show alerts that are about another road more often than it would help.
- **Elevation at each checkpoint's own coordinates.** The elevation of an ordinary checkpoint is read from the 5-mile
  profile; 26 of 306 checkpoints differ by more than 50 ft from the value at their own point (163 ft at most, a few tenths
  of a degree). More lookups would spend the quota for no visible change. High points use the refined or signed value.
- **A router with a truck profile** is still the real fix for routing; a public OSRM server does not have one.
- **A second route for the same pass** (Stevens or White Pass instead of Snoqualmie) is not searched; the warning says there is none.
- **Characters that are not UTF-8** in a typed place ("Z\xfcrich") become a replacement character and geocode as nonsense; a new field error
  would need a message in four languages for an input a browser does not produce.
- **The daylight-saving gap** (02:30 on the night the clocks jump) is moved forward by the gap, silently.
- **A 60 s automatic retry** when the free quota is spent, and a `Retry-After` longer than 3 s.
- **Metrics**: merged. The page now makes one anonymous beacon per event to `metricas.matiasormeno.com.ar` (see "Usage metrics" above); the CSP says so in `connect-src`, and the footer line appears only in builds that set `VITE_METRICS_URL`.
