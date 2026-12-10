import { describe, expect, it } from "vitest";
import { labelFraction, routeStyle } from "./routeStyle";

describe("route styles", () => {
  it("recommended: blue, weight 6, white casing +3", () => {
    expect(routeStyle({ id: "B", recommended: true, selected: true, otherIndex: 0 })).toEqual({
      color: "#1D4ED8", weight: 6, opacity: 1, dashArray: null, casing: { color: "#FFFFFF", weight: 9 },
    });
  });
  it("others: slate, weight 4, opacity 0.85, dashes 10 8 and 2 8", () => {
    const a = routeStyle({ id: "A", recommended: false, selected: false, otherIndex: 0 });
    const c = routeStyle({ id: "C", recommended: false, selected: false, otherIndex: 1 });
    expect(a).toMatchObject({ color: "#475569", weight: 4, opacity: 0.85, dashArray: "10 8", casing: null });
    expect(c.dashArray).toBe("2 8");
  });
  it("selected other: dark, weight 6, casing", () => {
    expect(routeStyle({ id: "A", recommended: false, selected: true, otherIndex: 0 })).toMatchObject({
      color: "#1E293B", weight: 6, casing: { weight: 9 },
    });
  });
  it("labels sit at 40, 50 and 60 percent", () => {
    expect(["A", "B", "C"].map((i) => labelFraction(i as "A"))).toEqual([0.4, 0.5, 0.6]);
  });
});
