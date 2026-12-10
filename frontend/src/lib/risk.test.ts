import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LEVELS,
  LEVEL_INFO,
  badgeText,
  classify,
  classifyScore,
  dotRadius,
  levelFromScore,
  levelLabel,
  rainLevel,
  snowLevel,
  windTableLevel,
} from "./risk";

describe("lib/risk levels", () => {
  it("orders levels low < ... < no_travel with the v1.1 palette", () => {
    expect(LEVELS).toEqual(["low", "moderate", "high", "severe", "no_travel"]);
    expect(LEVELS.map((l) => LEVEL_INFO[l].fill)).toEqual(["#0F766E", "#F5C518", "#EA6A0A", "#C0262D", "#5B1A8C"]);
    expect(LEVELS.map(badgeText)).toEqual(["#FFFFFF", "#111827", "#111827", "#FFFFFF", "#FFFFFF"]);
    expect(LEVELS.map(levelLabel)).toEqual(["Low", "Moderate", "High", "Severe", "No Travel"]);
    expect(LEVELS.map((l) => LEVEL_INFO[l].alpha)).toEqual([0.1, 0.4, 0.45, 0.5, 0.6]);
  });

  it("gives dot radii 4/3 ... 8/7 selected/other", () => {
    expect(LEVELS.map((l) => dotRadius(l, true))).toEqual([4, 5, 6, 7, 8]);
    expect(LEVELS.map((l) => dotRadius(l, false))).toEqual([3, 4, 5, 6, 7]);
  });

  it("maps scores to levels", () => {
    expect([0, 1, 2, 3, 4].map((s) => levelFromScore(s as 0))).toEqual([...LEVELS]);
  });
});

describe("per-variable bands on the exact bounds (2.2)", () => {
  it("wind", () => {
    expect([24.99, 25, 34.99, 35, 44.99, 45, 54.99, 55].map(windTableLevel)).toEqual([
      "low", "moderate", "moderate", "high", "high", "severe", "severe", "no_travel",
    ]);
  });
  it("rain: 1.00 is Severe, above is No Travel", () => {
    expect([0.0999, 0.1, 0.2499, 0.25, 0.4999, 0.5, 1.0, 1.003].map(rainLevel)).toEqual([
      "low", "moderate", "moderate", "high", "high", "severe", "severe", "no_travel",
    ]);
  });
  it("snow: 3.00 is Severe, above is No Travel", () => {
    expect([0.4999, 0.5, 0.9999, 1.0, 1.9999, 2.0, 3.0, 3.003].map(snowLevel)).toEqual([
      "low", "moderate", "moderate", "high", "high", "severe", "severe", "no_travel",
    ]);
  });
});

describe("load rules (2.3)", () => {
  it("does not trigger on exactly 30,000 or 40,000 lb", () => {
    expect(classify(46, 0, 0, 30000)).toMatchObject({ level: "severe", loadRule: "none" });
    expect(classify(38, 0, 0, 40000)).toMatchObject({ level: "high", loadRule: "none" });
  });
  it("raises severe wind over 30,000 lb to No Travel", () => {
    expect(classify(46, 0, 0, 30001)).toMatchObject({
      level: "no_travel",
      loadRule: "no_travel_wind_45_54_over_30000_lb",
    });
  });
  it("raises high wind over 40,000 lb to Severe", () => {
    expect(classify(38, 0, 0, 40001)).toMatchObject({
      level: "severe",
      loadRule: "severe_wind_35_44_over_40000_lb",
      score: 3,
    });
  });
  it("wind 55+ is No Travel with no load rule", () => {
    expect(classify(58, 0, 0, 0)).toMatchObject({ level: "no_travel", loadRule: "none" });
  });
  it("takes the max of wind, rain and snow", () => {
    expect(classify(10, 0.3, 2.5, 0).level).toBe("severe");
    expect(classifyScore(10, 0.3, 2.5, 0)).toBe(3);
  });
});

describe("shared/risk-cases.json", () => {
  const path = resolve(process.cwd(), "..", "shared", "risk-cases.json");
  const run = existsSync(path);
  it.skipIf(!run)("every row equal to the server", () => {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const rows = (Array.isArray(raw) ? raw : (raw as { cases: unknown[] }).cases) as Array<{
      wind_mph: number;
      rain_in_hr: number;
      snow_in_hr: number;
      weight_lb: number;
      level: string;
      load_rule: string;
    }>;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const got = classify(r.wind_mph, r.rain_in_hr, r.snow_in_hr, r.weight_lb);
      expect({ ...r, got: [got.level, got.loadRule] }).toEqual({ ...r, got: [r.level, r.load_rule] });
    }
  });
});
