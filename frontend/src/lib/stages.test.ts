import { describe, expect, it } from "vitest";
import { SLOW_AFTER_MS, STAGES, stageAt } from "./stages";

describe("loading stages", () => {
  it("moves through places, routes, weather and alerts as time passes, and stops at the last", () => {
    expect([0, 1_999, 2_000, 7_999, 8_000, 10_999, 11_000, 60_000].map(stageAt)).toEqual(["places", "places", "routes", "routes", "weather", "weather", "alerts", "alerts"]);
  });
  it("starts in order and each stage begins after the one before", () => {
    expect(STAGES.map((s) => s.id)).toEqual(["places", "routes", "weather", "alerts"]);
    for (let i = 1; i < STAGES.length; i++) expect(STAGES[i]!.startsAtMs).toBeGreaterThan(STAGES[i - 1]!.startsAtMs);
  });
  it("calls a plan slow after 20 s", () => {
    expect(SLOW_AFTER_MS).toBe(20_000);
  });
});
