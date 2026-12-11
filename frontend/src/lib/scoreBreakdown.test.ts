import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PlanResponse, RouteOption, RouteSummary, ScoreRow } from "../api/types";
import { compositionSegments, scoreBreakdown } from "./scoreBreakdown";

const plan = JSON.parse(readFileSync(new URL("../../dev-samples/plan.json", import.meta.url), "utf8")) as PlanResponse;
const routeB = plan.routes.find((r) => r.id === "B") as RouteOption;

/** The route with a patched summary and no server breakdown, so the local derivation is what runs. */
function withSummary(patch: Partial<RouteSummary>): RouteOption {
  const { score_breakdown: _dropped, ...rest } = routeB;
  void _dropped;
  return { ...rest, summary: { ...routeB.summary, ...patch } } as RouteOption;
}

function withServer(levels: unknown, points_total?: number, avg_risk = routeB.summary.avg_risk): RouteOption {
  return { ...routeB, score_breakdown: { levels: levels as ScoreRow[], points_total: points_total as number, distance_mi: 545.2, avg_risk } };
}

describe("scoreBreakdown", () => {
  it("derives the table from miles_by_level when the server sends no breakdown, and it reproduces avg_risk", () => {
    const b = scoreBreakdown(withSummary({}));
    expect(b).not.toBeNull();
    expect(b?.rows.map((r) => r.level)).toEqual(["low", "moderate", "high", "severe", "no_travel"]);
    expect(b?.rows.map((r) => r.weight)).toEqual([0, 1, 2, 3, 4]);
    expect(b?.rows.map((r) => r.points)).toEqual([0, 100, 150, 0, 0]);
    expect(b?.totalPoints).toBe(250);
    expect(b?.totalMiles).toBeCloseTo(545.2, 6);
    expect(b?.avg).toBe(0.46);
  });

  it("hides the table when the derived numbers cannot reproduce avg_risk to the cent", () => {
    expect(scoreBreakdown(withSummary({ avg_risk: 0.99 }))).toBeNull();
  });

  it("uses the server's breakdown when it is well formed", () => {
    const rows = [
      { level: "low", miles: 400, weight: 0, points: 0 },
      { level: "moderate", miles: 100, weight: 1, points: 100 },
      { level: "high", miles: 25, weight: 2, points: 50 },
      { level: "severe", miles: 20, weight: 3, points: 60 },
      { level: "no_travel", miles: 0, weight: 4, points: 0 },
    ];
    const b = scoreBreakdown(withServer(rows, 210, 0.39));
    expect(b?.totalPoints).toBe(210);
    expect(b?.totalMiles).toBe(545);
    expect(b?.rows[3]).toEqual({ level: "severe", miles: 20, weight: 3, points: 60 });
  });

  it("ignores a malformed server breakdown and falls back to the derived one", () => {
    const bad = [{ level: "low", miles: "x", weight: 0, points: 0 }];
    expect(scoreBreakdown(withServer(bad, 1))?.totalPoints).toBe(250);
    const hostile = [
      { level: "low", miles: Number.NaN, weight: 0, points: 0 },
      { level: "moderate", miles: 1, weight: 1, points: 1 },
      { level: "high", miles: 1, weight: 2, points: 2 },
      { level: "severe", miles: 1, weight: 3, points: 3 },
      { level: "no_travel", miles: 1, weight: 4, points: 4 },
    ];
    expect(scoreBreakdown(withServer(hostile, 10))?.totalPoints).toBe(250);
  });

  it("all Low is a valid table with zero points", () => {
    const route = withSummary({
      miles_by_level: { low: 300, moderate: 0, high: 0, severe: 0, no_travel: 0 },
      avg_risk: 0,
    });
    const b = scoreBreakdown(route);
    expect(b?.totalPoints).toBe(0);
    expect(b?.totalMiles).toBe(300);
  });

  it("no miles at all: nothing to explain", () => {
    const route = withSummary({ miles_by_level: { low: 0, moderate: 0, high: 0, severe: 0, no_travel: 0 }, avg_risk: 0 });
    expect(scoreBreakdown(route)).toBeNull();
  });
});

describe("compositionSegments", () => {
  it("one segment per level with miles, widths proportional, ordered Low to No Travel", () => {
    const b = scoreBreakdown(routeB)!;
    const seg = compositionSegments(b);
    expect(seg.map((s) => s.level)).toEqual(["low", "moderate", "high"]);
    expect(seg.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 9);
    expect(seg[1]?.share).toBeCloseTo(100 / 545.2, 9);
  });

  it("text alternative lists the non-zero levels", () => {
    const b = scoreBreakdown(routeB)!;
    expect(compositionSegments(b).map((s) => s.label.replaceAll(" ", " "))).toEqual([
      "Low 370.2 mi",
      "Moderate 100.0 mi",
      "High 75.0 mi",
    ]);
  });
});
