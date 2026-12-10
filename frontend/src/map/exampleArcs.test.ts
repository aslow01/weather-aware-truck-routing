import { describe, expect, it } from "vitest";
import { EXAMPLE_PLACES, arcPoints, exampleArc } from "./exampleArcs";

describe("example arcs", () => {
  it("starts and ends exactly on the two places, with 32 samples", () => {
    const arc = exampleArc("Denver, CO", "Salt Lake City, UT");
    expect(arc).not.toBeNull();
    expect(arc?.points).toHaveLength(32);
    expect(arc?.points[0]).toEqual(EXAMPLE_PLACES["Denver, CO"]);
    expect(arc?.points[31]).toEqual(EXAMPLE_PLACES["Salt Lake City, UT"]);
  });
  it("bulges to the north of the straight line, whichever way the trip runs", () => {
    for (const [a, b] of [
      [EXAMPLE_PLACES["Denver, CO"]!, EXAMPLE_PLACES["Salt Lake City, UT"]!],
      [EXAMPLE_PLACES["Salt Lake City, UT"]!, EXAMPLE_PLACES["Denver, CO"]!],
      [EXAMPLE_PLACES["Chicago, IL"]!, EXAMPLE_PLACES["Minneapolis, MN"]!],
    ] as const) {
      const mid = arcPoints(a, b)[15]!;
      const straightLat = a[0] + (b[0] - a[0]) * (15 / 31);
      expect(mid[0]).toBeGreaterThan(straightLat);
    }
  });
  it("gives no arc for a place that is not in the table", () => {
    expect(exampleArc("Atlantis, ZZ", "Denver, CO")).toBeNull();
  });
});
