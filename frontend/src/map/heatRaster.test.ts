import { describe, expect, it } from "vitest";
import type { HeatmapResponse } from "../api/types";
import { LEVEL_ALPHA, LEVEL_RGB, alphaByte, layerScore } from "../lib/heatColor";
import { classifyScore } from "../lib/risk";
import {
  HeatmapDataError,
  PIXELS_PER_CELL,
  activePixelCount,
  clampHour,
  createFrameBuffer,
  findActivePixel,
  hourForKey,
  interpolatePixel,
  nodePixel,
  nodeValue,
  playStartHour,
  playTick,
  prepareHeatmap,
  renderFrame,
  sliderLabel,
  sliderValueText,
  tripContinuesAfterLastFrame,
  worstCaption,
  type Interpolated,
  type PreparedHeatmap,
} from "./heatRaster";

const DLAT = 0.3;
const DLON = 0.4;
const LAT_BASE = 40;
const LON_BASE = -105;

interface Node {
  i: number;
  j: number;
  /** per hour: [wind, rain x1000, snow x1000] or null for no data */
  frames: ([number, number, number] | null)[];
}

function makeResponse(nodes: Node[], hours: number, weightLb = 35000, latBase = LAT_BASE): HeatmapResponse {
  const sorted = [...nodes].sort((a, b) => a.i - b.i || a.j - b.j);
  const risk: number[] = [];
  const wind: number[] = [];
  const rain: number[] = [];
  const snow: number[] = [];
  for (const n of sorted) {
    for (let h = 0; h < hours; h++) {
      const f = n.frames[h] ?? null;
      if (f === null) {
        risk.push(-1);
        wind.push(-1);
        rain.push(-1);
        snow.push(-1);
      } else {
        risk.push(classifyScore(f[0], f[1] / 1000, f[2] / 1000, weightLb));
        wind.push(f[0]);
        rain.push(f[1]);
        snow.push(f[2]);
      }
    }
  }
  return {
    start_utc: "2026-12-10T23:00:00Z",
    hours,
    step_s: 3600,
    tz: "America/Denver",
    weight_lb: weightLb,
    cell: { dlat: DLAT, dlon: DLON, spacing_mi: 21, half_width_mi: 42 },
    count: sorted.length,
    lat: sorted.map((n) => latBase + (n.i + 0.5) * DLAT),
    lon: sorted.map((n) => LON_BASE + (n.j + 0.5) * DLON),
    risk,
    wind_mph: wind,
    rain_in_hr_x1000: rain,
    snow_in_hr_x1000: snow,
    meta: { mode: "fixture", weather_source: "synthetic", generated_at: "2026-12-10T15:00:00Z", timings_ms: {} },
  };
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomFrame(rand: () => number): [number, number, number] {
  // Dense around the bounds so classes change from node to node.
  const winds = [10, 24, 25, 34, 35, 44, 45, 54, 55, 62];
  const rains = [0, 99, 100, 249, 250, 499, 500, 1000, 1003, 1400];
  const snows = [0, 499, 500, 999, 1000, 1999, 2000, 3000, 3003, 4000];
  const pick = <T,>(a: T[]): T => a[Math.floor(rand() * a.length)] as T;
  return [pick(winds), pick(rains), pick(snows)];
}

function fullLattice(ni: number, nj: number, hours: number, f: (i: number, j: number, h: number) => ([number, number, number] | null)): Node[] {
  const nodes: Node[] = [];
  for (let i = 0; i < ni; i++) {
    for (let j = 0; j < nj; j++) {
      nodes.push({ i, j, frames: Array.from({ length: hours }, (_, h) => f(i, j, h)) });
    }
  }
  return nodes;
}

function pixelRgba(buf: Uint8ClampedArray, p: PreparedHeatmap, px: number, py: number): number[] {
  const o = (py * p.width + px) * 4;
  return [buf[o] as number, buf[o + 1] as number, buf[o + 2] as number, buf[o + 3] as number];
}

describe("prepareHeatmap: lattice and typed arrays", () => {
  const resp = makeResponse(fullLattice(2, 3, 4, (i, j, h) => [i * 10 + j + h, 0, 0]), 4);
  const p = prepareHeatmap(resp);

  it("rebuilds the lattice grid from lat, lon and cell", () => {
    expect(p.grid.ni).toBe(2);
    expect(p.grid.nj).toBe(3);
    expect(p.grid.lat0).toBeCloseTo(LAT_BASE, 9);
    expect(p.grid.lon0).toBeCloseTo(LON_BASE, 9);
    expect(p.bounds.south).toBeCloseTo(LAT_BASE, 9);
    expect(p.bounds.north).toBeCloseTo(LAT_BASE + 2 * DLAT, 9);
    expect(p.bounds.west).toBeCloseTo(LON_BASE, 9);
    expect(p.bounds.east).toBeCloseTo(LON_BASE + 3 * DLON, 9);
    expect(p.width).toBe(3 * PIXELS_PER_CELL);
    expect(p.height).toBe(2 * PIXELS_PER_CELL);
  });

  it("converts to typed arrays and keeps the values", () => {
    expect(p.risk).toBeInstanceOf(Int8Array);
    expect(p.wind).toBeInstanceOf(Int16Array);
    expect(p.rain).toBeInstanceOf(Int16Array);
    expect(p.snow).toBeInstanceOf(Int16Array);
    expect(Array.from(p.wind)).toEqual(resp.wind_mph);
    expect(Array.from(p.risk)).toEqual(resp.risk);
    expect(p.startMs).toBe(Date.parse("2026-12-10T23:00:00Z"));
    expect(p.stepMs).toBe(3_600_000);
  });

  it("keeps rain and snow x1000 integers, exact", () => {
    const r = prepareHeatmap(makeResponse([{ i: 0, j: 0, frames: [[10, 1003, 3003]] }], 1));
    expect(r.rain[0]).toBe(1003);
    expect(r.snow[0]).toBe(3003);
  });

  it("rejects arrays of the wrong length and bad sizes", () => {
    expect(() => prepareHeatmap({ ...resp, wind_mph: resp.wind_mph.slice(1) })).toThrow(HeatmapDataError);
    expect(() => prepareHeatmap({ ...resp, lat: resp.lat.slice(1) })).toThrow(HeatmapDataError);
    expect(() => prepareHeatmap({ ...resp, hours: 0 })).toThrow(HeatmapDataError);
    expect(() => prepareHeatmap({ ...resp, cell: { ...resp.cell, dlat: 0 } })).toThrow(HeatmapDataError);
  });

  it("accepts an empty heatmap (no crash, nothing to draw, no data caption)", () => {
    const e = prepareHeatmap(makeResponse([], 49));
    expect(e.count).toBe(0);
    expect(e.width).toBe(0);
    expect(activePixelCount(e)).toBe(0);
    const buf = createFrameBuffer(e);
    expect(() => renderFrame(e, "risk", 12, buf)).not.toThrow();
    expect(worstCaption(e, 12).text).toBe("No forecast data for this hour.");
  });
});

describe("Mercator row map", () => {
  it("spaces rows evenly in Mercator y, so latitude steps shrink toward the north", () => {
    const nodes = fullLattice(60, 2, 1, () => [0, 0, 0]);
    const p = prepareHeatmap(makeResponse(nodes, 1, 35000, 25));
    const H = p.height;
    const north = (p.rowV[0] as number) - (p.rowV[10] as number);
    const south = (p.rowV[H - 11] as number) - (p.rowV[H - 1] as number);
    expect(north).toBeGreaterThan(0);
    expect(south).toBeGreaterThan(north);
    // Row 0 starts at the north edge, the last row ends at the south edge.
    expect(p.rowV[0] as number).toBeGreaterThan(59);
    expect(p.rowV[H - 1] as number).toBeLessThan(0.1);
    for (let py = 1; py < H; py++) expect(p.rowV[py] as number).toBeLessThan(p.rowV[py - 1] as number);
  });
});

describe("bilinear interpolation of the raw variables", () => {
  it("reproduces a linear field exactly on interior pixels (4 nodes with data, c = 1)", () => {
    // wind = 10 j + 20 i; the interpolated wind equals the field at the pixel's lattice coordinates.
    const p = prepareHeatmap(makeResponse(fullLattice(2, 2, 1, (i, j) => [10 * j + 20 * i, 0, 0]), 1));
    const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
    let checked = 0;
    for (let py = 0; py < p.height; py++) {
      const v = p.rowV[py] as number;
      if (v < 0 || v > 1) continue;
      for (let px = 0; px < p.width; px++) {
        const u = (px + 0.5) / PIXELS_PER_CELL - 0.5;
        if (u < 0 || u > 1) continue;
        const k = findActivePixel(p, px, py);
        expect(k).toBeGreaterThanOrEqual(0);
        expect(interpolatePixel(p, 0, k, out)).toBe(true);
        expect(out.c).toBeCloseTo(1, 12);
        expect(out.wind).toBeCloseTo(10 * u + 20 * v, 9);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("interpolates rain and snow as x1000 values", () => {
    const p = prepareHeatmap(
      makeResponse(
        [
          { i: 0, j: 0, frames: [[0, 0, 0]] },
          { i: 0, j: 1, frames: [[0, 1000, 2000]] },
        ],
        1,
      ),
    );
    const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
    // Two pixels to the right of node 0 (row snapped onto the node row): t = 2 / PIXELS_PER_CELL of the way to node 1.
    const start = nodePixel(p, 0) as { px: number; py: number };
    const t = 2 / PIXELS_PER_CELL;
    const k = findActivePixel(p, start.px + 2, start.py);
    interpolatePixel(p, 0, k, out);
    expect(out.rain).toBeCloseTo(1000 * t, 9);
    expect(out.snow).toBeCloseTo(2000 * t, 9);
  });

  it("equal neighbors give exactly that value, so a band bound never drifts (rain 1.000 stays Severe)", () => {
    const hours = 2;
    const p = prepareHeatmap(
      makeResponse(
        fullLattice(4, 4, hours, (_i, _j, h) => (h === 0 ? [35, 1000, 3000] : [34, 100, 500]) as [number, number, number] | null),
        hours,
      ),
    );
    const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
    const buf = createFrameBuffer(p);
    for (let h = 0; h < hours; h++) {
      for (let k = 0; k < activePixelCount(p); k++) {
        interpolatePixel(p, h, k, out);
        const expected = h === 0 ? [35, 1000, 3000] : [34, 100, 500];
        expect([out.wind, out.rain, out.snow]).toEqual(expected);
      }
    }
    renderFrame(p, "rain", 0, buf);
    const severe = LEVEL_RGB[3] as readonly number[];
    for (let k = 0; k < activePixelCount(p); k++) {
      const o = (p.pixelOffset[k] as number) * 4;
      expect([buf[o], buf[o + 1], buf[o + 2]]).toEqual(severe);
    }
  });
});

describe("heatRaster: node pixel, outside the corridor, a -1 node", () => {
  it("the pixel at a node has exactly the node's values and class (random fields, all hours)", () => {
    const rand = rng(915);
    const hours = 6;
    const weights = [20000, 35000, 45000];
    for (const weightLb of weights) {
      // Sparse corridor on a 6 x 7 lattice, some -1 slots.
      const nodes: Node[] = [];
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 7; j++) {
          if (rand() < 0.45) continue;
          nodes.push({ i, j, frames: Array.from({ length: hours }, () => (rand() < 0.15 ? null : randomFrame(rand))) });
        }
      }
      const resp = makeResponse(nodes, hours, weightLb);
      const p = prepareHeatmap(resp);
      const buf = createFrameBuffer(p);
      const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
      for (let h = 0; h < hours; h++) {
        for (let n = 0; n < p.count; n++) {
          const pos = nodePixel(p, n);
          expect(pos).not.toBeNull();
          const k = findActivePixel(p, (pos as { px: number }).px, (pos as { py: number }).py);
          const idx = n * hours + h;
          const present = (p.risk[idx] as number) >= 0;
          expect(interpolatePixel(p, h, k, out)).toBe(present);
          if (!present) continue;
          expect(out.c).toBe(1);
          expect([out.wind, out.rain, out.snow]).toEqual([p.wind[idx], p.rain[idx], p.snow[idx]]);
          expect(layerScore("risk", out.wind, out.rain, out.snow, weightLb)).toBe(p.risk[idx]);
          renderFrame(p, "risk", h, buf);
          const px = pos as { px: number; py: number };
          const rgba = pixelRgba(buf, p, px.px, px.py);
          const score = p.risk[idx] as number;
          expect(rgba).toEqual([...(LEVEL_RGB[score] as readonly number[]), alphaByte(score, 1)]);
        }
      }
    }
  });

  it("a pixel never shows a level above the worst node around it", () => {
    const rand = rng(77);
    const hours = 8;
    const weightLb = 45000;
    const nodes = fullLattice(5, 6, hours, () => (rand() < 0.1 ? null : randomFrame(rand)));
    const p = prepareHeatmap(makeResponse(nodes, hours, weightLb));
    const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
    let checked = 0;
    for (let h = 0; h < hours; h++) {
      for (let k = 0; k < activePixelCount(p); k++) {
        if (!interpolatePixel(p, h, k, out)) continue;
        const scores: number[] = [];
        for (let s = 0; s < 4; s++) {
          const node = p.pixelNodes[k * 4 + s] as number;
          if (node < 0) continue;
          const r = p.risk[node * hours + h] as number;
          if (r >= 0) scores.push(r);
        }
        const pixel = layerScore("risk", out.wind, out.rain, out.snow, weightLb);
        expect(pixel).toBeLessThanOrEqual(Math.max(...scores));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("pixels outside the corridor stay transparent and are not active", () => {
    // Diagonal corridor: cells (0,0) and (2,2) only.
    const nodes: Node[] = [
      { i: 0, j: 0, frames: [[60, 0, 0]] },
      { i: 2, j: 2, frames: [[60, 0, 0]] },
    ];
    const p = prepareHeatmap(makeResponse(nodes, 1));
    expect(p.grid.ni).toBe(3);
    expect(p.grid.nj).toBe(3);
    const buf = createFrameBuffer(p);
    renderFrame(p, "risk", 0, buf);
    // Cell (i = 0, j = 2): bottom right, far from both nodes.
    const px = 2 * PIXELS_PER_CELL + 2;
    const py = p.height - 3;
    expect(findActivePixel(p, px, py)).toBe(-1);
    expect(pixelRgba(buf, p, px, py)).toEqual([0, 0, 0, 0]);
    // Pixels at the nodes are drawn.
    const a = nodePixel(p, 0) as { px: number; py: number };
    expect(pixelRgba(buf, p, a.px, a.py)[3]).toBe(alphaByte(4, 1));
    expect(activePixelCount(p)).toBeLessThan(p.width * p.height / 2);
  });

  it("a node with -1 is left out: its pixel is transparent, neighbors fade, nothing crashes", () => {
    const nodes = fullLattice(3, 3, 2, (i, j, h) => (h === 1 && i === 1 && j === 1 ? null : [60, 0, 0]));
    const p = prepareHeatmap(makeResponse(nodes, 2));
    const buf = createFrameBuffer(p);
    const mid = nodes.findIndex((n) => n.i === 1 && n.j === 1);
    const pos = nodePixel(p, mid) as { px: number; py: number };

    renderFrame(p, "risk", 0, buf);
    expect(pixelRgba(buf, p, pos.px, pos.py)[3]).toBe(alphaByte(4, 1));

    renderFrame(p, "risk", 1, buf);
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([0, 0, 0, 0]);
    // One column to the right c = 1 / PIXELS_PER_CELL, below the fade start (0.25): still transparent.
    expect(1 / PIXELS_PER_CELL).toBeLessThan(0.25);
    expect(pixelRgba(buf, p, pos.px + 1, pos.py)[3]).toBe(0);
    // Three columns: c = 3 / PIXELS_PER_CELL, so the pixel fades in but stays weaker than a node with data.
    const out: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
    const k = findActivePixel(p, pos.px + 3, pos.py);
    interpolatePixel(p, 1, k, out);
    expect(out.c).toBeCloseTo(3 / PIXELS_PER_CELL, 9);
    expect(out.wind).toBe(60);
    const faded = pixelRgba(buf, p, pos.px + 3, pos.py)[3] as number;
    expect(faded).toBeGreaterThan(0);
    expect(faded).toBeLessThan(alphaByte(4, 1));
  });

  it("every node -1 in a slot: the whole frame is transparent", () => {
    const nodes = fullLattice(2, 2, 2, (_i, _j, h) => (h === 1 ? null : [60, 0, 0]));
    const p = prepareHeatmap(makeResponse(nodes, 2));
    const buf = createFrameBuffer(p);
    renderFrame(p, "risk", 0, buf);
    expect(buf.some((v) => v !== 0)).toBe(true);
    renderFrame(p, "risk", 1, buf);
    expect(buf.every((v) => v === 0)).toBe(true);
  });
});

describe("renderFrame layers and buffer reuse", () => {
  const nodes = fullLattice(2, 2, 2, (_i, _j, h) => (h === 0 ? [50, 300, 100] : [20, 0, 0]));
  const p = prepareHeatmap(makeResponse(nodes, 2, 35000));
  const pos = nodePixel(p, 0) as { px: number; py: number };

  it("Risk applies the load rules; Wind shows the raw band", () => {
    const buf = createFrameBuffer(p);
    renderFrame(p, "risk", 0, buf);
    // wind 50 over 30,000 lb: No Travel
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([...(LEVEL_RGB[4] as readonly number[]), alphaByte(4)]);
    renderFrame(p, "wind", 0, buf);
    // wind 50: Severe band
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([...(LEVEL_RGB[3] as readonly number[]), alphaByte(3)]);
    renderFrame(p, "rain", 0, buf);
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([...(LEVEL_RGB[2] as readonly number[]), alphaByte(2)]);
    renderFrame(p, "snow", 0, buf);
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([...(LEVEL_RGB[0] as readonly number[]), alphaByte(0)]);
  });

  it("reuses the same buffer between frames and clamps the hour", () => {
    const buf = createFrameBuffer(p);
    renderFrame(p, "risk", 0, buf);
    renderFrame(p, "risk", 1, buf);
    expect(pixelRgba(buf, p, pos.px, pos.py)).toEqual([...(LEVEL_RGB[0] as readonly number[]), alphaByte(0)]);
    const again = createFrameBuffer(p);
    renderFrame(p, "risk", 99, again);
    expect(Array.from(again)).toEqual(Array.from(buf));
    expect(LEVEL_ALPHA[0]).toBe(0);
  });
});

describe("caption and data accessors", () => {
  const hours = 4;
  const frames = (...f: ([number, number, number] | null)[]) => f;
  const nodes: Node[] = [
    { i: 0, j: 0, frames: frames([10, 0, 0], [50, 0, 0], null, null) },
    { i: 0, j: 1, frames: frames([10, 0, 0], [30, 0, 0], [30, 0, 0], null) },
  ];
  const p = prepareHeatmap(makeResponse(nodes, hours, 20000));

  it("reads node-major values at p x hours + h, rain and snow back to in/hr", () => {
    const rainy = prepareHeatmap(makeResponse([{ i: 0, j: 0, frames: [[12, 250, 1200]] }], 1));
    expect(nodeValue(rainy, "wind", 0, 0)).toBe(12);
    expect(nodeValue(rainy, "rain", 0, 0)).toBe(0.25);
    expect(nodeValue(rainy, "snow", 0, 0)).toBe(1.2);
    expect(nodeValue(p, "risk", 1, 1)).toBe(1);
    expect(nodeValue(p, "wind", 0, 1)).toBe(50);
    expect(nodeValue(p, "risk", 0, 2)).toBeNull();
    expect(nodeValue(p, "risk", 5, 0)).toBeNull();
  });

  it("worstByHour is the max server risk ignoring -1", () => {
    expect(Array.from(p.worstByHour)).toEqual([0, 3, 1, -1]);
    expect(Array.from(p.missingByHour)).toEqual([0, 0, 1, 2]);
  });

  it("builds the caption of the dock", () => {
    expect(worstCaption(p, 0).text).toBe("Worst in corridor: Low");
    expect(worstCaption(p, 1).text).toBe("Worst in corridor: Severe");
    expect(worstCaption(p, 1).score).toBe(3);
    expect(worstCaption(p, 2).text).toBe("Worst in corridor: Moderate (some areas have no data)");
    expect(worstCaption(p, 2).someMissing).toBe(true);
    expect(worstCaption(p, 3).text).toBe("No forecast data for this hour.");
    expect(worstCaption(p, 3).score).toBeNull();
  });

  it("uses the server risk, not a client reclassification, for the caption", () => {
    const resp = makeResponse([{ i: 0, j: 0, frames: [[10, 0, 0]] }], 1);
    resp.risk[0] = 4; // the server says No Travel; the caption follows it
    expect(worstCaption(prepareHeatmap(resp), 0).text).toBe("Worst in corridor: No Travel");
  });
});

describe("slider label and aria-valuetext", () => {
  const base = { startMs: Date.parse("2026-12-10T23:00:00Z"), stepMs: 3_600_000, tz: "America/Denver" };

  it("labels hour 0 and 12 in the trip zone", () => {
    expect(sliderLabel(base, 0)).toBe("+0 h after departure \u00b7 Thu, Dec 10, 4:00 PM MST");
    expect(sliderLabel(base, 12)).toBe("+12 h after departure \u00b7 Fri, Dec 11, 4:00 AM MST");
  });

  it("follows daylight saving time", () => {
    const spring = { startMs: Date.parse("2027-03-14T07:00:00Z"), stepMs: 3_600_000, tz: "America/Denver" };
    expect(sliderLabel(spring, 3)).toBe("+3 h after departure \u00b7 Sun, Mar 14, 4:00 AM MDT");
  });

  it("aria-valuetext is the label plus the worst-in-corridor caption", () => {
    const nodes: Node[] = [{ i: 0, j: 0, frames: [[10, 0, 0], [50, 0, 0], null] }];
    const resp = { ...makeResponse(nodes, 3, 20000), tz: "America/Denver" };
    const p = prepareHeatmap(resp);
    expect(sliderValueText(p, 1)).toBe(
      "+1 h after departure \u00b7 Thu, Dec 10, 5:00 PM MST. Worst in corridor: Severe.",
    );
    expect(sliderValueText(p, 2)).toBe("+2 h after departure \u00b7 Thu, Dec 10, 6:00 PM MST. No forecast data for this hour.");
  });
});

describe("frame selection: keys, Play", () => {
  it("clamps hours to 0..max", () => {
    expect(clampHour(-3, 48)).toBe(0);
    expect(clampHour(77, 48)).toBe(48);
    expect(clampHour(12.9, 48)).toBe(12);
    expect(clampHour(Number.NaN, 48)).toBe(0);
  });

  it("maps the slider keys", () => {
    expect(hourForKey("ArrowRight", 10, 48)).toBe(11);
    expect(hourForKey("ArrowUp", 10, 48)).toBe(11);
    expect(hourForKey("ArrowLeft", 10, 48)).toBe(9);
    expect(hourForKey("ArrowDown", 0, 48)).toBe(0);
    expect(hourForKey("PageUp", 10, 48)).toBe(16);
    expect(hourForKey("PageDown", 10, 48)).toBe(4);
    expect(hourForKey("PageUp", 45, 48)).toBe(48);
    expect(hourForKey("PageDown", 3, 48)).toBe(0);
    expect(hourForKey("Home", 30, 48)).toBe(0);
    expect(hourForKey("End", 30, 48)).toBe(48);
    expect(hourForKey("Tab", 30, 48)).toBeNull();
    expect(hourForKey("a", 30, 48)).toBeNull();
  });

  it("Play advances one hour per tick and stops at the last frame; Play at the end restarts from 0", () => {
    expect(playTick(0, 48)).toEqual({ hour: 1, done: false });
    expect(playTick(46, 48)).toEqual({ hour: 47, done: false });
    expect(playTick(47, 48)).toEqual({ hour: 48, done: true });
    expect(playTick(48, 48)).toEqual({ hour: 48, done: true });
    expect(playStartHour(48, 48)).toBe(0);
    expect(playStartHour(20, 48)).toBe(20);
  });

  it("detects a trip that continues after the last frame", () => {
    const p = { startMs: Date.parse("2026-12-10T23:00:00Z"), stepMs: 3_600_000, hours: 49 };
    // start + 49 h = 2026-12-13T00:00:00Z
    expect(tripContinuesAfterLastFrame(p, "2026-12-13T00:00:00Z")).toBe(false);
    expect(tripContinuesAfterLastFrame(p, "2026-12-13T00:01:00Z")).toBe(true);
    expect(tripContinuesAfterLastFrame(p, "2026-12-11T08:00:00Z")).toBe(false);
    expect(tripContinuesAfterLastFrame(p, null)).toBe(false);
    expect(tripContinuesAfterLastFrame(p, "garbage")).toBe(false);
  });
});

describe("budget (smoke): a full 200-node frame renders quickly", () => {
  it("renders 49 frames of a 200-node lattice under a generous bound", () => {
    const rand = rng(950);
    const nodes: Node[] = [];
    for (let i = 0; i < 14; i++) {
      for (let j = 0; j < 15; j++) {
        if (nodes.length < 200) nodes.push({ i, j, frames: Array.from({ length: 49 }, () => randomFrame(rand)) });
      }
    }
    const p = prepareHeatmap(makeResponse(nodes, 49));
    const buf = createFrameBuffer(p);
    const t0 = performance.now();
    for (let h = 0; h < 49; h++) renderFrame(p, "risk", h, buf);
    const perFrame = (performance.now() - t0) / 49;
    expect(activePixelCount(p)).toBeGreaterThan(3000);
    expect(perFrame).toBeLessThan(10);
  });
});
