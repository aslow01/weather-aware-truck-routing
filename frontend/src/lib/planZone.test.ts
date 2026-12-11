import { describe, expect, it } from "vitest";
import type { PlanResponse } from "../api/types";
import { arrivalZone, originZone, withOriginZone, zoneAtMile } from "./planZone";
import { samplePlan } from "./testPlan";

function planWith(zones: Array<string | undefined>, requestTz = "UTC"): PlanResponse {
  const plan = structuredClone(samplePlan());
  plan.request.tz = requestTz;
  const route = plan.routes[0]!;
  route.checkpoints = zones.map((tz, i) => {
    const { tz: _drop, ...base } = route.checkpoints[0]!;
    void _drop;
    return { ...base, index: i, mile: i * 100, ...(tz ? { tz } : {}) };
  });
  route.arrival_tz = null;
  plan.routes = [route];
  return plan;
}

describe("originZone", () => {
  it("is the first checkpoint's zone, else the request's", () => {
    expect(originZone(planWith(["America/Denver", "America/Chicago"]))).toBe("America/Denver");
    expect(originZone(planWith([undefined, undefined], "America/Phoenix"))).toBe("America/Phoenix");
    expect(originZone(planWith(["Not/AZone"], "America/Phoenix"))).toBe("America/Phoenix");
  });
});

describe("arrivalZone", () => {
  it("prefers arrival_tz, then the last checkpoint, then the fallback", () => {
    const route = planWith(["America/Chicago", "America/New_York"]).routes[0]!;
    expect(arrivalZone(route, "UTC")).toBe("America/New_York");
    expect(arrivalZone({ ...route, arrival_tz: "America/Halifax" }, "UTC")).toBe("America/Halifax");
    expect(arrivalZone({ ...route, arrival_tz: "Bad/Zone", checkpoints: [] }, "UTC")).toBe("UTC");
  });
});

describe("withOriginZone", () => {
  it("rewrites a departure sent in UTC on the origin's clock without moving the instant", () => {
    const plan = planWith(["America/Denver", "America/Chicago"], "UTC");
    plan.request.departure_utc = "2026-12-10T15:05:00Z";
    plan.request.departure_local = "2026-12-10T15:05";
    const out = withOriginZone(plan);
    expect(out.request.tz).toBe("America/Denver");
    expect(out.request.departure_local).toBe("2026-12-10T08:05");
    expect(out.request.departure_utc).toBe("2026-12-10T15:05:00Z");
  });
  it("returns the same object when the zones already agree", () => {
    const plan = planWith(["America/Denver"], "America/Denver");
    expect(withOriginZone(plan)).toBe(plan);
  });
});

describe("zoneAtMile", () => {
  const route = planWith(["America/Chicago", "America/Chicago", "America/New_York", "America/New_York"]).routes[0]!;
  it("is the zone of the last checkpoint at or before the mile", () => {
    expect(zoneAtMile(route, 50, "UTC")).toBe("America/Chicago");
    expect(zoneAtMile(route, 200, "UTC")).toBe("America/New_York");
    expect(zoneAtMile(route, 999, "UTC")).toBe("America/New_York");
  });
  it("uses the fallback for a route without zones", () => {
    expect(zoneAtMile({ checkpoints: [] }, 10, "UTC")).toBe("UTC");
  });
});
