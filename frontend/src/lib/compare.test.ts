import { describe, expect, it } from "vitest";
import { defaultRoutePair, metricDeltas, routeMetrics, topLevels } from "./compare";
import { snapshotFromPlan } from "./snapshot";
import { samplePlan } from "./testPlan";

const snap = snapshotFromPlan(samplePlan(), "q", 0);
const route = (id: "A" | "B" | "C") => {
  const r = snap.routes.find((x) => x.id === id);
  if (!r) throw new Error("no route");
  return r;
};

describe("topLevels", () => {
  it("lists the two most severe levels that have miles, most severe first", () => {
    expect(topLevels({ low: 300, moderate: 100, high: 75, severe: 0, no_travel: 0 }, 2)).toEqual([
      { level: "high", miles: 75 },
      { level: "moderate", miles: 100 },
    ]);
    expect(topLevels({ low: 10, moderate: 0, high: 0, severe: 5, no_travel: 25 }, 2)).toEqual([
      { level: "no_travel", miles: 25 },
      { level: "severe", miles: 5 },
    ]);
  });
  it("is empty when everything is Low", () => {
    expect(topLevels({ low: 500, moderate: 0, high: 0, severe: 0, no_travel: 0 }, 2)).toEqual([]);
  });
});

describe("routeMetrics", () => {
  it("collects the figures the comparison shows", () => {
    const m = routeMetrics(route("B"), null);
    expect(m).toMatchObject({ worst: "high", distanceMi: 545.1, durationS: 35634, avgRisk: 0.46, breaks: 1, rests: 0, estCost: null });
    expect(m.arrivalUtc).toBe(route("B").arrival_utc);
  });
});

describe("metricDeltas", () => {
  it("is the second column minus the first", () => {
    const a = routeMetrics(route("B"), 681);
    const b = routeMetrics(route("A"), 602);
    const d = metricDeltas(a, b);
    expect(d.durationS).toBe(32017 - 35634);
    expect(d.distanceMi).toBeCloseTo(520.4 - 545.1, 5);
    expect(d.estCost).toBe(-79);
  });
  it("has no cost delta when a cost is missing", () => {
    expect(metricDeltas(routeMetrics(route("B"), null), routeMetrics(route("A"), 5)).estCost).toBeNull();
  });
});

describe("defaultRoutePair", () => {
  it("is the recommended route and the one ranked second", () => {
    expect(defaultRoutePair(snap)).toEqual(["B", "C"]);
  });
  it("is null with a single route", () => {
    expect(defaultRoutePair({ ...snap, routes: [route("B")] })).toBeNull();
  });
});
