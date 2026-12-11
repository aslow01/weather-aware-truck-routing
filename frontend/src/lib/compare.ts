/** Side-by-side figures for two routes (or the recommended route of two saved plans). Pure numbers; text is built by the view. */
import type { MilesByLevel, RiskLevel, RouteId } from "../api/types";
import { LEVELS } from "./risk";
import type { PlanSnapshot, SnapRoute } from "./snapshot";

export interface LevelMiles {
  level: RiskLevel;
  miles: number;
}

/** The `count` most severe levels that have miles, most severe first. */
export function topLevels(miles: MilesByLevel, count: number): LevelMiles[] {
  return [...LEVELS]
    .reverse()
    .filter((level) => miles[level] > 0 && level !== "low")
    .slice(0, count)
    .map((level) => ({ level, miles: miles[level] }));
}

export interface RouteMetrics {
  id: RouteId;
  worst: RiskLevel;
  milesByLevel: MilesByLevel;
  avgRisk: number;
  durationS: number;
  distanceMi: number;
  arrivalUtc: string;
  breaks: number;
  rests: number;
  /** USD, or null when no cost model is wired in. */
  estCost: number | null;
}

export function routeMetrics(route: SnapRoute, estCost: number | null): RouteMetrics {
  return {
    id: route.id,
    worst: route.max_level,
    milesByLevel: route.miles_by_level,
    avgRisk: route.avg_risk,
    durationS: route.duration_s,
    distanceMi: route.distance_mi,
    arrivalUtc: route.arrival_utc,
    breaks: route.stops.filter((s) => s.kind === "break_30min").length,
    rests: route.stops.filter((s) => s.kind === "rest_10h").length,
    estCost,
  };
}

export interface MetricDeltas {
  durationS: number;
  distanceMi: number;
  avgRisk: number;
  estCost: number | null;
}

/** Second column relative to the first. */
export function metricDeltas(first: RouteMetrics, second: RouteMetrics): MetricDeltas {
  return {
    durationS: second.durationS - first.durationS,
    distanceMi: second.distanceMi - first.distanceMi,
    avgRisk: second.avgRisk - first.avgRisk,
    estCost: first.estCost !== null && second.estCost !== null ? second.estCost - first.estCost : null,
  };
}

/** Recommended route versus the one ranked second; null when the plan has a single route. */
export function defaultRoutePair(plan: PlanSnapshot): [RouteId, RouteId] | null {
  if (plan.routes.length < 2) return null;
  const sorted = [...plan.routes].sort((a, b) => a.rank - b.rank);
  const first = sorted.find((r) => r.id === plan.recommended) ?? sorted[0];
  const second = sorted.find((r) => r.id !== first?.id);
  return first && second ? [first.id, second.id] : null;
}
