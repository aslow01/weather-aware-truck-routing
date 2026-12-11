# Usage metrics Worker

First-party, privacy-friendly metrics for the demo: whether people open it and which features they use.
`POST https://metricas.matiasormeno.com.ar/e` stores one allowlisted event in Cloudflare D1.

What is stored: server time, event name, a random per-tab session id, a few allowlisted props (format, language,
screen, duration, error code), the `?ref=` label, the referrer host, the country (from Cloudflare) and a
mobile/desktop flag. What is never stored: IP address (used only by the rate limit), user agent, places,
coordinates, free text. Do Not Track and Global Privacy Control requests, bots and headless browsers are accepted
and dropped. Only the app's own origins may post (CORS and a 403 for any other `Origin`).

A Cron Trigger (every 10 minutes) also calls the app's `/api/health` to keep the free Render instance warm and
records uptime in the `uptime` table (30 days kept). After the health check it also calls `/api/prewarm`, so the
example trips are planned ahead; a failure there is logged and never stops the run.

## Files

| File | Purpose |
| --- | --- |
| `worker.js` | request handler (`fetch`) and cron handler (`scheduled`) |
| `validate.js` | pure validation: event and prop allowlists, origin, bot and opt-out checks |
| `uptime.js` | pure helpers: health row, retention, daily uptime and percentiles |
| `schema.sql` | `events` and `uptime` tables |
| `report.mjs` | owner report (needs `wrangler login`) |
| `validate.test.js` | `node --test` |

## Deploy (once)

    cd infra/metrics
    npx wrangler@4 d1 create spotter-metrics
    # copy the printed database_id into wrangler.toml (replace REPLACE_WITH_DATABASE_ID); do not commit account data
    npx wrangler@4 d1 execute spotter-metrics --remote --file schema.sql
    npx wrangler@4 deploy

The custom domain `metricas.matiasormeno.com.ar` is created by the deploy (the zone must be on the same account).
Then follow `docs/DECISIONS.md` (CSP, build variable, call sites).

## Check

    node --test
    curl -i -X POST https://metricas.matiasormeno.com.ar/e -H "Origin: https://rutas.matiasormeno.com.ar" \
      -H "User-Agent: Mozilla/5.0 Chrome/130" -d '{"e":"page_view","s":"abcdefghijklmnopqrstuv"}'   # 204

## Report

    node report.mjs                       # last 30 days, tables in the terminal
    node report.mjs --days 7 report.html  # also writes an HTML file
    node report.mjs --local               # against the local D1 of `wrangler dev`

Sections: sessions per day (14 days), per `ref` (first and last seen: a link that was never opened does not
appear), funnel page_view, plan_submitted, plan_ok, any feature (sessions that reached each step), feature usage,
country, device, language, and uptime per day with p50 and p95 latency.

## Retention

Events are kept until you delete them:

    npx wrangler@4 d1 execute spotter-metrics --remote --command "DELETE FROM events WHERE ts < strftime('%s','now','-180 days')"

(Run it from a POSIX shell or escape the percent sign as your shell requires.)
