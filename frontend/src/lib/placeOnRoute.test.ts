import { describe, expect, it } from "vitest";
import { type DecodedRoute } from "./polyline";
import { ON_ROUTE_MI, fitGroup, placeFit, preferAhead } from "./placeOnRoute";

/** A straight road due east along latitude 40, 1 mile per 0.0188 degrees of longitude. */
const MI_PER_DEG_LON = Math.cos((40 * Math.PI) / 180) * 69;
const lonAt = (mile: number) => -105 + mile / MI_PER_DEG_LON;
const road: DecodedRoute = {
  points: [
    [40, lonAt(0)],
    [40, lonAt(50)],
    [40, lonAt(100)],
  ],
  cumMiles: [0, 50, 100],
};
const northMi = (mi: number) => 40 + mi / 69;

describe("placeFit", () => {
  it("a place on the road ahead of the stop is on route and ahead", () => {
    const fit = placeFit(road, { lat: 40, lon: lonAt(60) }, 40);
    expect(fit?.onRoute).toBe(true);
    expect(fit?.ahead).toBe(true);
    expect(fit?.alongMi).toBeCloseTo(60, 1);
    expect(fit?.offMi).toBeLessThan(0.01);
  });

  it("a place 9 mi north of the road is off route, with the distance measured to the road", () => {
    const fit = placeFit(road, { lat: northMi(9), lon: lonAt(70) }, 40);
    expect(fit?.onRoute).toBe(false);
    expect(fit?.offMi).toBeCloseTo(9, 1);
    expect(fit?.alongMi).toBeCloseTo(70, 1);
  });

  it("a place before the stop is behind", () => {
    expect(placeFit(road, { lat: 40, lon: lonAt(20) }, 40)?.ahead).toBe(false);
    // one mile of slack: a place at the stop itself still counts as ahead
    expect(placeFit(road, { lat: 40, lon: lonAt(39.5) }, 40)?.ahead).toBe(true);
  });

  it("the edge of 'on route'", () => {
    expect(placeFit(road, { lat: northMi(ON_ROUTE_MI - 0.05), lon: lonAt(10) }, 0)?.onRoute).toBe(true);
    expect(placeFit(road, { lat: northMi(ON_ROUTE_MI + 0.2), lon: lonAt(10) }, 0)?.onRoute).toBe(false);
  });

  it("past the ends of the road the nearest point is the end", () => {
    expect(placeFit(road, { lat: 40, lon: lonAt(130) }, 0)?.alongMi).toBeCloseTo(100, 1);
  });

  it("a route without a line gives nothing", () => {
    expect(placeFit({ points: [], cumMiles: [] }, { lat: 40, lon: -105 }, 0)).toBeNull();
  });
});

describe("preferAhead", () => {
  const a = { name: "behind", lon: lonAt(10), lat: 40 };
  const b = { name: "off", lon: lonAt(60), lat: northMi(9) };
  const c = { name: "ahead", lon: lonAt(80), lat: 40 };
  const fitOf = (p: { lat: number; lon: number }) => placeFit(road, p, 40);

  it("puts the road ahead first, then off-road ahead, then behind, keeping the nearest-first order inside a group", () => {
    expect(preferAhead([a, b, c], fitOf).map((p) => p.name)).toEqual(["ahead", "off", "behind"]);
    const c2 = { name: "ahead2", lon: lonAt(90), lat: 40 };
    expect(preferAhead([c2, c, b], fitOf).map((p) => p.name)).toEqual(["ahead2", "ahead", "off"]);
  });

  it("a place that cannot be placed counts as off-road ahead", () => {
    expect(fitGroup(null)).toBe(1);
  });
});
