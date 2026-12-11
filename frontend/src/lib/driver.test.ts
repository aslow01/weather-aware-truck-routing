import { describe, expect, it } from "vitest";
import { driverStatus, mileAt, nextStop, nextWindow, restOfTrip, segmentsOf, timeAtMile } from "./driver";
import { snapshotFromPlan } from "./snapshot";
import { samplePlan } from "./testPlan";

const snap = snapshotFromPlan(samplePlan(), "q", 0);
const routeB = snap.routes.find((r) => r.id === "B")!;
const dep = Date.parse(routeB.departure_utc);
const arr = Date.parse(routeB.arrival_utc);

describe("segmentsOf", () => {
  const segs = segmentsOf(routeB);

  it("merges consecutive checkpoints of the same level and covers the whole route", () => {
    expect(segs[0]?.fromMile).toBe(0);
    expect(segs.at(-1)?.toMile).toBeCloseTo(routeB.distance_mi, 5);
    for (let i = 1; i < segs.length; i++) {
      expect(segs[i]?.fromMile).toBe(segs[i - 1]?.toMile);
      expect(segs[i]?.level).not.toBe(segs[i - 1]?.level);
    }
  });

  it("keeps the deciding variable and its largest value", () => {
    const high = segs.find((s) => s.level === "high");
    expect(high).toBeDefined();
    expect(high?.variable).toBe("wind");
    expect(high?.value).toBeGreaterThan(0);
  });
});

describe("timeAtMile / mileAt", () => {
  it("start and end are the departure and the arrival", () => {
    expect(timeAtMile(routeB, 0)).toBe(dep);
    expect(timeAtMile(routeB, routeB.distance_mi)).toBe(arr);
  });
  it("are inverse of each other along the route", () => {
    const t = timeAtMile(routeB, 250);
    expect(mileAt(routeB, t)).toBeCloseTo(250, 3);
  });
  it("clamp before departure and after arrival", () => {
    expect(mileAt(routeB, dep - 5_000)).toBe(0);
    expect(mileAt(routeB, arr + 5_000)).toBe(routeB.distance_mi);
  });
});

describe("driverStatus", () => {
  it("before departure", () => {
    expect(driverStatus(routeB, dep - 3_600_000)).toEqual({ phase: "before", mile: 0, total: routeB.distance_mi, departsInMs: 3_600_000 });
  });
  it("on the road", () => {
    const s = driverStatus(routeB, timeAtMile(routeB, 212));
    expect(s.phase).toBe("road");
    expect(s.mile).toBeCloseTo(212, 3);
  });
  it("arrived", () => {
    expect(driverStatus(routeB, arr + 1).phase).toBe("arrived");
  });
});

describe("nextWindow", () => {
  it("covers the next 50 miles and reports its worst segment", () => {
    // Mile 75 to 125 of route B holds Moderate (75) then High (100, 125).
    const w = nextWindow(routeB, 75, 50);
    expect(w?.fromMile).toBe(75);
    expect(w?.toMile).toBe(125);
    expect(w?.worst.level).toBe("high");
    expect(w?.etaFrom).toBe(timeAtMile(routeB, 75));
    expect(w?.etaTo).toBe(timeAtMile(routeB, 125));
  });
  it("is clipped at the end of the route", () => {
    const w = nextWindow(routeB, routeB.distance_mi - 10, 50);
    expect(w?.toMile).toBeCloseTo(routeB.distance_mi, 5);
  });
  it("is null once the route is finished", () => {
    expect(nextWindow(routeB, routeB.distance_mi, 50)).toBeNull();
  });
});

describe("nextStop", () => {
  it("is the first stop ahead", () => {
    expect(nextStop(routeB, 0)?.mile).toBe(464);
    expect(nextStop(routeB, 464)?.mile).toBe(464);
  });
  it("is null after the last stop", () => {
    expect(nextStop(routeB, 465)).toBeNull();
  });
});

describe("restOfTrip", () => {
  it("lists the segments after the window, starting where it ends", () => {
    const rest = restOfTrip(routeB, 125);
    expect(rest[0]?.fromMile).toBeGreaterThanOrEqual(125);
    expect(rest.at(-1)?.toMile).toBeCloseTo(routeB.distance_mi, 5);
  });
});

describe("checkpointAtMile and nextHighPoint", () => {
  it("finds the checkpoint that stands for a mile: the last one at or before it", async () => {
    const { checkpointAtMile } = await import("./driver");
    const first = routeB.checkpoints[0]!;
    const third = routeB.checkpoints[2]!;
    expect(checkpointAtMile(routeB, 0)).toBe(first);
    expect(checkpointAtMile(routeB, third.mile)).toBe(third);
    expect(checkpointAtMile(routeB, third.mile + 0.5)).toBe(third);
    expect(checkpointAtMile({ ...routeB, checkpoints: [] }, 5)).toBeNull();
  });

  it("finds the next pass ahead within range, the nearest first, never one already behind", async () => {
    const { nextHighPoint } = await import("./driver");
    const route = { ...routeB, high_points: [
      { name: "Behind Pass", elevation_ft: 5000, mile: 20 },
      { name: "Soon Pass", elevation_ft: 7000, mile: 90 },
      { name: null, elevation_ft: 9000, mile: 400 },
    ] };
    expect(nextHighPoint(route, 50)?.point.name).toBe("Soon Pass");
    expect(nextHighPoint(route, 50)?.inMi).toBe(40);
    expect(nextHighPoint(route, 50, 30)).toBeNull();
    expect(nextHighPoint(route, 90)?.inMi).toBe(0);
    expect(nextHighPoint(route, 300)?.point.elevation_ft).toBe(9000);
    expect(nextHighPoint({ ...routeB, high_points: [] }, 0)).toBeNull();
  });
});
