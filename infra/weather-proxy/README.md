# Weather relay (Cloudflare Worker)

`clima.matiasormeno.com.ar` relays three read-only Open-Meteo endpoints for the hosted demo, so that the free
tier's per-IP limit is not spent by a shared cloud host. Everything else is a 404; only `GET` is accepted.

| Path | Parameters allowed | Cached |
| --- | --- | --- |
| `/v1/forecast` | `latitude`, `longitude` (at most 100 places, same count), `hourly` (only the 11 variables of the app), `timezone` (`auto` or `GMT`), `timeformat=unixtime`, `past_days` (0 or 1), `forecast_days` (1 to 12), `models=best_match`, `cell_selection`, and `elevation` (one number or `nan` per place) | 15 min |
| `/v1/elevation` | `latitude`, `longitude` (at most 100 points: the free tier counts each point as a call) | 7 days |
| `/data/ncep_hrrr_conus/static/meta.json` | none | 2 min |

Every parameter may appear once, and each value must be of the kind the app sends (a repeated or unknown parameter, a free-form `hourly` list, a long `past_days` or a list of unequal length is a 400). Each client IP has a limit of 120 relayed calls a minute, and all clients together a second limit of 60 forecast answers a minute that really go to Open-Meteo (a cached answer does not count).

**Deploy this relay before the backend that uses it.** A relay from before the elevation work answers 404 to `/v1/elevation` and 400 to `elevation=`: the backend then plans without passes and says so in `warnings` (`elevation_unavailable`), but the Snoqualmie-type fix is lost until the relay is updated. After deploying, these must answer 200: `/v1/elevation?latitude=47.42&longitude=-121.43`, `/data/ncep_hrrr_conus/static/meta.json`, and a forecast with `&elevation=920`. Deploy with `npx wrangler@4 deploy` from this folder.
Test the rules with `node --test worker.test.mjs` (no dependencies).
