import { describe, expect, it } from "vitest";
import {
  layerScale,
  LEVEL_ALPHA,
  LEVEL_RGB,
  alphaByte,
  bandColor,
  layerScore,
  levelColor,
  smoothstep,
} from "./heatColor";

const MODERATE = levelColor(1);
const SEVERE = levelColor(3);
const NO_TRAVEL = levelColor(4);

describe("heatColor: band colors of the Wind, Rain and Snow layers", () => {
  it("uses the v1.1 palette and level alphas", () => {
    expect(LEVEL_RGB).toEqual([
      [0x0f, 0x76, 0x6e],
      [0xf5, 0xc5, 0x18],
      [0xea, 0x6a, 0x0a],
      [0xc0, 0x26, 0x2d],
      [0x5b, 0x1a, 0x8c],
    ]);
    expect(LEVEL_ALPHA).toEqual([0, 0.4, 0.45, 0.5, 0.6]);
  });

  it("wind 25 is the Moderate color at alpha 0.40; no interpolation between stops", () => {
    const c = bandColor("wind", 25);
    expect(c).toEqual({ r: 0xf5, g: 0xc5, b: 0x18, a: Math.round(0.4 * 255) });
    expect(bandColor("wind", 24.999).a).toBe(0);
    expect(bandColor("wind", 24.999).g).toBe(0x76);
  });

  it("wind band edges", () => {
    const score = (w: number) => layerScore("wind", w, 0, 0, 0);
    expect([0, 24.9, 25, 34.9, 35, 44.9, 45, 54.9, 55, 90].map(score)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("rain 1.00 (1000) is Severe and 1.003 (1003) is No Travel", () => {
    expect(bandColor("rain", 1000)).toEqual(SEVERE);
    expect(bandColor("rain", 1003)).toEqual(NO_TRAVEL);
    expect(bandColor("rain", 1000.0001)).toEqual(NO_TRAVEL);
    expect(bandColor("rain", 99.9).a).toBe(alphaByte(0));
    expect(bandColor("rain", 100)).toEqual(MODERATE);
    expect(bandColor("rain", 250)).toEqual(levelColor(2));
    expect(bandColor("rain", 500)).toEqual(SEVERE);
  });

  it("snow 3.00 (3000) is Severe and 3.003 (3003) is No Travel", () => {
    expect(bandColor("snow", 3000)).toEqual(SEVERE);
    expect(bandColor("snow", 3003)).toEqual(NO_TRAVEL);
    expect(bandColor("snow", 499)).toEqual(levelColor(0));
    expect(bandColor("snow", 500)).toEqual(MODERATE);
    expect(bandColor("snow", 1000)).toEqual(levelColor(2));
    expect(bandColor("snow", 2000)).toEqual(SEVERE);
  });

  it("-1 (no data) is transparent in every single-variable layer", () => {
    for (const layer of ["wind", "rain", "snow"] as const) {
      expect(bandColor(layer, -1)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    }
  });

  it("alphas of the five levels at full coverage", () => {
    expect([0, 1, 2, 3, 4].map((s) => alphaByte(s))).toEqual([0, 102, 115, 128, 153]);
  });
});

describe("corridor edge fade", () => {
  it("smoothstep is 0 below the start, 1 above the end, 0.5 in the middle", () => {
    expect(smoothstep(0.25, 1, 0)).toBe(0);
    expect(smoothstep(0.25, 1, 0.25)).toBe(0);
    expect(smoothstep(0.25, 1, 1)).toBe(1);
    expect(smoothstep(0.25, 1, 2)).toBe(1);
    expect(smoothstep(0.25, 1, 0.625)).toBeCloseTo(0.5, 12);
  });

  it("alpha scales with the coverage and vanishes for c <= 0.25", () => {
    expect(alphaByte(4, 0)).toBe(0);
    expect(alphaByte(4, 0.25)).toBe(0);
    expect(alphaByte(4, 0.625)).toBe(Math.round(255 * 0.6 * 0.5));
    expect(alphaByte(4, 1)).toBe(153);
    expect(alphaByte(9, 1)).toBe(0);
  });
});

describe("Risk layer: layerScore applies the load rules", () => {
  it("wind 50 mph: Severe up to 30,000 lb, No Travel above", () => {
    expect(layerScore("risk", 50, 0, 0, 30000)).toBe(3);
    expect(layerScore("risk", 50, 0, 0, 30001)).toBe(4);
  });

  it("the Wind layer ignores the load (it shows the raw variable)", () => {
    expect(layerScore("wind", 50, 0, 0, 45000)).toBe(3);
  });

  it("takes the max of wind, rain and snow, with x1000 arrays", () => {
    expect(layerScore("risk", 10, 1003, 0, 35000)).toBe(4);
    expect(layerScore("risk", 10, 1000, 0, 35000)).toBe(3);
    expect(layerScore("risk", 10, 0, 3003, 35000)).toBe(4);
    expect(layerScore("risk", 10, 120, 600, 35000)).toBe(1);
  });
});

describe("scale labels", () => {
  it("has five labels per layer with the units of the layer", () => {
    for (const l of (["risk", "wind", "rain", "snow"] as const).map(layerScale)) expect(l.labels).toHaveLength(5);
    expect(layerScale("risk").labels).toEqual(["Low", "Moderate", "High", "Severe", "No Travel"]);
    expect(layerScale("wind").labels[4]).toBe("\u2265 55");
    expect(layerScale("wind").unit).toBe("mph");
    expect(layerScale("rain").labels[3]).toBe("0.50\u20131.00");
    expect(layerScale("snow").unit).toBe("in/hr");
  });
});
