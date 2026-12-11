/** Test helper: the recorded sample plan (never shipped: only test files import this). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PlanResponse, RiskLevel } from "../api/types";

export function samplePlan(): PlanResponse {
  const file = resolve(import.meta.dirname, "../../dev-samples/plan.json");
  return JSON.parse(readFileSync(file, "utf8")) as PlanResponse;
}

/** Same plan with one checkpoint changed (level and one weather value) — what a forecast update looks like. */
export function withCheckpoint(
  plan: PlanResponse,
  routeId: "A" | "B" | "C",
  index: number,
  patch: { level: RiskLevel; snow?: number; wind?: number; rain?: number },
): PlanResponse {
  const copy = structuredClone(plan);
  const route = copy.routes.find((r) => r.id === routeId);
  const cp = route?.checkpoints[index];
  if (!route || !cp) throw new Error("no such checkpoint");
  cp.level = patch.level;
  cp.levels.snow = patch.snow !== undefined ? patch.level : cp.levels.snow;
  cp.levels.wind = patch.wind !== undefined ? patch.level : cp.levels.wind;
  cp.levels.rain = patch.rain !== undefined ? patch.level : cp.levels.rain;
  if (patch.snow !== undefined) cp.weather.snow_in_hr = patch.snow;
  if (patch.wind !== undefined) cp.weather.wind_mph = patch.wind;
  if (patch.rain !== undefined) cp.weather.rain_in_hr = patch.rain;
  return copy;
}
