import { describe, expect, it } from "vitest";
import { changeDetail, changeTitle, countsText, formatValue, leadText, recommendationText, toastLine } from "./watchText";
import type { CheckpointChange, PlanDiff } from "./watch";

const snow: CheckpointChange = { routeId: "B", mile: 150, from: "high", to: "severe", direction: "worse", variable: "snow", fromValue: 1.9, toValue: 2.4 };
const wind: CheckpointChange = { routeId: "A", mile: 50, from: "severe", to: "high", direction: "better", variable: "wind", fromValue: 44.6, toValue: 37.2 };
const diff = (over: Partial<PlanDiff>): PlanDiff => ({
  recommendation: { changed: false, from: "B", to: "B" },
  changes: [],
  worse: 0,
  better: 0,
  kind: "none",
  ...over,
});

describe("formatValue", () => {
  it("shows wind as a whole number and rain or snow with up to two decimals, no trailing zeros", () => {
    expect(formatValue("wind", 37.4)).toBe("37");
    expect(formatValue("snow", 2.4)).toBe("2.4");
    expect(formatValue("rain", 0.25)).toBe("0.25");
    expect(formatValue("snow", 2)).toBe("2");
  });
});

describe("change lines", () => {
  it("names the route, the mile and both levels", () => {
    expect(changeTitle(snow)).toBe("Route B · mile 150: High → Severe");
  });
  it("adds the variable with its values and unit", () => {
    expect(changeDetail(snow)).toBe("snow 1.9 → 2.4 in/hr");
    expect(changeDetail(wind)).toBe("wind 45 → 37 mph");
  });
});

describe("recommendationText", () => {
  it("says what changed, or that nothing did", () => {
    expect(recommendationText(diff({ recommendation: { changed: true, from: "B", to: "A" }, kind: "recommendation" }))).toBe(
      "Recommendation changed: Route A is now recommended (was Route B).",
    );
    expect(recommendationText(diff({}))).toBe("Recommendation unchanged.");
  });
});

describe("countsText", () => {
  it("handles worse only, mixed and better only, with plurals", () => {
    expect(countsText(diff({ changes: [snow], worse: 1 }))).toBe("1 checkpoint worse on Route B.");
    expect(countsText(diff({ changes: [snow, { ...snow, mile: 175 }, { ...snow, mile: 200, direction: "better" }], worse: 2, better: 1 }))).toBe(
      "2 checkpoints worse, 1 better on Route B.",
    );
    expect(countsText(diff({ changes: [wind], better: 1 }))).toBe("1 checkpoint better on Route A.");
  });
  it("is null with no checkpoint changes", () => {
    expect(countsText(diff({}))).toBeNull();
  });
});

describe("leadText and toastLine", () => {
  it("picks the lead by kind", () => {
    expect(leadText("worse", "9:29 AM")).toBe("Forecast changed at 9:29 AM");
    expect(leadText("recommendation", "9:29 AM")).toBe("Recommendation changed at 9:29 AM");
    expect(leadText("better", "9:29 AM")).toBe("Forecast improved at 9:29 AM");
  });
  it("the toast names the first change, or the new recommendation", () => {
    expect(toastLine(diff({ changes: [snow], worse: 1, kind: "worse" }))).toBe("Forecast changed: Route B · mile 150: High → Severe");
    expect(toastLine(diff({ recommendation: { changed: true, from: "B", to: "A" }, kind: "recommendation" }))).toBe(
      "Recommendation changed: Route A is now recommended (was Route B).",
    );
  });
});
