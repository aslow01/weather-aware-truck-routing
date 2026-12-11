import { describe, expect, it } from "vitest";
import type { Checkpoint, RouteOption } from "../api/types";
import { truckMile } from "./truck";

function cp(mile: number, eta: string): Checkpoint {
  return {
    index: 0, lat: 0, lon: 0, mile, represented_mi: 25, eta_utc: eta,
    weather: { forecast_time_utc: eta, wind_mph: 0, gust_mph: 0, rain_in_hr: 0, snow_in_hr: 0, filled: false },
    levels: { wind_table: "low", wind: "low", rain: "low", snow: "low" },
    load_rule: "none", level: "low", score: 0, reasons: [], reasons_data: [], decider: null,
  };
}
function route(stops: RouteOption["stops"], arrival: string, cps: Checkpoint[]): RouteOption {
  return {
    id: "A", name: "x", source: "osrm_primary", distance_mi: 50, driving_s: 3600, duration_s: 5400, osrm_duration_s: 3600,
    departure_utc: "2026-12-10T23:00:00Z", arrival_utc: arrival, stops, geometry: "", rank: 1, recommended: true,
    summary: { miles_by_level: { low: 50, moderate: 0, high: 0, severe: 0, no_travel: 0 }, avg_risk: 0, max_level: "low", checkpoint_count: cps.length },
    score_breakdown: { levels: [], points_total: 0, distance_mi: 50, avg_risk: 0 },
    checkpoints: cps,
  };
}
const t = (s: string) => Date.parse(s);

describe("truck position", () => {
  const plain = route([], "2026-12-11T00:00:00Z", [cp(0, "2026-12-10T23:00:00Z"), cp(25, "2026-12-10T23:30:00Z"), cp(50, "2026-12-11T00:00:00Z")]);
  it("interpolates the mile between checkpoint ETAs", () => {
    expect(truckMile(plain, t("2026-12-10T23:15:00Z"))).toBeCloseTo(12.5, 6);
  });
  it("clamps to the departure before it starts", () => {
    expect(truckMile(plain, t("2026-12-10T22:59:00Z"))).toBe(0);
  });
  it("is hidden after arrival", () => {
    expect(truckMile(plain, t("2026-12-11T00:01:00Z"))).toBeNull();
  });
  it("holds still during a stop and ignores its duration afterwards", () => {
    const withBreak = route(
      [{ kind: "break_30min", mile: 25, start_utc: "2026-12-10T23:30:00Z", duration_s: 1800, lat: 0, lon: 0 }],
      "2026-12-11T00:30:00Z",
      [cp(0, "2026-12-10T23:00:00Z"), cp(25, "2026-12-10T23:30:00Z"), cp(50, "2026-12-11T00:30:00Z")],
    );
    expect(truckMile(withBreak, t("2026-12-10T23:45:00Z"))).toBe(25);
    expect(truckMile(withBreak, t("2026-12-11T00:15:00Z"))).toBeCloseTo(37.5, 6);
  });
});
