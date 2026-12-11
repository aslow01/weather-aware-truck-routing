/**
 * Weather heatmap raster. Pure and DOM-free, so Vitest runs it without a browser.
 *
 * `prepareHeatmap` runs once per response: typed arrays, the lattice grid, the Mercator raster index (active
 * pixels, their 4 surrounding nodes and bilinear weights) and `worstByHour`. `renderFrame` runs per slider step:
 * it interpolates the RAW wind, rain and snow of the nodes that have data in the slot, classifies each pixel with
 * the `lib/risk.ts` mirror (Risk layer) or by band (Wind, Rain, Snow layers) and writes RGBA into a reused buffer.
 * Colors are never blended, so no in-between level is invented.
 *
 * Why classifying on the client is safe: each variable is interpolated inside the range of its neighbors and risk
 * is monotone in each variable, so a pixel never shows a level above the worst node of that slot; the pixel at a
 * node equals the server `risk` exactly. The caption and every decision still come from the server data.
 *
 * Array units are the API ones: `risk` -1..4, `wind` mph, `rain` and `snow` in/hr x 1000, `-1` = no data.
 */
import type { HeatmapResponse, RiskScore } from "../api/types";
import { t } from "../i18n";
import { LEVELS, levelLabel } from "../lib/risk";
import { type HeatLayer, LEVEL_RGB, alphaByte, layerScore } from "../lib/heatColor";
import { formatSliderLabel } from "../lib/time";

/**
 * Raster pixels per lattice cell along each axis (7 px per cell).
 * The factor is odd on purpose: an even factor puts every node on a boundary between two pixels, so no pixel
 * could equal the server risk of a node (an invariant heatRaster.test.ts checks). An odd factor centers a pixel
 * on every node column; the node rows are snapped (see `rowV`). Seven keeps the corridor edge smooth and
 * `heat:draw` inside its budget (about 10,000 pixels for 200 nodes: p95 about 0.6 ms, 3.5 ms at 4x CPU throttle).
 */
export const PIXELS_PER_CELL = 7;

/** Guard against a corrupt response: raster pixels (a 3,000 mi trip is about 90,000). */
const MAX_RASTER_PIXELS = 2_000_000;

export class HeatmapDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeatmapDataError";
  }
}

export interface LatticeGrid {
  ni: number;
  nj: number;
  lat0: number;
  lon0: number;
  dlat: number;
  dlon: number;
}

export interface LatLngBoundsLike {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface PreparedHeatmap {
  hours: number;
  count: number;
  tz: string;
  weightLb: number;
  /** `start_utc` in ms; frame h is the slot starting at `startMs + h x stepMs`. */
  startMs: number;
  stepMs: number;
  /** Lattice spacing in miles (`cell.spacing_mi`), for `Cells about {s} mi wide.` */
  spacingMi: number;
  /** How far from the road the lattice reaches on each side, in miles (`cell.half_width_mi`). */
  halfWidthMi?: number;
  /** Node-major: node p, hour h at `p x hours + h`. */
  risk: Int8Array;
  wind: Int16Array;
  rain: Int16Array;
  snow: Int16Array;
  /** Highest server `risk` per hour over the nodes with data; -1 when no node has data. */
  worstByHour: Int8Array;
  /** Nodes without data (`risk` -1) per hour. */
  missingByHour: Uint16Array;
  grid: LatticeGrid;
  /** Edges of the lattice (cell edges, not node centers): where the raster is drawn. */
  bounds: LatLngBoundsLike;
  /** Raster size in pixels (`PIXELS_PER_CELL x nj` by `PIXELS_PER_CELL x ni`); 0 for an empty heatmap. */
  width: number;
  height: number;
  /** Lattice row coordinate of each raster row (row 0 is the north edge), snapped to a node row when within half a pixel. */
  rowV: Float64Array;
  /** Active pixels, ascending: offset `py x width + px`. */
  pixelOffset: Int32Array;
  /** 4 node indices per active pixel (-1 = none) and their bilinear weights. */
  pixelNodes: Int32Array;
  pixelWeights: Float64Array;
}

export function activePixelCount(p: PreparedHeatmap): number {
  return p.pixelOffset.length;
}

/* ------------------------------------------------------------------ */
/* Prepare once                                                        */
/* ------------------------------------------------------------------ */

const DEG = Math.PI / 180;
const mercY = (latDeg: number): number => Math.log(Math.tan(Math.PI / 4 + (latDeg * DEG) / 2));
const latFromMercY = (y: number): number => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / DEG;

function checkLength(name: string, arr: readonly number[], expected: number): void {
  if (arr.length !== expected) {
    throw new HeatmapDataError(`Heatmap field "${name}" has ${arr.length} values, expected ${expected}.`);
  }
}

export function prepareHeatmap(resp: HeatmapResponse): PreparedHeatmap {
  const { count, hours } = resp;
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(hours) || hours < 1) {
    throw new HeatmapDataError("Heatmap has an invalid size.");
  }
  checkLength("lat", resp.lat, count);
  checkLength("lon", resp.lon, count);
  for (const name of ["risk", "wind_mph", "rain_in_hr_x1000", "snow_in_hr_x1000"] as const) {
    checkLength(name, resp[name], count * hours);
  }

  const risk = Int8Array.from(resp.risk);
  const wind = Int16Array.from(resp.wind_mph);
  const rain = Int16Array.from(resp.rain_in_hr_x1000);
  const snow = Int16Array.from(resp.snow_in_hr_x1000);

  const worstByHour = new Int8Array(hours).fill(-1);
  const missingByHour = new Uint16Array(hours);
  for (let p = 0; p < count; p++) {
    for (let h = 0; h < hours; h++) {
      const r = risk[p * hours + h] ?? -1;
      if (r < 0) missingByHour[h] = (missingByHour[h] ?? 0) + 1;
      else if (r > (worstByHour[h] ?? -1)) worstByHour[h] = r;
    }
  }

  const { dlat, dlon } = resp.cell;
  const base = {
    hours,
    count,
    tz: resp.tz,
    weightLb: resp.weight_lb,
    startMs: Date.parse(resp.start_utc),
    stepMs: resp.step_s * 1000,
    spacingMi: resp.cell.spacing_mi,
    halfWidthMi: resp.cell.half_width_mi,
    risk,
    wind,
    rain,
    snow,
    worstByHour,
    missingByHour,
  };

  if (count === 0) {
    return {
      ...base,
      grid: { ni: 0, nj: 0, lat0: 0, lon0: 0, dlat, dlon },
      bounds: { south: 0, west: 0, north: 0, east: 0 },
      width: 0,
      height: 0,
      rowV: new Float64Array(0),
      pixelOffset: new Int32Array(0),
      pixelNodes: new Int32Array(0),
      pixelWeights: new Float64Array(0),
    };
  }
  if (!(dlat > 0) || !(dlon > 0)) throw new HeatmapDataError("Heatmap cell size is invalid.");

  // Lattice grid: lat0 = min(lat) - dlat/2, i = round((lat - lat0)/dlat - 0.5), same for lon.
  const lat0 = Math.min(...resp.lat) - dlat / 2;
  const lon0 = Math.min(...resp.lon) - dlon / 2;
  const nodeI = new Int32Array(count);
  const nodeJ = new Int32Array(count);
  let ni = 0;
  let nj = 0;
  for (let p = 0; p < count; p++) {
    const i = Math.round(((resp.lat[p] as number) - lat0) / dlat - 0.5);
    const j = Math.round(((resp.lon[p] as number) - lon0) / dlon - 0.5);
    nodeI[p] = i;
    nodeJ[p] = j;
    if (i + 1 > ni) ni = i + 1;
    if (j + 1 > nj) nj = j + 1;
  }
  const width = nj * PIXELS_PER_CELL;
  const height = ni * PIXELS_PER_CELL;
  if (width * height > MAX_RASTER_PIXELS) throw new HeatmapDataError("Heatmap lattice is too large.");

  const nodeAt = new Int32Array(ni * nj).fill(-1);
  for (let p = 0; p < count; p++) nodeAt[(nodeI[p] as number) * nj + (nodeJ[p] as number)] = p;

  const south = lat0;
  const north = lat0 + ni * dlat;
  const west = lon0;
  const east = lon0 + nj * dlon;

  // Mercator row map: rows evenly spaced in Web Mercator y between the north and south edges.
  const yN = mercY(north);
  const yS = mercY(south);
  const rawV = new Float64Array(height);
  for (let py = 0; py < height; py++) {
    const lat = latFromMercY(yN - ((py + 0.5) / height) * (yN - yS));
    rawV[py] = (lat - lat0) / dlat - 0.5;
  }
  // Snap a row onto a node row when the node lies within half a row of it, so the pixel at a node is exactly the node.
  const rowV = Float64Array.from(rawV);
  for (let py = 0; py < height; py++) {
    const v = rawV[py] as number;
    const neighbor = rawV[py + 1 < height ? py + 1 : py - 1];
    const spacing = neighbor === undefined ? Infinity : Math.abs(neighbor - v);
    const nearest = Math.round(v);
    if (Math.abs(v - nearest) <= spacing / 2) rowV[py] = nearest;
  }

  const R2 = 2 * PIXELS_PER_CELL;
  const offsets = new Int32Array(width * height);
  const nodes = new Int32Array(width * height * 4);
  const weights = new Float64Array(width * height * 4);
  let k = 0;
  const cand = [0, 0, 0, 0];
  const candW = [0, 0, 0, 0];
  for (let py = 0; py < height; py++) {
    const v = rowV[py] as number;
    const i0 = Math.floor(v);
    const fi = v - i0;
    for (let px = 0; px < width; px++) {
      // u = (px + 0.5) / R - 0.5 in node units, in exact integer arithmetic: a node column gives fj = 0 exactly.
      const num = 2 * px + 1 - PIXELS_PER_CELL;
      const j0 = Math.floor(num / R2);
      const fj = (num - j0 * R2) / R2;
      cand[0] = i0 >= 0 && i0 < ni && j0 >= 0 && j0 < nj ? (nodeAt[i0 * nj + j0] as number) : -1;
      cand[1] = i0 >= 0 && i0 < ni && j0 + 1 < nj ? (nodeAt[i0 * nj + j0 + 1] as number) : -1;
      cand[2] = i0 + 1 >= 0 && i0 + 1 < ni && j0 >= 0 && j0 < nj ? (nodeAt[(i0 + 1) * nj + j0] as number) : -1;
      cand[3] = i0 + 1 >= 0 && i0 + 1 < ni && j0 + 1 >= 0 && j0 + 1 < nj ? (nodeAt[(i0 + 1) * nj + j0 + 1] as number) : -1;
      candW[0] = (1 - fi) * (1 - fj);
      candW[1] = (1 - fi) * fj;
      candW[2] = fi * (1 - fj);
      candW[3] = fi * fj;
      let any = false;
      for (let s = 0; s < 4; s++) {
        if ((cand[s] as number) >= 0 && (candW[s] as number) > 0) any = true;
      }
      if (!any) continue;
      offsets[k] = py * width + px;
      for (let s = 0; s < 4; s++) {
        const present = (cand[s] as number) >= 0 && (candW[s] as number) > 0;
        nodes[k * 4 + s] = present ? (cand[s] as number) : -1;
        weights[k * 4 + s] = present ? (candW[s] as number) : 0;
      }
      k++;
    }
  }

  return {
    ...base,
    grid: { ni, nj, lat0, lon0, dlat, dlon },
    bounds: { south, west, north, east },
    width,
    height,
    rowV,
    pixelOffset: offsets.slice(0, k),
    pixelNodes: nodes.slice(0, k * 4),
    pixelWeights: weights.slice(0, k * 4),
  };
}

/* ------------------------------------------------------------------ */
/* Per frame                                                           */
/* ------------------------------------------------------------------ */

/** Result slots of `interpolatePixel`. */
export interface Interpolated {
  /** Sum of the weights of the nodes that have data in the slot (0..1). */
  c: number;
  wind: number;
  /** in/hr x 1000 */
  rain: number;
  /** in/hr x 1000 */
  snow: number;
}

/**
 * Bilinear interpolation of the raw variables of active pixel `k` at `hour`, over the nodes with data only
 * (`sum w v / c`, written as `v0 + sum w (v - v0) / c` so equal neighbors give exactly that value: no rounding drift
 * across a band bound). Returns false (and `out.c = 0`) when no node has data.
 */
export function interpolatePixel(p: PreparedHeatmap, hour: number, k: number, out: Interpolated): boolean {
  const { pixelNodes, pixelWeights, risk, wind, rain, snow, hours } = p;
  let c = 0;
  let have = false;
  let w0 = 0;
  let r0 = 0;
  let s0 = 0;
  let dw = 0;
  let dr = 0;
  let ds = 0;
  for (let s = 0; s < 4; s++) {
    const node = pixelNodes[k * 4 + s] as number;
    if (node < 0) continue;
    const idx = node * hours + hour;
    if ((risk[idx] as number) < 0) continue;
    const w = pixelWeights[k * 4 + s] as number;
    const wi = wind[idx] as number;
    const ri = rain[idx] as number;
    const si = snow[idx] as number;
    if (!have) {
      have = true;
      w0 = wi;
      r0 = ri;
      s0 = si;
    }
    c += w;
    dw += w * (wi - w0);
    dr += w * (ri - r0);
    ds += w * (si - s0);
  }
  if (!have) {
    out.c = out.wind = out.rain = out.snow = 0;
    return false;
  }
  out.c = Math.min(1, c);
  out.wind = w0 + dw / c;
  out.rain = r0 + dr / c;
  out.snow = s0 + ds / c;
  return true;
}

/** RGBA buffer of the right size for a prepared heatmap (zeros = transparent). */
export function createFrameBuffer(p: PreparedHeatmap): Uint8ClampedArray<ArrayBuffer> {
  return new Uint8ClampedArray(p.width * p.height * 4);
}

/**
 * Fill `out` with the frame for `(layer, hour)`. Only active pixels are written; the rest stay transparent.
 * `out` must come from `createFrameBuffer` (or have the same length) and may be reused between frames.
 */
export function renderFrame(p: PreparedHeatmap, layer: HeatLayer, hour: number, out: Uint8ClampedArray): void {
  const h = clampHour(hour, p.hours - 1);
  const tmp: Interpolated = { c: 0, wind: 0, rain: 0, snow: 0 };
  const n = p.pixelOffset.length;
  for (let k = 0; k < n; k++) {
    const o = (p.pixelOffset[k] as number) * 4;
    if (!interpolatePixel(p, h, k, tmp)) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      continue;
    }
    const score = layerScore(layer, tmp.wind, tmp.rain, tmp.snow, p.weightLb);
    const a = alphaByte(score, tmp.c);
    const rgb = LEVEL_RGB[score] as readonly [number, number, number];
    out[o] = rgb[0];
    out[o + 1] = rgb[1];
    out[o + 2] = rgb[2];
    out[o + 3] = a;
  }
}

/* ------------------------------------------------------------------ */
/* Lookups (tests and tooling)                                         */
/* ------------------------------------------------------------------ */

/** Index of the active pixel at raster `(px, py)`, or -1 when the pixel is outside the corridor. */
export function findActivePixel(p: PreparedHeatmap, px: number, py: number): number {
  const target = py * p.width + px;
  let lo = 0;
  let hi = p.pixelOffset.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = p.pixelOffset[mid] as number;
    if (v === target) return mid;
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Raster pixel centered on lattice node `node` (the pixel whose value is exactly that node's). */
export function nodePixel(p: PreparedHeatmap, node: number): { px: number; py: number } | null {
  if (node < 0 || node >= p.count) return null;
  for (let k = 0; k < p.pixelOffset.length; k++) {
    for (let s = 0; s < 4; s++) {
      if (p.pixelNodes[k * 4 + s] === node && p.pixelWeights[k * 4 + s] === 1) {
        const off = p.pixelOffset[k] as number;
        return { px: off % p.width, py: Math.floor(off / p.width) };
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Data accessors, caption, label and frame selection                  */
/* ------------------------------------------------------------------ */

export type HeatVariable = "risk" | "wind" | "rain" | "snow";

/** Value of a node at an hour in display units (rain and snow in in/hr), or null for no data. */
export function nodeValue(p: PreparedHeatmap, variable: HeatVariable, node: number, hour: number): number | null {
  const idx = node * p.hours + hour;
  if (node < 0 || node >= p.count || hour < 0 || hour >= p.hours) return null;
  if ((p.risk[idx] as number) < 0) return null;
  switch (variable) {
    case "risk":
      return p.risk[idx] as number;
    case "wind":
      return p.wind[idx] as number;
    case "rain":
      return (p.rain[idx] as number) / 1000;
    case "snow":
      return (p.snow[idx] as number) / 1000;
  }
}

export interface WorstCaption {
  /** Highest server risk of the frame, or null when no node has data. */
  score: RiskScore | null;
  someMissing: boolean;
  /** `Worst in corridor: Severe`, `... Severe (some areas have no data)` or `No forecast data for this hour.` */
  text: string;
}


/** Caption of an hour from the server `risk` array. */
export function worstCaption(p: PreparedHeatmap, hour: number): WorstCaption {
  const h = clampHour(hour, p.hours - 1);
  const worst = p.worstByHour[h] ?? -1;
  const someMissing = (p.missingByHour[h] ?? 0) > 0;
  if (worst < 0) return { score: null, someMissing: true, text: t("heat.noData") };
  const label = levelLabel(LEVELS[worst] ?? "low");
  const text = `${t("heat.worstLabel")} ${label}${someMissing ? ` ${t("heat.someMissing")}` : ""}`;
  return { score: worst as RiskScore, someMissing, text };
}

/** Start of the slot of frame `hour`, in ms. */
export function slotStartMs(p: Pick<PreparedHeatmap, "startMs" | "stepMs">, hour: number): number {
  return p.startMs + hour * p.stepMs;
}

/** `+12 h after departure · Fri, Dec 11, 4:00 AM MST` (also at 0). */
export function sliderLabel(p: Pick<PreparedHeatmap, "startMs" | "tz">, hour: number): string {
  return formatSliderLabel(p.startMs, hour, p.tz);
}

/** `aria-valuetext` of the slider: label + `. Worst in corridor: {Level}.` */
export function sliderValueText(p: PreparedHeatmap, hour: number): string {
  const caption = worstCaption(p, hour).text;
  return `${sliderLabel(p, hour)}. ${caption}${caption.endsWith(".") ? "" : "."}`;
}

/** True when the route arrives after the last frame's slot ends (`arrival_utc > start_utc + 49 h`). */
export function tripContinuesAfterLastFrame(
  p: Pick<PreparedHeatmap, "startMs" | "stepMs" | "hours">,
  arrivalUtc: string | null | undefined,
): boolean {
  if (!arrivalUtc) return false;
  const arrival = Date.parse(arrivalUtc);
  return Number.isFinite(arrival) && arrival > p.startMs + p.hours * p.stepMs;
}

/* ---- frame selection (slider, keys, Play) ---- */

export const PLAY_STEP_MS = 400;
export const PAGE_STEP_HOURS = 6;

export function clampHour(hour: number, maxHour: number): number {
  if (!Number.isFinite(hour)) return 0;
  return Math.min(maxHour, Math.max(0, Math.trunc(hour)));
}

/** Hour after a slider key press (arrows +-1, PageUp +6, PageDown -6, Home 0, End max), or null for other keys. */
export function hourForKey(key: string, hour: number, maxHour: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clampHour(hour + 1, maxHour);
    case "ArrowLeft":
    case "ArrowDown":
      return clampHour(hour - 1, maxHour);
    case "PageUp":
      return clampHour(hour + PAGE_STEP_HOURS, maxHour);
    case "PageDown":
      return clampHour(hour - PAGE_STEP_HOURS, maxHour);
    case "Home":
      return 0;
    case "End":
      return maxHour;
    default:
      return null;
  }
}

/** Hour Play starts from: at the last frame it restarts from 0. */
export function playStartHour(hour: number, maxHour: number): number {
  return hour >= maxHour ? 0 : hour;
}

/** One Play tick: next hour, and whether Play stops there (at the last frame). */
export function playTick(hour: number, maxHour: number): { hour: number; done: boolean } {
  const next = clampHour(hour + 1, maxHour);
  return { hour: next, done: next >= maxHour };
}
