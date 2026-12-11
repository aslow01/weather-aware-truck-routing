/**
 * Heatmap color mapping.
 *
 * Pure, DOM-free. Colors and alphas come from `lib/risk.ts` (one palette in the app); this file adds the layer
 * logic: which band a raw value falls in for the Wind, Rain and Snow layers, the soft corridor edge, and the
 * labels of the dock scale.
 *
 * Units of the raw values (the units of the API arrays): wind in mph, rain and snow in in/hr x 1000. The strict
 * No Travel bounds of rain and snow therefore compare as `> 1000` and `> 3000` (1.0039 in/hr is 1003, No Travel).
 */
import type { RiskScore } from "../api/types";
import { t } from "../i18n";
import { formatDecimal } from "./format";
import { LEVELS, LEVEL_INFO, classifyScore, levelLabel, rainScore, snowScore, windTableScore } from "./risk";

export type HeatLayer = "risk" | "wind" | "rain" | "snow";

export const HEAT_LAYERS: readonly HeatLayer[] = ["risk", "wind", "rain", "snow"];

/** Name of a layer in the active language. */
export function layerLabel(layer: HeatLayer): string {
  return t(`heat.layer.${layer}`);
}

/** Share of the four surrounding nodes (c) at which the corridor edge starts and ends fading in. */
export const EDGE_FADE_START = 0.25;
export const EDGE_FADE_END = 1;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Level fill colors as 0-255 channels, indexed by score. */
export const LEVEL_RGB: readonly (readonly [number, number, number])[] = LEVELS.map((l) =>
  hexToRgb(LEVEL_INFO[l].fill),
);

/** Heatmap alpha per score (0, 0.40, 0.45, 0.50, 0.60): Low is calm, so it paints nothing. */
export const LEVEL_ALPHA: readonly number[] = LEVELS.map((l) => LEVEL_INFO[l].alpha);

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0-255, the value written to ImageData. */
  a: number;
}

export const TRANSPARENT: Readonly<Rgba> = Object.freeze({ r: 0, g: 0, b: 0, a: 0 });

/**
 * Alpha byte for a level at a coverage `c` (share of surrounding nodes with data in the slot).
 * `level alpha x smoothstep(0.25, 1, c)`, so the corridor edge fades softly.
 */
export function alphaByte(score: number, coverage = 1): number {
  const level = LEVEL_ALPHA[score];
  if (level === undefined) return 0;
  return Math.round(255 * level * smoothstep(EDGE_FADE_START, EDGE_FADE_END, coverage));
}

/** Level of a pixel for any layer, from the interpolated raw values. */
export function layerScore(
  layer: HeatLayer,
  windMph: number,
  rainX1000: number,
  snowX1000: number,
  weightLb: number,
): RiskScore {
  switch (layer) {
    case "risk":
      return classifyScore(windMph, rainX1000 / 1000, snowX1000 / 1000, weightLb);
    case "wind":
      return windTableScore(windMph);
    case "rain":
      return rainScore(rainX1000 / 1000);
    case "snow":
      return snowScore(snowX1000 / 1000);
  }
}

/** Color of a level at a coverage; transparent when the level is unknown. */
export function levelColor(score: number, coverage = 1): Rgba {
  const rgb = LEVEL_RGB[score];
  if (!rgb) return { ...TRANSPARENT };
  return { r: rgb[0], g: rgb[1], b: rgb[2], a: alphaByte(score, coverage) };
}

/**
 * Band color of one raw value for the Wind, Rain or Snow layer (no interpolation between stops).
 * A negative value (no data, `-1`) is transparent. The Risk layer needs three values and the load, so it is not
 * accepted here: use `layerScore`.
 */
export function bandColor(layer: "wind" | "rain" | "snow", value: number, coverage = 1): Rgba {
  if (!(value >= 0)) return { ...TRANSPARENT };
  const score = layerScore(layer, value, value, value, 0);
  return levelColor(score, coverage);
}

/** CSS color of a level at full strength, for the dock swatches. */
export function levelCss(score: number): string {
  return LEVEL_INFO[LEVELS[score] ?? "low"].fill;
}

export interface LayerScale {
  /** Unit shown after the labels (empty for Risk, which uses the level words). */
  unit: string;
  /** Five swatch labels, Low to No Travel. */
  labels: readonly string[];
}

/** Swatch labels of a layer's scale in the active language (decimal separator included). */
export function layerScale(layer: HeatLayer): LayerScale {
  const d = (n: number) => formatDecimal(n, 2);
  switch (layer) {
    case "risk":
      return { unit: "", labels: LEVELS.map((l) => levelLabel(l)) };
    case "wind":
      return { unit: "mph", labels: ["< 25", "25\u201334", "35\u201344", "45\u201354", "\u2265 55"] };
    case "rain":
      return { unit: "in/hr", labels: [`< ${d(0.1)}`, `${d(0.1)}\u2013${d(0.24)}`, `${d(0.25)}\u2013${d(0.49)}`, `${d(0.5)}\u2013${d(1)}`, `> ${d(1)}`] };
    case "snow":
      return { unit: "in/hr", labels: [`< ${d(0.5)}`, `${d(0.5)}\u2013${d(0.99)}`, `${d(1)}\u2013${d(1.99)}`, `${d(2)}\u2013${d(3)}`, `> ${d(3)}`] };
  }
}
