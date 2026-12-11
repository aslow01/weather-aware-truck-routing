/**
 * A compact copy of a plan: what the history, the watch diff, the fleet board and the driver view keep.
 * No geometry and no weather arrays; checkpoints carry only the level, the deciding variable and the three values.
 * `isPlanSnapshot` is the schema check for everything read back from storage.
 */
import type { ConditionKey, MilesByLevel, NwsAlert, PlanResponse, ReasonCode, RiskLevel, RouteAdvisory, RouteId, RouteOption, Scenario, Stop } from "../api/types";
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
  /** Detail the driver view shows (all optional: a snapshot saved before they existed has none). */
  tz?: string;
  temp_f?: number | null;
  feels_like_f?: number | null;
  condition?: ConditionKey | null;
  visibility_mi?: number | null;
}

/** What a saved route keeps of an NWS alert: enough to write its chip again. */
export type SnapNws = Pick<NwsAlert, "id" | "event" | "category" | "severity" | "headline" | "from_mi" | "to_mi" | "eta_from_utc" | "ends_utc" | "tz" | "url"> & { sender?: string; starts_utc?: string | null };

/** The made-up alerts of the demo storm name "Demo" as their sender; a saved plan keeps only that fact. */
export const DEMO_SENDER = "Demo";

/** A pass or summit on the route. */
export interface SnapHighPoint {
  name: string | null;
  elevation_ft: number;
  mile: number;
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
  arrival_tz?: string | null;
  after_dark_min?: number;
  advisories?: RouteAdvisory[];
  nws_alerts?: SnapNws[];
  high_points?: SnapHighPoint[];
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
      ...(c.tz ? { tz: c.tz } : {}),
      temp_f: c.weather.temp_f ?? null,
      feels_like_f: c.weather.feels_like_f ?? null,
      condition: c.weather.condition ?? null,
      visibility_mi: c.weather.visibility_mi ?? null,
    })),
    arrival_tz: r.arrival_tz ?? null,
    after_dark_min: r.after_dark_min ?? 0,
    advisories: (r.advisories ?? []).map((a) => ({ ...a, params: { ...a.params } }) as RouteAdvisory),
    nws_alerts: (r.nws_alerts ?? []).map((a) => ({
      id: a.id,
      event: a.event,
      category: a.category,
      severity: a.severity,
      headline: a.headline.slice(0, 200),
      ...(a.sender === DEMO_SENDER ? { sender: DEMO_SENDER } : {}),
      from_mi: a.from_mi,
      to_mi: a.to_mi,
      eta_from_utc: a.eta_from_utc,
      ...(a.starts_utc ? { starts_utc: a.starts_utc } : {}),
      ends_utc: a.ends_utc,
      tz: a.tz,
      url: a.url,
    })),
    high_points: (r.high_points ?? []).map((h) => ({ name: h.name, elevation_ft: h.elevation_ft, mile: h.mile })),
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
    isNum(x["snow"]) &&
    optText(x["tz"]) &&
    optNum(x["temp_f"]) &&
    optNum(x["feels_like_f"]) &&
    optNum(x["visibility_mi"]) &&
    (x["condition"] == null || (typeof x["condition"] === "string" && x["condition"].length <= 30))
  );
}

const optNum = (x: unknown): boolean => x === undefined || x === null || isNum(x);
const optText = (x: unknown): boolean => x === undefined || x === null || isText(x);

function isAdvisory(x: unknown): boolean {
  if (!isRecord(x) || !isNum(x["from_mi"]) || !isNum(x["to_mi"]) || !isIso(x["eta_from_utc"]) || !isIso(x["eta_to_utc"]) || !isRecord(x["params"])) return false;
  const p = x["params"];
  switch (x["code"]) {
    case "ice_possible":
      return optNum(p["temp_f"]);
    case "high_gusts":
      return isNum(p["gust_mph"]) && typeof p["light_load"] === "boolean" && isNum(p["weight_lb"]);
    case "low_visibility":
      return optNum(p["visibility_mi"]);
    case "snow_on_pass":
      return optText(p["name"]) && optNum(p["elevation_ft"]);
    case "non_interstate":
      return isText(p["road"]) && isNum(p["miles"]);
    default:
      return false;
  }
}

function isSnapNws(x: unknown): boolean {
  return (
    isRecord(x) &&
    optText(x["sender"]) &&
    isText(x["id"]) &&
    isText(x["event"]) &&
    isText(x["category"]) &&
    isText(x["severity"]) &&
    isText(x["headline"]) &&
    isNum(x["from_mi"]) &&
    isNum(x["to_mi"]) &&
    isIso(x["eta_from_utc"]) &&
    (x["ends_utc"] === null || isIso(x["ends_utc"])) &&
    (x["starts_utc"] === undefined || x["starts_utc"] === null || isIso(x["starts_utc"])) &&
    optText(x["tz"]) &&
    (x["url"] === null || (typeof x["url"] === "string" && /^https:\/\//.test(x["url"]) && x["url"].length <= 500))
  );
}

function isHighPoint(x: unknown): boolean {
  return isRecord(x) && (x["name"] === null || isText(x["name"])) && isNum(x["elevation_ft"]) && isNum(x["mile"]);
}

/** An optional list of saved extras: absent is fine; present, every entry has to pass. */
const optList = (x: unknown, check: (e: unknown) => boolean, max: number): boolean =>
  x === undefined || (Array.isArray(x) && x.length <= max && x.every(check));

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
    x["checkpoints"].every(isCheckpoint) &&
    optText(x["arrival_tz"]) &&
    optNum(x["after_dark_min"]) &&
    optList(x["advisories"], isAdvisory, 40) &&
    optList(x["nws_alerts"], isSnapNws, 40) &&
    optList(x["high_points"], isHighPoint, 20)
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
