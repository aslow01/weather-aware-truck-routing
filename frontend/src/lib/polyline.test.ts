import { describe, expect, it } from "vitest";
import { decodePolyline, prepareGeometry, positionAtMile, vertexAtFraction } from "./polyline";

describe("polyline", () => {
  it("decodes the reference polyline", () => {
    const pts = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(pts).toHaveLength(3);
    const want = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]];
    pts.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(want[i]![0]!, 5);
      expect(p[1]).toBeCloseTo(want[i]![1]!, 5);
    });
  });
  it("decodes the empty string", () => {
    expect(decodePolyline("")).toEqual([]);
  });
});

describe("prepared geometry", () => {
  const g = prepareGeometry("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 400);
  it("scales cumulative miles to the route distance", () => {
    expect(g.cumMiles[0]).toBe(0);
    expect(g.cumMiles[2]).toBeCloseTo(400, 6);
  });
  it("finds positions by mile and clamps", () => {
    expect(positionAtMile(g, -5)).toEqual(g.points[0]);
    expect(positionAtMile(g, 999)).toEqual(g.points[2]);
    const mid = positionAtMile(g, g.cumMiles[1] as number);
    expect(mid[0]).toBeCloseTo(40.7, 5);
  });
  it("picks the label vertex", () => {
    expect(vertexAtFraction(g, 0.5)).toBeDefined();
  });
});
