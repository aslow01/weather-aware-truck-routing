/**
 * A compact copy of a plan: what the history, the watch diff, the fleet board and the driver view keep.
 * No geometry and no weather arrays; checkpoints carry only the level, the deciding variable and the three values.
 * `isPlanSnapshot` is the schema check for everything read back from storage.
 */
import type { MilesByLevel, PlanResponse, ReasonCode, RiskLevel, RouteId, RouteOption, Scenario, Stop } from "../api/types";
import { LEVELS, levelScore } from "./risk";
import { isRecord } from "./store";
import { isCoordinates } from "./validation";

export type Variable = "wind" | "rain" | "snow";
export const VARIABLES: readonly Variable[] = ["wind", "rain", "snow"];

export interface SnapCheckpoint {
  mile: number;
  eta_utc: string;
  level: RiskLevel;
  /** The variable with the highest level here (wind after the load rule); wind wins a tie. */
  variable: Variable;
  wind: number;
  rain: number;
  snow: number;
}

export interface SnapRoute {
  id: RouteId;
  rank: number;
  recommended: boolean;
  distance_mi: number;
  duration_s: number;
  departure_utc: string;
  arrival_utc: string;
  stops: Stop[];
  miles_by_level: MilesByLevel;
  avg_risk: number;
  max_level: RiskLevel;
  checkpoints: SnapCheckpoint[];
}

export interface PlanSnapshot {
  /** Client clock, ms, when the plan was fetched. */
  savedAt: number;
  /** The exact `/api/plan` query, so the plan can be fetched again. */
  query: string;
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  tz: string;
  departure_utc: string;
  weight_lb: number;
  interval_mi: number;
  scenario: Scenario;
  recommended: RouteId;
  reason_code: ReasonCode;
  routes: SnapRoute[];
}

const REASON_CODES: readonly ReasonCode[] = [
  "only_route",
  "fewest_no_travel_miles",
  "fewest_severe_miles",
  "fewest_high_miles",
  "lowest_avg_risk",
  "shortest_time",
  "shortest_distance",
  "tie",
];

/** First segment of a place label ("Denver, Colorado, United States" → "Denver"); coordinates stay as typed. */
export function shortPlace(query: string, label: string, lat: number, lon: number): string {
  if (isCoordinates(query.trim())) return `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  const first = label.split(",")[0]?.trim();
  return first ? first : label;
}

export function decidingVariable(levels: { wind: RiskLevel; rain: RiskLevel; snow: RiskLevel }): Variable {
  let best: Variable = "wind";
  for (const v of VARIABLES) if (levelScore(levels[v]) > levelScore(levels[best])) best = v;
  return best;
}

function snapRoute(r: RouteOption): SnapRoute {
  return {
    id: r.id,
    rank: r.rank,
    recommended: r.recommended,
    distance_mi: r.distance_mi,
    duration_s: r.duration_s,
    departure_utc: r.departure_utc,
    arrival_utc: r.arrival_utc,
    stops: r.stops.map((s) => ({ ...s })),
    miles_by_level: { ...r.summary.miles_by_level },
    avg_risk: r.summary.avg_risk,
    max_level: r.summary.max_level,
    checkpoints: r.checkpoints.map((c) => ({
      mile: c.mile,
      eta_utc: c.eta_utc,
      level: c.level,
      variable: decidingVariable(c.levels),
      wind: c.weather.wind_mph,
      rain: c.weather.rain_in_hr,
      snow: c.weather.snow_in_hr,
    })),
  };
}

export function snapshotFromPlan(plan: PlanResponse, query: string, savedAt: number): PlanSnapshot {
  const o = plan.request.origin;
  const d = plan.request.destination;
  return {
    savedAt,
    query,
    from: shortPlace(o.query, o.label, o.lat, o.lon),
    to: shortPlace(d.query, d.label, d.lat, d.lon),
    fromLabel: o.label,
    toLabel: d.label,
    tz: plan.request.tz,
    departure_utc: plan.request.departure_utc,
    weight_lb: plan.request.weight_lb,
    interval_mi: plan.request.interval_mi,
    scenario: plan.request.scenario,
    recommended: plan.recommendation.route_id,
    reason_code: plan.recommendation.reason_code,
    routes: plan.routes.map(snapRoute),
  };
}

/** The history keeps the summary only: the checkpoints are what makes a snapshot big. */
export function withoutCheckpoints(s: PlanSnapshot): PlanSnapshot {
  return { ...s, routes: s.routes.map((r) => ({ ...r, checkpoints: [] })) };
}

export function tripTitle(s: Pick<PlanSnapshot, "from" | "to">): string {
  return `${s.from} → ${s.to}`;
}

export function recommendedRoute(s: PlanSnapshot): SnapRoute | undefined {
  return s.routes.find((r) => r.id === s.recommended);
}

/** The worst level over the recommended route (what the fleet board shows per trip). */
export function worstLevel(s: PlanSnapshot): RiskLevel {
  return recommendedRoute(s)?.max_level ?? "low";
}

/* ---------------- schema check (storage is untrusted) ---------------- */

const MAX_TEXT = 300;
const MAX_ROUTES = 3;
const MAX_CHECKPOINTS = 400;
const MAX_STOPS = 60;

const isText = (x: unknown): x is string => typeof x === "string" && x.length <= MAX_TEXT;
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isIso = (x: unknown): x is string => typeof x === "string" && x.length <= 40 && Number.isFinite(Date.parse(x));
const isLevel = (x: unknown): x is RiskLevel => typeof x === "string" && (LEVELS as readonly string[]).includes(x);
const isRouteId = (x: unknown): x is RouteId => x === "A" || x === "B" || x === "C";

function isMiles(x: unknown): x is MilesByLevel {
  return isRecord(x) && LEVELS.every((l) => isNum(x[l]));
}

function isStop(x: unknown): x is Stop {
  return isRecord(x) && (x["kind"] === "break_30min" || x["kind"] === "rest_10h") && isNum(x["mile"]) && isIso(x["start_utc"]) && isNum(x["duration_s"]);
}

function isCheckpoint(x: unknown): x is SnapCheckpoint {
  return (
    isRecord(x) &&
    isNum(x["mile"]) &&
    isIso(x["eta_utc"]) &&
    isLevel(x["level"]) &&
    (x["variable"] === "wind" || x["variable"] === "rain" || x["variable"] === "snow") &&
    isNum(x["wind"]) &&
    isNum(x["rain"]) &&
    isNum(x["snow"])
  );
}

function isSnapRoute(x: unknown): x is SnapRoute {
  return (
    isRecord(x) &&
    isRouteId(x["id"]) &&
    isNum(x["rank"]) &&
    typeof x["recommended"] === "boolean" &&
    isNum(x["distance_mi"]) &&
    isNum(x["duration_s"]) &&
    isIso(x["departure_utc"]) &&
    isIso(x["arrival_utc"]) &&
    Array.isArray(x["stops"]) &&
    x["stops"].length <= MAX_STOPS &&
    x["stops"].every(isStop) &&
    isMiles(x["miles_by_level"]) &&
    isNum(x["avg_risk"]) &&
    isLevel(x["max_level"]) &&
    Array.isArray(x["checkpoints"]) &&
    x["checkpoints"].length <= MAX_CHECKPOINTS &&
    x["checkpoints"].every(isCheckpoint)
  );
}

export function isPlanSnapshot(x: unknown): x is PlanSnapshot {
  if (!isRecord(x)) return false;
  if (!isNum(x["savedAt"]) || !isText(x["query"]) || x["query"].length === 0) return false;
  if (!isText(x["from"]) || !isText(x["to"]) || !isText(x["fromLabel"]) || !isText(x["toLabel"]) || !isText(x["tz"])) return false;
  if (!isIso(x["departure_utc"]) || !isNum(x["weight_lb"]) || !isNum(x["interval_mi"])) return false;
  if (x["scenario"] !== "live" && x["scenario"] !== "demo") return false;
  if (!isRouteId(x["recommended"]) || !REASON_CODES.includes(x["reason_code"] as ReasonCode)) return false;
  const routes = x["routes"];
  if (!Array.isArray(routes) || routes.length === 0 || routes.length > MAX_ROUTES || !routes.every(isSnapRoute)) return false;
  return routes.some((r) => (r as SnapRoute).id === x["recommended"]);
}
