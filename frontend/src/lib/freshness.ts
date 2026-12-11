/** How old the forecast is, in words, and when the page offers a refresh. Pure: the clock is passed in. */
import type { PlanMeta } from "../api/types";
import { t, tp } from "../i18n";
import { formatDateTime } from "./time";

/** A forecast older than this is offered a refresh (HRRR is a new run every hour). */
export const STALE_AFTER_MS = 60 * 60_000;

/** The moment the plan's weather was read: the oldest series' fetch time, else when the plan was made. */
export function fetchedAtMs(meta: Pick<PlanMeta, "fetched_at" | "generated_at">): number | null {
  const ms = Date.parse(meta.fetched_at ?? meta.generated_at);
  return Number.isFinite(ms) ? ms : null;
}

export function ageMs(meta: Pick<PlanMeta, "fetched_at" | "generated_at">, nowMs: number): number | null {
  const at = fetchedAtMs(meta);
  return at === null ? null : Math.max(0, nowMs - at);
}

export function isStale(meta: Pick<PlanMeta, "fetched_at" | "generated_at">, nowMs: number): boolean {
  const age = ageMs(meta, nowMs);
  return age !== null && age >= STALE_AFTER_MS;
}

/** `just now`, `6 min ago`, `2 h ago`, `1 day ago`. */
export function agoText(age: number): string {
  const min = Math.floor(age / 60_000);
  if (min < 1) return t("fresh.justNow");
  if (min < 60) return tp("fresh.min", min);
  const h = Math.floor(min / 60);
  if (h < 48) return tp("fresh.hours", h);
  return tp("fresh.days", Math.floor(h / 24));
}

export interface FreshnessContext {
  /** When the last of the routes shown arrives (ms): if it is after the end of the HRRR run, the line says so. */
  lastArrivalMs?: number | null;
  /** The zone to write that time in (the origin's). */
  zone?: string;
}

/**
 * `Forecast HRRR 02Z run · updated 6 min ago`. The run hour is the UTC hour, the way forecast runs are named. Made-up
 * weather says so (the demo must never read as a forecast), and a trip that runs past the end of the HRRR run says that a
 * global model answers for the rest (the high-resolution model looks 18 to 48 hours ahead).
 */
export function freshnessText(
  meta: Pick<PlanMeta, "fetched_at" | "generated_at" | "weather_run_utc" | "weather_model" | "hrrr_until_utc">,
  nowMs: number,
  context: FreshnessContext = {},
): string {
  if (meta.weather_model === "Demo") return t("fresh.demo");
  const age = ageMs(meta, nowMs);
  const ago = age === null ? null : agoText(age);
  const run = meta.weather_run_utc ? Date.parse(meta.weather_run_utc) : NaN;
  if (Number.isFinite(run) && meta.weather_model) {
    const hh = String(new Date(run).getUTCHours()).padStart(2, "0");
    const until = meta.hrrr_until_utc ? Date.parse(meta.hrrr_until_utc) : NaN;
    if (Number.isFinite(until) && context.lastArrivalMs && context.lastArrivalMs > until && context.zone) {
      const when = formatDateTime(until, context.zone);
      return ago
        ? t("fresh.lineThen", { model: meta.weather_model, hour: hh, when, ago })
        : t("fresh.lineThenNoAge", { model: meta.weather_model, hour: hh, when });
    }
    return ago ? t("fresh.line", { model: meta.weather_model, hour: hh, ago }) : t("fresh.lineNoAge", { model: meta.weather_model, hour: hh });
  }
  return ago ? t("fresh.simple", { ago }) : t("fresh.unknown");
}
