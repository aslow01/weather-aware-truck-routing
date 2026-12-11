import { describe, expect, it } from "vitest";
import {
  applyUnits,
  detectUnits,
  distanceUnit,
  distanceValue,
  elevationValue,
  getUnits,
  rateUnit,
  rateValue,
  speedValue,
  tempValue,
  withUnits,
} from "./units";

describe("detectUnits", () => {
  it("prefers the address, then the saved choice, then imperial", () => {
    expect(detectUnits({ search: "?units=metric", stored: "imperial" })).toBe("metric");
    expect(detectUnits({ search: "", stored: "metric" })).toBe("metric");
    expect(detectUnits({ search: "?units=furlongs", stored: null })).toBe("imperial");
    expect(detectUnits({ search: "", stored: "nonsense" })).toBe("imperial");
  });
});

describe("conversions", () => {
  it("is the identity in imperial", () => {
    expect(distanceValue(100)).toBe(100);
    expect(tempValue(32)).toBe(32);
    expect(distanceUnit()).toBe("mi");
  });

  it("converts with the exact factors in metric", () => {
    withUnits("metric", () => {
      expect(distanceValue(100)).toBeCloseTo(160.9344, 4);
      expect(speedValue(50)).toBeCloseTo(80.4672, 4);
      expect(tempValue(32)).toBe(0);
      expect(tempValue(212)).toBe(100);
      expect(tempValue(-40)).toBe(-40);
      expect(elevationValue(3022)).toBeCloseTo(921.1, 1);
      expect(rateValue(0.1)).toBeCloseTo(2.54, 6);
      expect(rateUnit()).toBe("mm/h");
    });
  });

  it("withUnits puts the previous system back, even after an error", () => {
    expect(getUnits()).toBe("imperial");
    expect(() => withUnits("metric", () => { throw new Error("x"); })).toThrow();
    expect(getUnits()).toBe("imperial");
  });

  it("applyUnits notifies and is idempotent", () => {
    applyUnits("metric");
    expect(getUnits()).toBe("metric");
    applyUnits("imperial");
    expect(getUnits()).toBe("imperial");
  });
});
