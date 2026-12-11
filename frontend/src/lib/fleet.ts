/**
 * Fleet board (dispatcher view): a handful of saved trips with a truck and a driver each.
 * "Dispatcher" and "driver" are views of the same data, not accounts. Everything here is fictitious demo data
 * kept in this browser. Pure functions; the board component owns fetching and rendering.
 */
import type { ConditionKey, ExampleTrip, RiskLevel } from "../api/types";
import { type ChipKind, routeChips } from "./advisories";
import { formatTemp } from "./format";
import { historyId } from "./history";
import { levelScore } from "./risk";
import { type Rates, softenedCondition } from "./precip";
import { conditionRank, precipLabel } from "./weatherText";
import { t } from "../i18n";
import { type PlanSnapshot, isPlanSnapshot, recommendedRoute, worstLevel } from "./snapshot";
import { type JsonStore, type KeyValueStorage, createJsonStore, isRecord } from "./store";
import { HOUR_MS, localToUtcMs, nextFullHour, utcToLocalString } from "./time";
import type { TripValues } from "./validation";
import { type CheckResult, type WatchMeta, type WatchState, applyCheck, diffSnapshots, isWatchMeta, startWatch } from "./watch";

export const FLEET_LIMIT = 12;
export const FLEET_KEY = "wtr.fleet";

export interface FleetTrip {
  id: string;
  truck: string;
  driver: string;
  /** Part of the loaded sample fleet (labelled as such on screen). */
  sample: boolean;
  /** The pending change of this sample trip was made up for the demo (labelled "Sample change"); cleared when it is accepted. */
  sampleChange?: boolean;
  /** The plan shown on the board and in the driver view. */
  snapshot: PlanSnapshot;
  /** Present while the trip is watched; its baseline is `snapshot`. */
  watch: WatchMeta | null;
}

/** The kinds of advisory on the recommended route (NWS alerts first, then ice, then gusts), once each, with how many there are. */
export function fleetAdvisories(s: PlanSnapshot): { kinds: ChipKind[]; count: number } {
  const route = recommendedRoute(s);
  if (!route) return { kinds: [], count: 0 };
  const chips = routeChips(route, s.tz);
  const kinds = (["nws", "ice", "gusts"] as const).filter((k) => chips.some((c) => c.kind === k));
  return { kinds, count: chips.length };
}

/** `Coldest 22°F · Heavy snow` over the recommended route; null for a trip saved before the weather detail existed. */
export function fleetGlance(s: PlanSnapshot): string | null {
  const route = recommendedRoute(s);
  if (!route) return null;
  let coldest: number | null = null;
  let worst = -1;
  let worstKey: ConditionKey | null = null;
  let worstRates: Rates = {};
  for (const c of route.checkpoints) {
    if (typeof c.temp_f === "number" && (coldest === null || c.temp_f < coldest)) coldest = c.temp_f;
    if (!c.condition) continue;
    const rates = { rain_in_hr: c.rain, snow_in_hr: c.snow };
    const key = softenedCondition(c.condition, rates); // ranked as the label the page shows
    if (conditionRank(key) > worst) {
      worst = conditionRank(key);
      worstKey = key;
      worstRates = rates;
    }
  }
  const parts = [coldest === null ? null : t("weather.coldest", { temp: formatTemp(coldest) }), worstKey ? precipLabel(worstKey, worstRates) : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function newTrip(snapshot: PlanSnapshot, truck: string, driver: string, sample: boolean): FleetTrip {
  return { id: `${historyId(snapshot.query)}-${truck}`, truck, driver, sample, snapshot, watch: null };
}

export function addTrip(list: readonly FleetTrip[], trip: FleetTrip): FleetTrip[] {
  const without = list.filter((t) => t.id !== trip.id);
  const exists = without.length !== list.length;
  const next = exists ? list.map((t) => (t.id === trip.id ? trip : t)) : [...list, trip];
  return next.slice(0, FLEET_LIMIT);
}

export function removeTrip(list: readonly FleetTrip[], id: string): FleetTrip[] {
  return list.filter((t) => t.id !== id);
}

/** First unused truck number from 101. */
export function nextTruck(list: readonly FleetTrip[]): string {
  const used = new Set(list.map((t) => t.truck));
  for (let n = 101; n < 1000; n++) if (!used.has(String(n))) return String(n);
  return "999";
}

/* ---------------- sample fleet ---------------- */

export interface SampleSpec {
  driver: string;
  values: TripValues;
  /** `changed`: watched, with a made-up forecast change waiting; `quiet`: watched, nothing new; `off`: not watched. */
  watch: "changed" | "quiet" | "off";
}

/** Fictitious names; initial and surname only. */
const SAMPLE_DRIVERS = ["A. Novak", "M. Ortega", "L. Haddad", "R. Okafor", "T. Lindqvist", "J. Moreau"] as const;
/** Hours after the next full hour; loads straddle the 30,000 and 40,000 lb wind rules. */
const SAMPLE_PLAN = [
  { exampleIndex: 1, afterHours: 0, weight: "28000", scenario: "live", watch: "off" },
  { exampleIndex: 0, afterHours: 1, weight: "35000", scenario: "demo", watch: "quiet" },
  { exampleIndex: 1, afterHours: 3, weight: "42000", scenario: "demo", watch: "changed" },
  { exampleIndex: 0, afterHours: 6, weight: "44000", scenario: "demo", watch: "off" },
  { exampleIndex: 1, afterHours: 9, weight: "18000", scenario: "live", watch: "off" },
  { exampleIndex: 0, afterHours: 12, weight: "32000", scenario: "live", watch: "off" },
] as const;

/** The six sample trips as form values, built from the example trips of the config. Truck numbers are given when they are added. */
export function sampleFleetSpecs(examples: readonly ExampleTrip[], nowMs: number, defaultInterval: number): SampleSpec[] {
  if (examples.length === 0) return [];
  return SAMPLE_PLAN.map((p, i) => {
    const ex = examples[p.exampleIndex] ?? (examples[0] as ExampleTrip);
    const first = localToUtcMs(nextFullHour(nowMs, ex.tz), ex.tz) ?? nowMs + HOUR_MS;
    return {
      driver: SAMPLE_DRIVERS[i] ?? "A. Novak",
      watch: p.watch,
      values: {
        origin: ex.origin,
        destination: ex.destination,
        tz: ex.tz,
        scenario: p.scenario,
        departure: utcToLocalString(first + p.afterHours * HOUR_MS, ex.tz),
        weight: p.weight,
        interval: String(defaultInterval),
      },
    };
  });
}

/**
 * The same plan one forecast update later, made up for the demo: snow at one checkpoint of the recommended route
 * (past the first fifth of the road when possible) becomes Severe. Null when no checkpoint can get worse.
 */
export function worsenSnapshot(s: PlanSnapshot): PlanSnapshot | null {
  const route = recommendedRoute(s);
  if (!route) return null;
  const severe = levelScore("severe");
  const open = route.checkpoints.map((c, i) => ({ c, i })).filter(({ c }) => levelScore(c.level) < severe);
  const pick = open.find(({ c }) => c.mile > route.distance_mi * 0.2) ?? open[0];
  if (!pick) return null;
  const { c, i } = pick;
  const end = route.checkpoints[i + 1]?.mile ?? route.distance_mi;
  const span = Math.max(0, end - c.mile);
  const miles = { ...route.miles_by_level };
  miles[c.level] = Math.max(0, miles[c.level] - span);
  miles.severe += span;
  const total = route.distance_mi > 0 ? route.distance_mi : 1;
  const avg = route.avg_risk + ((severe - levelScore(c.level)) * span) / total;
  const worseRoute = {
    ...route,
    miles_by_level: miles,
    avg_risk: avg,
    max_level: levelScore(route.max_level) < severe ? ("severe" as RiskLevel) : route.max_level,
    checkpoints: route.checkpoints.map((x, j) => (j === i ? { ...x, level: "severe" as RiskLevel, variable: "snow" as const, snow: Math.max(x.snow, 2.4) } : x)),
  };
  return { ...s, routes: s.routes.map((r) => (r.id === route.id ? worseRoute : r)) };
}

/** A sample trip that is watched and already has a forecast change to review (the alerts feature, visible without waiting). */
export function withSampleChange(trip: FleetTrip, now: number): FleetTrip {
  const next = worsenSnapshot(trip.snapshot);
  const watched = setWatching(trip, true, now);
  if (!next) return watched;
  const diff = diffSnapshots(trip.snapshot, next);
  const watch = watched.watch;
  if (!watch || diff.kind === "none") return watched;
  return { ...watched, sampleChange: true, watch: { ...watch, pending: { at: now, snapshot: next, diff }, log: [{ at: now, diff }] } };
}

/**
 * Add the loaded sample trips to a board. The sample trips already there are replaced, so loading twice does not
 * double the board; truck numbers are the next free ones, so they never repeat one that is in use.
 */
export function mergeSample(list: readonly FleetTrip[], loaded: ReadonlyArray<{ spec: SampleSpec; snapshot: PlanSnapshot }>, now: number): FleetTrip[] {
  let acc = list.filter((t) => !t.sample);
  for (const { spec, snapshot } of loaded) {
    let trip = newTrip(snapshot, nextTruck(acc), spec.driver, true);
    if (spec.watch === "quiet") trip = setWatching(trip, true, now);
    else if (spec.watch === "changed") trip = withSampleChange(trip, now);
    acc = addTrip(acc, trip);
  }
  return acc;
}

/* ---------------- summary and order ---------------- */

export interface FleetSummary {
  trips: number;
  noTravel: number;
  severe: number;
  changed: number;
}

export function fleetSummary(list: readonly FleetTrip[]): FleetSummary {
  let noTravel = 0;
  let severe = 0;
  let changed = 0;
  for (const t of list) {
    const w = worstLevel(t.snapshot);
    if (w === "no_travel") noTravel += 1;
    if (w === "severe") severe += 1;
    if (t.watch?.pending) changed += 1;
  }
  return { trips: list.length, noTravel, severe, changed };
}

export type SortKey = "truck" | "departs" | "eta" | "worst" | "miles" | "cost";
export type SortDir = "asc" | "desc";

const departure = (t: FleetTrip) => Date.parse(t.snapshot.departure_utc);
const arrival = (t: FleetTrip) => Date.parse(recommendedRoute(t.snapshot)?.arrival_utc ?? t.snapshot.departure_utc);
const worstScore = (t: FleetTrip) => levelScore(worstLevel(t.snapshot) as RiskLevel);

/** Miles of the recommended route at Severe or No Travel: what a dispatcher reads as "how much bad road". */
export function severeMiles(s: PlanSnapshot): number {
  const m = recommendedRoute(s)?.miles_by_level;
  return m ? m.severe + m.no_travel : 0;
}

/** Sorted copy. Ties are broken by earlier departure, then truck number, so the order is stable. */
export function sortTrips(list: readonly FleetTrip[], key: SortKey, dir: SortDir, costOf?: (s: PlanSnapshot) => number | null): FleetTrip[] {
  const value = (t: FleetTrip): number | string => {
    switch (key) {
      case "truck":
        return t.truck;
      case "departs":
        return departure(t);
      case "eta":
        return arrival(t);
      case "worst":
        return worstScore(t);
      case "miles":
        return severeMiles(t.snapshot);
      case "cost":
        return costOf?.(t.snapshot) ?? Number.POSITIVE_INFINITY;
    }
  };
  const sign = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    const main = typeof va === "string" && typeof vb === "string" ? va.localeCompare(vb, "en", { numeric: true }) : Number(va) - Number(vb);
    return sign * main || departure(a) - departure(b) || a.truck.localeCompare(b.truck, "en", { numeric: true });
  });
}

/* ---------------- insight: same lane, different departure ---------------- */

export interface FleetInsight {
  early: FleetTrip;
  late: FleetTrip;
}

/**
 * Two trips over the same lane whose worst levels differ the most (ties: the farthest apart in departure).
 * Returns the one that leaves first as `early`. Null when no lane has two trips with different worst levels.
 */
export function fleetInsight(list: readonly FleetTrip[]): FleetInsight | null {
  let best: { insight: FleetInsight; gap: number; apart: number } | null = null;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (!a || !b || a.snapshot.fromLabel !== b.snapshot.fromLabel || a.snapshot.toLabel !== b.snapshot.toLabel) continue;
      const gap = Math.abs(levelScore(worstLevel(a.snapshot)) - levelScore(worstLevel(b.snapshot)));
      const apart = Math.abs(departure(a) - departure(b));
      if (gap === 0 || apart === 0) continue;
      if (!best || gap > best.gap || (gap === best.gap && apart > best.apart)) {
        const [early, late] = departure(a) <= departure(b) ? [a, b] : [b, a];
        best = { insight: { early, late }, gap, apart };
      }
    }
  }
  return best?.insight ?? null;
}

/* ---------------- watching a trip on the board ---------------- */

/** The watch of a board trip as the generic watch state (its baseline is the trip's plan). */
export function tripWatchState(trip: FleetTrip): WatchState | null {
  return trip.watch ? { ...trip.watch, query: trip.snapshot.query, baseline: trip.snapshot } : null;
}

function metaOf(state: WatchState): WatchMeta {
  const { startedAt, lastCheckAt, pending, appliedAt, log, lastError } = state;
  return { startedAt, lastCheckAt, pending, appliedAt, log, lastError };
}

export function setWatching(trip: FleetTrip, on: boolean, now: number): FleetTrip {
  if (!on) return { ...trip, watch: null };
  if (trip.watch) return trip;
  return { ...trip, watch: metaOf(startWatch(trip.snapshot, now)) };
}

/**
 * A fresh result for a board trip. A watched trip holds the change as pending (and reports it); a trip that is
 * not watched just takes the new plan.
 */
export function refreshTrip(trip: FleetTrip, next: PlanSnapshot, now: number): { trip: FleetTrip; diff: CheckResult["diff"] } {
  const state = tripWatchState(trip);
  if (!state) return { trip: { ...trip, snapshot: next }, diff: null };
  // The made-up change of a sample trip stays until it is accepted: a real check would only undo it.
  if (trip.sampleChange && trip.watch) return { trip: { ...trip, watch: { ...trip.watch, lastCheckAt: now, lastError: null } }, diff: null };
  const r = applyCheck(state, next, now);
  return { trip: { ...trip, watch: metaOf(r.state) }, diff: r.diff };
}

/** Make a pending update the trip's plan (the dispatcher accepted it). */
export function acceptPending(trip: FleetTrip, now: number): FleetTrip {
  if (!trip.watch?.pending) return trip;
  const { snapshot } = trip.watch.pending;
  const accepted: FleetTrip = { ...trip, snapshot, watch: { ...trip.watch, pending: null, appliedAt: now } };
  delete accepted.sampleChange;
  return accepted;
}

/* ---------------- storage ---------------- */

function isTrip(x: unknown): x is FleetTrip {
  return (
    isRecord(x) &&
    typeof x["id"] === "string" &&
    x["id"].length <= 40 &&
    typeof x["truck"] === "string" &&
    x["truck"].length <= 12 &&
    typeof x["driver"] === "string" &&
    x["driver"].length <= 60 &&
    typeof x["sample"] === "boolean" &&
    isPlanSnapshot(x["snapshot"]) &&
    (x["watch"] === null || isWatchMeta(x["watch"]))
  );
}

export function isFleet(x: unknown): x is FleetTrip[] {
  return Array.isArray(x) && x.length <= FLEET_LIMIT && x.every(isTrip);
}

export function createFleetStore(storage?: () => KeyValueStorage | null): JsonStore<FleetTrip[]> {
  return createJsonStore<FleetTrip[]>({ key: FLEET_KEY, version: 1, validate: isFleet, fallback: () => [], ...(storage ? { storage } : {}) });
}
