import type { LoadRule, RiskLevel, RiskScore } from "../api/types";
import { type MessageKey, t } from "../i18n";

/** Ordered from least to most severe. The index is the risk score. */
export const LEVELS: readonly RiskLevel[] = ["low", "moderate", "high", "severe", "no_travel"];

export interface LevelInfo {
  fill: string;
  badgeText: string;
  /** Heatmap alpha for this level. */
  alpha: number;
  /** Dot radius in px when the route is selected / not selected. */
  radiusSelected: number;
  radiusOther: number;
}

export const LEVEL_INFO: Readonly<Record<RiskLevel, LevelInfo>> = {
  low: { fill: "#0F766E", badgeText: "#FFFFFF", alpha: 0, radiusSelected: 4, radiusOther: 3 },
  moderate: { fill: "#F5C518", badgeText: "#111827", alpha: 0.4, radiusSelected: 5, radiusOther: 4 },
  high: { fill: "#EA6A0A", badgeText: "#111827", alpha: 0.45, radiusSelected: 6, radiusOther: 5 },
  severe: { fill: "#C0262D", badgeText: "#FFFFFF", alpha: 0.5, radiusSelected: 7, radiusOther: 6 },
  no_travel: { fill: "#5B1A8C", badgeText: "#FFFFFF", alpha: 0.6, radiusSelected: 8, radiusOther: 7 },
};

/** Every checkpoint dot has a white 1.5 px edge and, under it, a thin dark ring (4.8:1 over land), so Moderate yellow is never lost. */
export const DOT_STROKE = "#FFFFFF";
export const DOT_STROKE_WIDTH = 1.5;
export const DOT_RING = { color: "#0D1321", weight: 1, opacity: 0.6, offset: 1.5 } as const;

/** The level's name in the active language (`Low`, `Baixo`, `Sévère`...). */
export function levelLabel(level: RiskLevel): string {
  return t(`level.${level}` as MessageKey);
}
export function levelFill(level: RiskLevel): string {
  return LEVEL_INFO[level].fill;
}
export function badgeText(level: RiskLevel): string {
  return LEVEL_INFO[level].badgeText;
}
export function dotRadius(level: RiskLevel, selected: boolean): number {
  const i = LEVEL_INFO[level];
  return selected ? i.radiusSelected : i.radiusOther;
}
export function levelScore(level: RiskLevel): RiskScore {
  return LEVELS.indexOf(level) as RiskScore;
}
export function levelFromScore(score: number): RiskLevel {
  return LEVELS[Math.max(0, Math.min(4, Math.trunc(score)))] ?? "low";
}

/* ---- Mirror of the backend risk rules (backend/planner/domain/risk.py). Exact values, half-open bands. ---- */

export function windTableScore(mph: number): RiskScore {
  if (mph >= 55) return 4;
  if (mph >= 45) return 3;
  if (mph >= 35) return 2;
  if (mph >= 25) return 1;
  return 0;
}

export function rainScore(inHr: number): RiskScore {
  if (inHr > 1.0) return 4;
  if (inHr >= 0.5) return 3;
  if (inHr >= 0.25) return 2;
  if (inHr >= 0.1) return 1;
  return 0;
}

export function snowScore(inHr: number): RiskScore {
  if (inHr > 3.0) return 4;
  if (inHr >= 2.0) return 3;
  if (inHr >= 1.0) return 2;
  if (inHr >= 0.5) return 1;
  return 0;
}

export const windTableLevel = (mph: number): RiskLevel => levelFromScore(windTableScore(mph));
export const rainLevel = (inHr: number): RiskLevel => levelFromScore(rainScore(inHr));
export const snowLevel = (inHr: number): RiskLevel => levelFromScore(snowScore(inHr));

export interface Classification {
  level: RiskLevel;
  score: RiskScore;
  loadRule: LoadRule;
}

/** Lower edge of bands Moderate, High, Severe and No Travel for each variable (same cut-offs as the functions above). */
export const BAND_EDGES = {
  wind: [25, 35, 45, 55],
  rain: [0.1, 0.25, 0.5, 1.0],
  snow: [0.5, 1.0, 2.0, 3.0],
} as const satisfies Record<string, readonly number[]>;

/** Load above which the wind table level is raised one step (the rule that fired, by name). */
export const LOAD_LIMIT_LB: Readonly<Record<Exclude<LoadRule, "none">, number>> = {
  severe_wind_35_44_over_40000_lb: 40000,
  no_travel_wind_45_54_over_30000_lb: 30000,
};

/** Wind score after the load rules (they only raise it) and the rule that fired. */
export function windWithLoad(mph: number, weightLb: number): { score: RiskScore; rule: LoadRule } {
  const table = windTableScore(mph);
  if (table === 3 && weightLb > 30000) return { score: 4, rule: "no_travel_wind_45_54_over_30000_lb" };
  if (table === 2 && weightLb > 40000) return { score: 3, rule: "severe_wind_35_44_over_40000_lb" };
  return { score: table, rule: "none" };
}

/**
 * Checkpoint level from raw values: max(wind after load, rain, snow) by score.
 * Used to draw the heatmap; every decision still comes from the server.
 */
export function classify(windMph: number, rainInHr: number, snowInHr: number, weightLb: number): Classification {
  const w = windWithLoad(windMph, weightLb);
  const score = Math.max(w.score, rainScore(rainInHr), snowScore(snowInHr)) as RiskScore;
  return { level: levelFromScore(score), score, loadRule: w.rule };
}

/** Allocation-free variant for per-pixel use. */
export function classifyScore(windMph: number, rainInHr: number, snowInHr: number, weightLb: number): RiskScore {
  return Math.max(windWithLoad(windMph, weightLb).score, rainScore(rainInHr), snowScore(snowInHr)) as RiskScore;
}
