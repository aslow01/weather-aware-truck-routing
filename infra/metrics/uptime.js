// Pure helpers for the keep-warm health check: what counts as healthy and the daily summary the
// report prints. No Cloudflare APIs, so it runs under node:test.

export const HEALTH_URL = "https://rutas.matiasormeno.com.ar/api/health";
export const PREWARM_URL = "https://rutas.matiasormeno.com.ar/api/prewarm";
export const TIMEOUT_MS = 10000;
export const KEEP_DAYS = 30;

/** Row for the `uptime` table from a finished check (status 0 = no answer / timeout). */
export function toUptimeRow(nowSeconds, status, ms) {
  const code = Number.isInteger(status) ? status : 0;
  return { ts: nowSeconds, ok: code >= 200 && code < 300 ? 1 : 0, status: code, ms: Math.max(0, Math.round(ms)) };
}

/**
 * GET the prewarm URL (the app plans its example trips in the background). Never throws: a failure is passed
 * to `log` and the answer is `{ ok: false, status }` (status 0 = no answer / timeout).
 */
export async function callPrewarm(fetchImpl, log = () => {}, url = PREWARM_URL, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const answer = await fetchImpl(url, { signal: controller.signal, redirect: "manual" });
    await answer.body?.cancel();
    const ok = answer.status >= 200 && answer.status < 300;
    if (!ok) log("prewarm answered", answer.status);
    return { ok, status: answer.status };
  } catch (error) {
    log("prewarm failed", String(error));
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/** Rows older than this timestamp are deleted. */
export function retentionCutoff(nowSeconds) {
  return nowSeconds - KEEP_DAYS * 86400;
}

/** Nearest-rank percentile of a numeric list (p in 0..100). Empty list gives null. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * Per-day summary of uptime rows ({ ts, ok, ms }): checks, uptime %, p50 and p95 latency (ms).
 * Latency is taken from successful checks only, so timeouts do not distort it (they lower uptime).
 */
export function summarizeUptime(rows) {
  const days = new Map();
  for (const row of rows) {
    const day = new Date(row.ts * 1000).toISOString().slice(0, 10);
    if (!days.has(day)) days.set(day, { checks: 0, ok: 0, ms: [] });
    const d = days.get(day);
    d.checks += 1;
    if (row.ok) {
      d.ok += 1;
      d.ms.push(row.ms);
    }
  }
  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, d]) => ({
      day,
      checks: d.checks,
      uptime_pct: Math.round((d.ok / d.checks) * 1000) / 10,
      p50_ms: percentile(d.ms, 50),
      p95_ms: percentile(d.ms, 95),
    }));
}
