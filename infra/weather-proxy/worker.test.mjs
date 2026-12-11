// Run with: node --test infra/weather-proxy
// The relay's rules, with Cloudflare's cache, the rate limiter and the network replaced by doubles.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "./worker.js";

const calls = [];
let stored;
const env = { LIMITER: { limit: async () => ({ success: true }) } };
const ctx = { waitUntil: (promise) => promise };

beforeEach(() => {
  calls.length = 0;
  stored = new Map();
  globalThis.caches = {
    default: {
      match: async (request) => stored.get(request.url)?.clone(),
      put: async (request, response) => void stored.set(request.url, response),
    },
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response('{"ok":true}', { status: 200, headers: { "Set-Cookie": "a=b" } });
  };
});

const get = (path, init) => worker.fetch(new Request("https://relay.test" + path, init), env, ctx);

test("the forecast keeps working with the elevation parameter", async () => {
  const response = await get("/v1/forecast?latitude=47.4&longitude=-121.4&hourly=temperature_2m&elevation=921");
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
  assert.match(calls[0].url, /elevation=921/);
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=900");
  assert.equal(response.headers.get("Set-Cookie"), null);
});

test("elevation is relayed with latitude and longitude only, and cached for a week", async () => {
  const response = await get("/v1/elevation?longitude=-121.4311&latitude=47.4246");
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, "https://api.open-meteo.com/v1/elevation?latitude=47.4246&longitude=-121.4311");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=604800");
  assert.equal((await get("/v1/elevation?latitude=1&longitude=2&elevation=5")).status, 400);
  assert.equal((await get("/v1/elevation?latitude=1&longitude=2&hourly=x")).status, 400);
});

test("elevation refuses more than 100 points in one request", async () => {
  const many = Array.from({ length: 101 }, (_, i) => (40 + i / 1000).toFixed(3)).join(",");
  assert.equal((await get(`/v1/elevation?latitude=${many}&longitude=${many}`)).status, 400);
  const hundred = many.split(",").slice(0, 100).join(",");
  assert.equal((await get(`/v1/elevation?latitude=${hundred}&longitude=${hundred}`)).status, 200);
});

test("the model run file is relayed with no parameters at all, and cached for two minutes", async () => {
  const response = await get("/data/ncep_hrrr_conus/static/meta.json");
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, "https://api.open-meteo.com/data/ncep_hrrr_conus/static/meta.json");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=120");
  assert.equal((await get("/data/ncep_hrrr_conus/static/meta.json?x=1")).status, 400);
});

test("any other path is not found, and nothing but GET is accepted", async () => {
  for (const path of ["/", "/v1/archive?latitude=1", "/v1/geocoding", "/data/other/static/meta.json"]) {
    assert.equal((await get(path)).status, 404, path);
  }
  assert.equal((await get("/v1/forecast?latitude=1", { method: "POST" })).status, 405);
  assert.equal(calls.length, 0);
});

test("an unknown forecast parameter is refused before any request leaves", async () => {
  assert.equal((await get("/v1/forecast?latitude=1&api_key=x")).status, 400);
  assert.equal(calls.length, 0);
});

test("a repeated request is answered from the cache", async () => {
  await get("/v1/elevation?latitude=1&longitude=2");
  await get("/v1/elevation?longitude=2&latitude=1");
  assert.equal(calls.length, 1);
});

test("the relay's rate limit answers 429", async () => {
  const limited = { LIMITER: { limit: async () => ({ success: false }) } };
  const response = await worker.fetch(new Request("https://relay.test/v1/forecast?latitude=1"), limited, ctx);
  assert.equal(response.status, 429);
});

// --- hostile and odd requests ----------------------------------------------------------------------------

const points = (n, start = 40) => Array.from({ length: n }, (_, i) => (start + i / 100).toFixed(2)).join(",");

test("a repeated parameter cannot hide a long list behind a short first one", async () => {
  const response = await get(`/v1/elevation?latitude=1&latitude=${points(500)}&longitude=${points(500)}`);
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
});

test("the coordinate lists must exist, be numbers, and be as long as each other", async () => {
  assert.equal((await get("/v1/elevation?longitude=" + points(500))).status, 400); // no latitude at all
  assert.equal((await get(`/v1/elevation?latitude=${points(3)}&longitude=${points(2)}`)).status, 400);
  assert.equal((await get("/v1/elevation?latitude=40,x&longitude=1,2")).status, 400);
  assert.equal((await get("/v1/elevation?latitude=40&longitude=1e99")).status, 400);
  assert.equal((await get("/v1/forecast?hourly=rain")).status, 400);
  assert.equal(calls.length, 0);
});

test("the forecast takes only the variables, ranges and models of the app", async () => {
  const base = "latitude=40&longitude=-105&hourly=rain,showers";
  assert.equal((await get(`/v1/forecast?${base}&timezone=auto&timeformat=unixtime&past_days=1&forecast_days=12`)).status, 200);
  for (const bad of [
    "hourly=rain,uv_index",
    "hourly=" + Array(40).fill("rain").join(","),
    "past_days=92",
    "past_days=2",
    "forecast_days=16",
    "forecast_days=0",
    "models=ecmwf_ifs",
    "timezone=Asia/Tokyo",
    "forecast_hours=500",
  ]) {
    const query = bad.startsWith("hourly=") ? `latitude=40&longitude=-105&${bad}` : `${base}&${bad}`;
    assert.equal((await get(`/v1/forecast?${query}`)).status, 400, bad);
  }
  assert.equal((await get(`/v1/forecast?latitude=${points(101)}&longitude=${points(101)}&hourly=rain`)).status, 400);
  assert.equal((await get(`/v1/forecast?latitude=${points(100)}&longitude=${points(100)}&hourly=rain`)).status, 200);
});

test("the elevation list of the forecast follows the places, and nan is allowed", async () => {
  const ok = "latitude=40,41&longitude=-105,-106&hourly=rain";
  assert.equal((await get(`/v1/forecast?${ok}&elevation=1610,nan`)).status, 200);
  assert.equal((await get(`/v1/forecast?${ok}&elevation=1610`)).status, 400);
  assert.equal((await get(`/v1/forecast?${ok}&elevation=1610,abc`)).status, 400);
});

test("a second limit for everybody together guards the upstream, and a cached answer does not spend it", async () => {
  let spent = 0;
  const tight = { ...env, UPSTREAM_LIMITER: { limit: async () => ({ success: ++spent <= 1 }) } };
  const ask = (query) =>
    worker.fetch(new Request(`https://relay.test/v1/forecast?latitude=${query}&longitude=1&hourly=rain`), tight, ctx);
  assert.equal((await ask(10)).status, 200);
  assert.equal((await ask(10)).status, 200); // from the cache: not counted
  assert.equal((await ask(11)).status, 429);
  assert.equal(spent, 2);
  // Elevation and the run file never count against the forecast allowance.
  const other = await worker.fetch(new Request("https://relay.test/v1/elevation?latitude=1&longitude=2"), tight, ctx);
  assert.equal(other.status, 200);
});

test("the exact requests the app makes (the plan with eleven variables, the heatmap with five) get through", async () => {
  const plan =
    "latitude=47.42,39.74&longitude=-121.43,-104.98&hourly=wind_speed_10m,wind_gusts_10m,rain,showers,snowfall," +
    "temperature_2m,apparent_temperature,weather_code,visibility,precipitation_probability,freezing_level_height" +
    "&timezone=auto&timeformat=unixtime&past_days=1&forecast_days=12&elevation=920,1610";
  assert.equal((await get("/v1/forecast?" + plan)).status, 200);
  const heatmap =
    "latitude=47.45,39.75&longitude=-121.45,-105.0&hourly=wind_speed_10m,wind_gusts_10m,rain,showers,snowfall" +
    "&timezone=GMT&timeformat=unixtime&past_days=1&forecast_days=12";
  assert.equal((await get("/v1/forecast?" + heatmap)).status, 200);
});
