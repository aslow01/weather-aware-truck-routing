import { describe, expect, it } from "vitest";
import { hourlyWorst } from "./hourlyWorst";

describe("hourlyWorst", () => {
  it("maps the worst score of each hour to its level and keeps gaps as null", () => {
    expect(hourlyWorst(Int8Array.from([0, 1, 2, 3, 4, -1]))).toEqual(["low", "moderate", "high", "severe", "no_travel", null]);
  });
  it("is empty for no hours", () => {
    expect(hourlyWorst(new Int8Array(0))).toEqual([]);
  });
  it("clamps an out-of-range score to the worst level", () => {
    expect(hourlyWorst([9])).toEqual(["no_travel"]);
  });
});
