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
| Route filters | An option must not take more than 1.5 times the fastest trip time (breaks included), share 80% or more with another option, or contain an out-and-back spur. | Avoids near-copies and silly detours. |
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

- The original budget for the built bundle was JS 160 KB and CSS 20 KB gzipped. The later features (explanations, cost, export and print, watching, history and compare, fleet and driver views, stops) were measured at JS 170.5 KB and CSS 23.5 KB. I raised the limits to **JS 180 KB and CSS 25 KB** instead of cutting features: the app is still a single static page that loads in well under a second on a normal connection. `npm run check:bundle` enforces them in CI, with the font limit of 150 KB (woff2).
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
