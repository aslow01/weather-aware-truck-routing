import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedOrigin, cleanCountry, EVENTS, isBot, isOptOut, parseBody, sanitizeProps } from "./validate.js";
import { PREWARM_URL, callPrewarm, percentile, retentionCutoff, summarizeUptime, toUptimeRow } from "./uptime.js";

const SID = "abcdefghijklmnopqrstuv";
const body = (o) => JSON.stringify({ s: SID, ...o });

test("accepts a minimal valid event", () => {
  const r = parseBody(body({ e: "page_view" }));
  assert.equal(r.ok, true);
  assert.equal(r.row.event, "page_view");
  assert.equal(r.row.props, null);
  assert.equal(r.row.ref, null);
});

test("keeps allowlisted metadata and drops invalid metadata", () => {
  const r = parseBody(body({ e: "page_view", r: "spotter", rf: "www.linkedin.com", d: "mobile", l: "es", v: "plan" }));
  assert.deepEqual(
    { ref: r.row.ref, referrer: r.row.referrer, device: r.row.device, lang: r.row.lang, view: r.row.view },
    { ref: "spotter", referrer: "www.linkedin.com", device: "mobile", lang: "es", view: "plan" },
  );
  const bad = parseBody(body({ e: "page_view", r: "Has Space", rf: "http://x.com/path?q=1", d: "tablet", l: "de", v: "../etc" }));
  assert.deepEqual(
    { ref: bad.row.ref, referrer: bad.row.referrer, device: bad.row.device, lang: bad.row.lang, view: bad.row.view },
    { ref: null, referrer: null, device: null, lang: null, view: null },
  );
});

test("rejects unknown events, bad sessions, bad JSON and wrong shapes", () => {
  assert.equal(parseBody(body({ e: "origin_typed" })).ok, false);
  assert.equal(parseBody(body({ e: "__proto__" })).ok, false);
  assert.equal(parseBody(body({ e: "toString" })).ok, false);
  assert.equal(parseBody(JSON.stringify({ e: "page_view", s: "short" })).ok, false);
  assert.equal(parseBody(JSON.stringify({ e: "page_view", s: "has spaces in it!!!!" })).ok, false);
  assert.equal(parseBody(JSON.stringify({ e: "page_view", s: "a".repeat(33) })).ok, false);
  assert.equal(parseBody("{nope").ok, false);
  assert.equal(parseBody("[1,2]").ok, false);
  assert.equal(parseBody("null").ok, false);
  assert.equal(parseBody("").ok, false);
});

test("rejects bodies over 2 KB (counted in bytes)", () => {
  const big = body({ e: "page_view", p: { x: "a".repeat(2100) } });
  assert.equal(parseBody(big).reason, "too_large");
  const multibyte = JSON.stringify({ e: "page_view", s: SID, x: "é".repeat(1100) });
  assert.equal(parseBody(multibyte).ok, false);
});

test("props: only allowlisted keys with valid values survive", () => {
  assert.deepEqual(sanitizeProps("export_used", { format: "csv", origin: "Mendoza", extra: 1 }), { format: "csv" });
  assert.deepEqual(sanitizeProps("export_used", { format: "pdf" }), {});
  assert.deepEqual(sanitizeProps("plan_ok", { ms: 1234, routes: 3 }), { ms: 1234, routes: 3 });
  assert.deepEqual(sanitizeProps("plan_ok", { ms: -1, routes: 99 }), {});
  assert.deepEqual(sanitizeProps("plan_ok", { ms: 12.5 }), {});
  assert.deepEqual(sanitizeProps("plan_ok", { ms: "12" }), {});
  assert.deepEqual(sanitizeProps("watch_toggled", { on: true }), { on: true });
  assert.deepEqual(sanitizeProps("watch_toggled", { on: "true" }), {});
  assert.deepEqual(sanitizeProps("lang_changed", { lang: "fr" }), { lang: "fr" });
  assert.deepEqual(sanitizeProps("lang_changed", { lang: "klingon" }), {});
  assert.deepEqual(sanitizeProps("page_view", { format: "csv" }), {});
});

test("props: error codes are lowercase letters and underscores, at most 40", () => {
  assert.deepEqual(sanitizeProps("plan_error", { error: "geocode_failed" }), { error: "geocode_failed" });
  assert.deepEqual(sanitizeProps("plan_error", { error: "a".repeat(40) }), { error: "a".repeat(40) });
  assert.deepEqual(sanitizeProps("plan_error", { error: "a".repeat(41) }), {});
  assert.deepEqual(sanitizeProps("plan_error", { error: "Mendoza, Argentina" }), {});
  assert.deepEqual(sanitizeProps("plan_error", { error: "code-123" }), {});
});

test("props: non-object props and prototype tricks are ignored", () => {
  assert.deepEqual(sanitizeProps("export_used", "csv"), {});
  assert.deepEqual(sanitizeProps("export_used", null), {});
  assert.deepEqual(sanitizeProps("export_used", ["csv"]), {});
  assert.deepEqual(sanitizeProps("export_used", JSON.parse('{"__proto__":{"format":"csv"}}')), {});
  assert.deepEqual(sanitizeProps("nope", { format: "csv" }), {});
});

test("props are stored as JSON text", () => {
  const r = parseBody(body({ e: "export_used", p: { format: "json", note: "free text" } }));
  assert.equal(r.row.props, '{"format":"json"}');
});

test("every allowlisted event from the brief is present", () => {
  const expected = "page_view plan_submitted plan_ok plan_error example_clicked why_opened cost_opened export_used share_link watch_toggled history_opened compare_opened fleet_opened sample_fleet_loaded driver_opened stops_requested lang_changed leave_now metric_toggle print".split(" ");
  assert.deepEqual(Object.keys(EVENTS).sort(), expected.sort());
});

test("origin allowlist is an exact match", () => {
  assert.equal(allowedOrigin("https://rutas.matiasormeno.com.ar"), "https://rutas.matiasormeno.com.ar");
  assert.equal(allowedOrigin("http://localhost:5173"), "http://localhost:5173");
  assert.equal(allowedOrigin("https://rutas.matiasormeno.com.ar.evil.com"), null);
  assert.equal(allowedOrigin("https://evil.com"), null);
  assert.equal(allowedOrigin("null"), null);
  assert.equal(allowedOrigin(null), null);
});

test("bots, empty user agents and opt-outs are detected", () => {
  assert.equal(isBot("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
  assert.equal(isBot("HeadlessChrome/120"), true);
  assert.equal(isBot("curl/8.0"), true);
  assert.equal(isBot(""), true);
  assert.equal(isBot(null), true);
  assert.equal(isBot("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"), false);
  assert.equal(isBot("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"), false);
  assert.equal(isOptOut((n) => ({ "Sec-GPC": "1" })[n] ?? null), true);
  assert.equal(isOptOut((n) => ({ DNT: "1" })[n] ?? null), true);
  assert.equal(isOptOut(() => null), false);
});

test("country: two letters, unknown values become null", () => {
  assert.equal(cleanCountry("AR"), "AR");
  assert.equal(cleanCountry("XX"), null);
  assert.equal(cleanCountry("T1"), null);
  assert.equal(cleanCountry("Argentina"), null);
  assert.equal(cleanCountry(undefined), null);
});

// ---- uptime ----

test("uptime row: only 2xx is ok, timeouts are status 0", () => {
  assert.deepEqual(toUptimeRow(100, 200, 123.6), { ts: 100, ok: 1, status: 200, ms: 124 });
  assert.equal(toUptimeRow(100, 204, 5).ok, 1);
  assert.equal(toUptimeRow(100, 503, 5).ok, 0);
  assert.equal(toUptimeRow(100, 302, 5).ok, 0);
  assert.deepEqual(toUptimeRow(100, undefined, 10000), { ts: 100, ok: 0, status: 0, ms: 10000 });
});

test("retention keeps 30 days", () => {
  assert.equal(retentionCutoff(31 * 86400), 86400);
});

test("percentile: nearest rank", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5], 95), 5);
  assert.equal(percentile([10, 20, 30, 40], 50), 20);
  assert.equal(percentile([40, 10, 30, 20], 95), 40);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(hundred, 95), 95);
});

test("summarizeUptime: per-day uptime percent and latency from successful checks", () => {
  const d1 = Date.UTC(2026, 11, 10, 12) / 1000;
  const d2 = Date.UTC(2026, 11, 11, 1) / 1000;
  const rows = [
    { ts: d1, ok: 1, ms: 100 },
    { ts: d1 + 600, ok: 1, ms: 300 },
    { ts: d1 + 1200, ok: 0, ms: 10000 },
    { ts: d1 + 1800, ok: 1, ms: 200 },
    { ts: d2, ok: 0, ms: 10000 },
  ];
  assert.deepEqual(summarizeUptime(rows), [
    { day: "2026-12-10", checks: 4, uptime_pct: 75, p50_ms: 200, p95_ms: 300 },
    { day: "2026-12-11", checks: 1, uptime_pct: 0, p50_ms: null, p95_ms: null },
  ]);
  assert.deepEqual(summarizeUptime([]), []);
});

// ---- prewarm ----
test("callPrewarm: GETs the prewarm URL and reports the status", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([url, init.redirect]); return { status: 200, body: null }; };
  assert.deepEqual(await callPrewarm(fetchImpl), { ok: true, status: 200 });
  assert.deepEqual(seen, [[PREWARM_URL, "manual"]]);
  assert.equal(PREWARM_URL, "https://rutas.matiasormeno.com.ar/api/prewarm");
});

test("callPrewarm: a network error or a bad status is logged, never thrown", async () => {
  const logged = [];
  const log = (...args) => logged.push(args.join(" "));
  assert.deepEqual(await callPrewarm(async () => { throw new Error("boom"); }, log), { ok: false, status: 0 });
  assert.deepEqual(await callPrewarm(async () => ({ status: 503, body: null }), log), { ok: false, status: 503 });
  assert.equal(logged.length, 2);
  assert.match(logged[0], /prewarm failed.*boom/);
  assert.match(logged[1], /prewarm answered 503/);
});

test("callPrewarm: gives up after the timeout", async () => {
  const hang = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  assert.deepEqual(await callPrewarm(hang, () => {}, PREWARM_URL, 20), { ok: false, status: 0 });
});
