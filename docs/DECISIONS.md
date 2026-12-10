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
