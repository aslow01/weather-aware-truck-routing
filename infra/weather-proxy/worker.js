// Forecast relay for the hosted demo. Open-Meteo's free tier limits requests per IP address,
// and a shared cloud host can exhaust that daily limit without any traffic of ours. This
// Worker relays only the forecast endpoint, only with the parameters the app sends, and keeps
// each answer in Cloudflare's cache for 15 minutes so repeated plans do not reach Open-Meteo.

const UPSTREAM = "https://api.open-meteo.com/v1/forecast";
const ALLOWED = new Set([
  "latitude", "longitude", "hourly", "timezone", "timeformat", "forecast_days", "past_days",
  "forecast_hours", "past_hours", "start_hour", "end_hour", "wind_speed_unit",
  "precipitation_unit", "temperature_unit", "models", "cell_selection",
]);
const MAX_QUERY = 16000;
const TTL_S = 900;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET") return json(405, "Only GET.");
    // Per-client limit, so nobody can spend the relay's upstream quota.
    const client = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.LIMITER.limit({ key: client });
    if (!success) return json(429, "Too many requests.");
    if (url.pathname !== "/v1/forecast") return json(404, "Not found.");
    if (url.search.length > MAX_QUERY) return json(414, "Query too long.");
    for (const key of url.searchParams.keys()) {
      if (!ALLOWED.has(key)) return json(400, "Parameter not allowed.");
    }
    url.searchParams.sort();
    const upstream = UPSTREAM + "?" + url.searchParams.toString();
    const cacheKey = new Request(upstream, { method: "GET" });
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
    const answer = await fetch(upstream, {
      headers: {
        "User-Agent":
          "weather-aware-truck-routing-relay/1.0 (+https://github.com/aslow01/weather-aware-truck-routing)",
      },
    });
    const response = new Response(answer.body, answer);
    response.headers.delete("Set-Cookie");
    if (answer.status === 200) {
      response.headers.set("Cache-Control", `public, max-age=${TTL_S}`);
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },
};

function json(status, reason) {
  return new Response(JSON.stringify({ error: true, reason }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
