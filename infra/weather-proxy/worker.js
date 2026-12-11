// Forecast relay for the hosted demo. Open-Meteo's free tier limits requests per IP address,
// and a shared cloud host can exhaust that daily limit without any traffic of ours. This
// Worker relays only three read-only endpoints, only with the parameters (and the kinds of value) the app
// sends, and keeps each answer in Cloudflare's cache so repeated plans do not reach Open-Meteo:
//
//   /v1/forecast                                  hourly forecast (cached 15 minutes)
//   /v1/elevation                                 ground elevation of up to 100 points (cached 7 days)
//   /data/ncep_hrrr_conus/static/meta.json        when the newest HRRR model run started (cached 2 minutes)

const ORIGIN = "https://api.open-meteo.com";

// The variables the app asks for, and nothing else: a free-form `hourly` list would let one client spend the
// shared quota on dozens of variables a call.
const HOURLY = new Set([
  "wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall", "temperature_2m",
  "apparent_temperature", "weather_code", "visibility", "precipitation_probability", "freezing_level_height",
]);
const NUMBER = /^-?\d{1,3}(\.\d{1,6})?$/;
const ELEVATION = /^(-?\d{1,5}(\.\d{1,2})?|nan)$/;
const MAX_POINTS = 100;
const MAX_QUERY = 16000;

// Each route lists the parameters it accepts and a check for each one. Every parameter may appear once.
const FORECAST_CHECKS = {
  latitude: (v) => pointList(v, NUMBER),
  longitude: (v) => pointList(v, NUMBER),
  elevation: (v) => pointList(v, ELEVATION),
  hourly: (v) => v.split(",").every((name) => HOURLY.has(name)) && v.split(",").length <= HOURLY.size,
  timezone: (v) => v === "auto" || v === "GMT",
  timeformat: (v) => v === "unixtime",
  past_days: (v) => /^[01]$/.test(v),
  forecast_days: (v) => /^([1-9]|1[0-2])$/.test(v),
  models: (v) => v === "best_match",
  cell_selection: (v) => v === "land" || v === "nearest",
};
const ROUTES = {
  "/v1/forecast": {
    checks: FORECAST_CHECKS,
    required: ["latitude", "longitude", "hourly"],
    pointed: true,
    ttl: 900,
    upstream: true,
  },
  "/v1/elevation": {
    checks: { latitude: FORECAST_CHECKS.latitude, longitude: FORECAST_CHECKS.longitude },
    required: ["latitude", "longitude"],
    pointed: true,
    ttl: 7 * 86400,
  },
  "/data/ncep_hrrr_conus/static/meta.json": { checks: {}, required: [], ttl: 120 },
};

function pointList(value, pattern) {
  const items = value.split(",");
  return items.length >= 1 && items.length <= MAX_POINTS && items.every((item) => pattern.test(item));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET") return json(405, "Only GET.");
    // Per-client limit, so nobody can spend the relay's upstream quota.
    const client = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.LIMITER.limit({ key: client });
    if (!success) return json(429, "Too many requests.");
    const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
    if (!route) return json(404, "Not found.");
    if (url.search.length > MAX_QUERY) return json(414, "Query too long.");
    const refused = refuse(url, route);
    if (refused) return json(400, refused);
    url.searchParams.sort();
    const query = url.searchParams.toString();
    const upstream = ORIGIN + url.pathname + (query ? "?" + query : "");
    const cacheKey = new Request(upstream, { method: "GET" });
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
    // Only the forecast answers that really leave for Open-Meteo count against the shared allowance: a
    // second limit, for all clients together, so a crowd cannot add up to more than the free tier gives.
    if (route.upstream && env.UPSTREAM_LIMITER) {
      const { success: allowed } = await env.UPSTREAM_LIMITER.limit({ key: "open-meteo" });
      if (!allowed) return json(429, "The forecast service is busy. Try again in a minute.");
    }
    const answer = await fetch(upstream, {
      headers: {
        "User-Agent":
          "weather-aware-truck-routing-relay/1.2 (+https://github.com/aslow01/weather-aware-truck-routing)",
      },
    });
    const response = new Response(answer.body, answer);
    response.headers.delete("Set-Cookie");
    if (answer.status === 200) {
      response.headers.set("Cache-Control", `public, max-age=${route.ttl}`);
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },
};

// Why a request is refused, or null. A repeated parameter, an unknown one, a value that is not what the app
// sends, a missing coordinate list, or coordinate lists of different lengths are all refused.
function refuse(url, route) {
  const seen = new Set();
  for (const key of url.searchParams.keys()) {
    if (seen.has(key)) return "Repeated parameter.";
    seen.add(key);
    if (!Object.hasOwn(route.checks, key)) return "Parameter not allowed.";
  }
  for (const key of route.required) {
    if (!seen.has(key)) return "Missing parameter.";
  }
  for (const key of seen) {
    if (!route.checks[key](url.searchParams.get(key))) return "Bad value.";
  }
  if (route.pointed) {
    const count = url.searchParams.get("latitude").split(",").length;
    if (url.searchParams.get("longitude").split(",").length !== count) return "Coordinate lists differ.";
    if (seen.has("elevation") && url.searchParams.get("elevation").split(",").length !== count) {
      return "Elevation list differs.";
    }
  }
  return null;
}

function json(status, reason) {
  return new Response(JSON.stringify({ error: true, reason }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
