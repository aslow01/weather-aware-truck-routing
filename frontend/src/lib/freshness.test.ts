import { describe, expect, it } from "vitest";
import { withLocale } from "../i18n/testLocales";
import { STALE_AFTER_MS, ageMs, agoText, freshnessText, isStale } from "./freshness";

const meta = { fetched_at: "2026-12-10T15:00:00Z", generated_at: "2026-12-10T15:02:00Z", weather_run_utc: "2026-12-10T14:00:00Z", weather_model: "HRRR" as const };
const at = (min: number) => Date.parse("2026-12-10T15:00:00Z") + min * 60_000;

describe("age of the forecast", () => {
  it("counts from the oldest fetch, else from when the plan was made", () => {
    expect(ageMs(meta, at(6))).toBe(6 * 60_000);
    expect(ageMs({ fetched_at: null, generated_at: "2026-12-10T15:02:00Z" }, at(6))).toBe(4 * 60_000);
    expect(ageMs({ fetched_at: "nonsense", generated_at: "also nonsense" }, at(6))).toBeNull();
  });
  it("never goes negative (a clock a little behind)", () => {
    expect(ageMs(meta, at(-5))).toBe(0);
  });
  it("is stale from exactly 60 minutes", () => {
    expect(STALE_AFTER_MS).toBe(3_600_000);
    expect(isStale(meta, at(59))).toBe(false);
    expect(isStale(meta, at(60))).toBe(true);
    expect(isStale({ fetched_at: null, generated_at: "x" }, at(600))).toBe(false);
  });
});

describe("words", () => {
  it("says just now, minutes, hours and days", () => {
    expect([0, 29_000, 60_000, 6 * 60_000, 59 * 60_000, 60 * 60_000, 5 * 3_600_000, 47 * 3_600_000, 49 * 3_600_000, 96 * 3_600_000].map(agoText)).toEqual([
      "just now", "just now", "1 min ago", "6 min ago", "59 min ago", "1 h ago", "5 h ago", "47 h ago", "2 days ago", "4 days ago",
    ]);
  });
  it("names the model and the run hour in UTC", () => {
    expect(freshnessText(meta, at(6))).toBe("Forecast HRRR 14Z run · updated 6 min ago");
  });
  it("says plainly that made-up weather is not a forecast", () => {
    expect(freshnessText({ ...meta, weather_model: "Demo" }, at(6))).toBe("Demo weather · not a real forecast");
  });
  it("says a global model answers after the end of the HRRR run, only when the trip goes beyond it", () => {
    const until = { ...meta, hrrr_until_utc: "2026-12-11T22:00:00Z" };
    const zone = "America/Denver";
    expect(freshnessText(until, at(6), { lastArrivalMs: Date.parse("2026-12-11T20:00:00Z"), zone })).toBe("Forecast HRRR 14Z run · updated 6 min ago");
    expect(freshnessText(until, at(6), { lastArrivalMs: Date.parse("2026-12-12T11:00:00Z"), zone })).toMatch(/^Forecast HRRR 14Z run, then a global model after .*3:00.* · updated 6 min ago$/);
  });
  it("drops the run when the model is not known", () => {
    expect(freshnessText({ ...meta, weather_model: null }, at(6))).toBe("Forecast updated 6 min ago");
    expect(freshnessText({ fetched_at: null, generated_at: "x", weather_run_utc: null, weather_model: null }, at(6))).toBe("Forecast time unknown");
  });
  it("is written in the active language", () => {
    withLocale("es", () => expect(freshnessText(meta, at(6))).toBe("Pronóstico HRRR, corrida de las 14Z · actualizado hace 6 min"));
    withLocale("fr", () => expect(freshnessText(meta, at(0))).toContain("à l’instant"));
    withLocale("pt", () => expect(freshnessText(meta, at(120))).toContain("há 2 h"));
  });
});
