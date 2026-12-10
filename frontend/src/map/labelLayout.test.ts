import { describe, expect, it } from "vitest";
import { layoutLabels, type LabelRequest } from "./labelLayout";

const bounds = { w: 400, h: 300 };
const req = (id: string, w: number, candidates: Array<[number, number]>): LabelRequest => ({
  id,
  w,
  h: 20,
  candidates: candidates.map(([x, y]) => ({ x, y })),
});

describe("layoutLabels", () => {
  it("keeps the first candidate when nothing is in the way", () => {
    const out = layoutLabels([req("A", 100, [[200, 100]])], bounds, []);
    expect(out.get("A")).toBe(0);
  });

  it("moves a label that would overlap one with higher priority", () => {
    const out = layoutLabels(
      [req("C", 120, [[200, 100]]), req("A", 120, [[220, 105], [200, 220]])],
      bounds,
      [],
    );
    expect(out.get("C")).toBe(0);
    expect(out.get("A")).toBe(1);
  });

  it("skips candidates that would be clipped by the map edge", () => {
    const out = layoutLabels([req("A", 200, [[40, 100], [200, 100]])], bounds, []);
    expect(out.get("A")).toBe(1);
  });

  it("skips candidates under a map control", () => {
    const control = { x0: 330, y0: 0, x1: 400, y1: 120 };
    const out = layoutLabels([req("A", 100, [[330, 50], [200, 50]])], bounds, [control]);
    expect(out.get("A")).toBe(1);
  });

  it("hides a label that has no free candidate", () => {
    const out = layoutLabels(
      [req("C", 300, [[200, 100]]), req("A", 300, [[200, 105], [200, 110]])],
      bounds,
      [],
    );
    expect(out.get("C")).toBe(0);
    expect(out.get("A")).toBeNull();
  });

  it("still shows the highest-priority label when every candidate is clipped", () => {
    const out = layoutLabels([req("C", 500, [[200, 100]])], bounds, []);
    expect(out.get("C")).toBe(0);
  });
});
