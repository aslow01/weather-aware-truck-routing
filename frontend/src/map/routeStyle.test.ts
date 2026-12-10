import { describe, expect, it } from "vitest";
import { labelFraction, routeStyle } from "./routeStyle";

describe("route styles", () => {
  it("recommended: blue line 6 over a white casing 10 and a soft halo 14", () => {
    expect(routeStyle({ id: "B", recommended: true, selected: true, otherIndex: 0 })).toEqual({
      color: "#1D4ED8", weight: 6, opacity: 1, dashArray: null, lineCap: "round",
      halo: { color: "#0D1321", weight: 14, opacity: 0.1 },
      casing: { color: "#FFFFFF", weight: 10, opacity: 1 },
    });
  });
  it("others: slate, weight 4, opacity 0.9, dashes 10 8 and 2 8, a white casing 7, no halo", () => {
    const a = routeStyle({ id: "A", recommended: false, selected: false, otherIndex: 0 });
    const c = routeStyle({ id: "C", recommended: false, selected: false, otherIndex: 1 });
    expect(a).toMatchObject({
      color: "#475569", weight: 4, opacity: 0.9, dashArray: "10 8", halo: null,
      casing: { color: "#FFFFFF", weight: 7, opacity: 0.9 },
    });
    expect(c.dashArray).toBe("2 8");
  });
  it("selected other: dark, weight 6, casing 10 and the halo", () => {
    expect(routeStyle({ id: "A", recommended: false, selected: true, otherIndex: 0 })).toMatchObject({
      color: "#1E293B", weight: 6, halo: { weight: 14 }, casing: { weight: 10, opacity: 1 },
    });
  });
  it("labels sit at 40, 50 and 60 percent", () => {
    expect(["A", "B", "C"].map((i) => labelFraction(i as "A"))).toEqual([0.4, 0.5, 0.6]);
  });
});
