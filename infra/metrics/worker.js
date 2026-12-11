// First-party, privacy-friendly usage metrics for the Weather-Aware Truck Routing demo.
// POST /e receives a small allowlisted event (see validate.js) and stores it in D1. It never
// stores free text, places, coordinates, IP addresses or full user agents. The client IP is used
// only for the rate limit. A Cron Trigger also pings the app's health endpoint every 10 minutes
// to keep the free instance warm and records uptime, then calls /api/prewarm.

import { allowedOrigin, cleanCountry, isBot, isOptOut, parseBody, MAX_BODY_BYTES } from "./validate.js";
import { HEALTH_URL, TIMEOUT_MS, callPrewarm, retentionCutoff, toUptimeRow } from "./uptime.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== "/e") return reply(404);
    const origin = allowedOrigin(request.headers.get("Origin"));
    if (!origin) return reply(403);
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    if (request.method === "OPTIONS") return reply(204, cors);
    if (request.method !== "POST") return reply(405, cors);

    // Per-client limit; the IP is not stored anywhere.
    const client = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.LIMITER.limit({ key: client });
    if (!success) return reply(429, cors);

    // Declared length first, then the real text (sendBeacon sends text/plain bodies).
    if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) return reply(413, cors);
    const text = await readCapped(request, MAX_BODY_BYTES);
    if (text === null) return reply(413, cors);
    const parsed = parseBody(text);
    if (!parsed.ok) return reply(400, cors);

    // Opted-out and automated visits are accepted but not recorded.
    if (isOptOut((name) => request.headers.get(name)) || isBot(request.headers.get("User-Agent"))) {
      return reply(204, cors);
    }

    const row = parsed.row;
    const country = cleanCountry(request.cf && request.cf.country);
    ctx.waitUntil(
      env.DB.prepare(
        "INSERT INTO events (ts, event, session, props, ref, referrer, country, device, lang, view) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(Math.floor(Date.now() / 1000), row.event, row.session, row.props, row.ref, row.referrer, country, row.device, row.lang, row.view)
        .run()
        .catch((error) => console.error("insert failed", String(error))),
    );
    return reply(204, cors);
  },

  // Every 10 minutes: keep the Render free instance warm and record whether it answered, then ask it
  // to plan its example trips ahead (/api/prewarm). The second call runs after the first so it hits an
  // awake instance; its failures are logged and never thrown.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      checkHealth(env).then(() => callPrewarm(fetch, (...args) => console.error(...args))),
    );
  },
};

async function checkHealth(env) {
  const started = Date.now();
  let status = 0;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const answer = await fetch(HEALTH_URL, { signal: controller.signal, redirect: "manual" });
    status = answer.status;
    await answer.body?.cancel();
  } catch {
    status = 0; // timeout or network error
  } finally {
    clearTimeout(timer);
  }
  const now = Math.floor(Date.now() / 1000);
  const row = toUptimeRow(now, status, Date.now() - started);
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO uptime (ts, ok, status, ms) VALUES (?, ?, ?, ?)").bind(row.ts, row.ok, row.status, row.ms),
      env.DB.prepare("DELETE FROM uptime WHERE ts < ?").bind(retentionCutoff(now)),
    ]);
  } catch (error) {
    console.error("uptime write failed", String(error));
  }
}

function reply(status, headers = {}) {
  return new Response(null, { status, headers });
}

// Reads the body as a stream and gives up once it passes `max` bytes, so a chunked
// upload without Content-Length cannot make the Worker buffer more than that.
async function readCapped(request, max) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}
