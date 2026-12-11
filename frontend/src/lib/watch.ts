/**
 * Watch a trip: pure diff and state transitions (no DOM, no fetch, no clock of its own).
 *
 * A check never replaces the plan on screen. Its result is held as `pending` until the user applies it; the
 * `baseline` is always the plan the user is looking at. The diff compares checkpoint by checkpoint (same route,
 * same position along the road) and reports weather changes only: a checkpoint that no longer lines up
 * (the road changed) is skipped, not reported.
 */
import type { RiskLevel, RouteId } from "../api/types";
import { LEVELS, levelScore } from "./risk";
import { type PlanSnapshot, type SnapCheckpoint, type Variable, VARIABLES, isPlanSnapshot } from "./snapshot";
import { isRecord } from "./store";

export const WATCH_INTERVAL_MS = 15 * 60_000;
export const LOG_LIMIT = 20;
/** Checkpoints match when their miles differ by at most this. */
const MILE_TOLERANCE = 0.5;
const MAX_CHANGES_PER_DIFF = 120;

export interface CheckpointChange {
  routeId: RouteId;
  mile: number;
  from: RiskLevel;
  to: RiskLevel;
  direction: "worse" | "better";
  /** The variable that decides the NEW level (or the old one when the level got better). */
  variable: Variable;
  fromValue: number;
  toValue: number;
}

export interface PlanDiff {
  recommendation: { changed: boolean; from: RouteId; to: RouteId };
  /** Worsened checkpoints (recommended route first), then improvements. */
  changes: CheckpointChange[];
  worse: number;
  better: number;
  kind: "none" | "worse" | "better" | "recommendation";
}

function pairCheckpoints(prev: SnapCheckpoint[], next: SnapCheckpoint[]): Array<[SnapCheckpoint, SnapCheckpoint]> {
  const out: Array<[SnapCheckpoint, SnapCheckpoint]> = [];
  const count = Math.min(prev.length, next.length);
  for (let i = 0; i < count; i++) {
    const a = prev[i];
    const b = next[i];
    if (a && b && Math.abs(a.mile - b.mile) <= MILE_TOLERANCE) out.push([a, b]);
  }
  return out;
}

export function diffSnapshots(prev: PlanSnapshot, next: PlanSnapshot): PlanDiff {
  const worse: CheckpointChange[] = [];
  const better: CheckpointChange[] = [];
  for (const nextRoute of next.routes) {
    const prevRoute = prev.routes.find((r) => r.id === nextRoute.id);
    if (!prevRoute) continue;
    for (const [a, b] of pairCheckpoints(prevRoute.checkpoints, nextRoute.checkpoints)) {
      if (a.level === b.level) continue;
      const direction = levelScore(b.level) > levelScore(a.level) ? "worse" : "better";
      const variable = direction === "worse" ? b.variable : a.variable;
      const change: CheckpointChange = {
        routeId: nextRoute.id,
        mile: b.mile,
        from: a.level,
        to: b.level,
        direction,
        variable,
        fromValue: a[variable],
        toValue: b[variable],
      };
      (direction === "worse" ? worse : better).push(change);
    }
  }
  const order = (c: CheckpointChange): number => (c.routeId === next.recommended ? 0 : 1);
  const sort = (list: CheckpointChange[]) =>
    list.sort((x, y) => order(x) - order(y) || x.routeId.localeCompare(y.routeId) || x.mile - y.mile);
  const changes = [...sort(worse), ...sort(better)].slice(0, MAX_CHANGES_PER_DIFF);
  const recChanged = prev.recommended !== next.recommended;
  const kind: PlanDiff["kind"] = recChanged ? "recommendation" : worse.length > 0 ? "worse" : better.length > 0 ? "better" : "none";
  return {
    recommendation: { changed: recChanged, from: prev.recommended, to: next.recommended },
    changes,
    worse: worse.length,
    better: better.length,
    kind,
  };
}

/** "2 checkpoints worse, 1 better on Route B": the route with the most worsened checkpoints (recommended wins a tie). */
export function summaryFacts(diff: PlanDiff): { routeId: RouteId; worse: number; better: number } | null {
  if (diff.changes.length === 0) return null;
  const tally = new Map<RouteId, { worse: number; better: number }>();
  for (const c of diff.changes) {
    const t = tally.get(c.routeId) ?? { worse: 0, better: 0 };
    t[c.direction] += 1;
    tally.set(c.routeId, t);
  }
  // Changes come ordered with the recommended route first, so iteration order already favors it on a tie.
  let best: RouteId | null = null;
  let bestKey = -1;
  for (const [id, t] of tally) {
    const key = t.worse * 1000 + t.better;
    if (key > bestKey) {
      best = id;
      bestKey = key;
    }
  }
  if (best === null) return null;
  const t = tally.get(best);
  return t ? { routeId: best, ...t } : null;
}

/* ---------------- watch state ---------------- */

export interface LogEntry {
  at: number;
  diff: PlanDiff;
}

export interface WatchState {
  query: string;
  startedAt: number;
  /** The plan the user is looking at. */
  baseline: PlanSnapshot;
  lastCheckAt: number;
  /** A newer result, not shown yet; its diff is against the baseline. */
  pending: { at: number; snapshot: PlanSnapshot; diff: PlanDiff } | null;
  /** When the user applied an update (drives the one-line "Showing the plan updated at"). */
  appliedAt: number | null;
  /** Changes found by successive checks, newest first. */
  log: LogEntry[];
  lastError: { at: number } | null;
}

export function startWatch(baseline: PlanSnapshot, now: number): WatchState {
  return { query: baseline.query, startedAt: now, baseline, lastCheckAt: now, pending: null, appliedAt: null, log: [], lastError: null };
}

export const nextCheckAt = (s: WatchState): number => s.lastCheckAt + WATCH_INTERVAL_MS;
export const isDue = (s: WatchState, now: number): boolean => now >= nextCheckAt(s);

export interface CheckResult {
  state: WatchState;
  /** What is new since the previous check; null when nothing changed. */
  diff: PlanDiff | null;
}

export function applyCheck(state: WatchState, next: PlanSnapshot, now: number): CheckResult {
  const latest = state.pending?.snapshot ?? state.baseline;
  const incremental = diffSnapshots(latest, next);
  const cumulative = diffSnapshots(state.baseline, next);
  const moved: WatchState = { ...state, lastCheckAt: now, lastError: null };
  if (incremental.kind === "none") {
    // Same levels as before: keep whatever is pending, with fresher numbers.
    const pending = state.pending ? { ...state.pending, snapshot: next } : null;
    return { state: { ...moved, pending }, diff: null };
  }
  const pending = cumulative.kind === "none" ? null : { at: now, snapshot: next, diff: cumulative };
  const log = [{ at: now, diff: incremental }, ...state.log].slice(0, LOG_LIMIT);
  return { state: { ...moved, pending, log }, diff: incremental };
}

export function applyPending(state: WatchState, now: number): WatchState {
  if (!state.pending) return state;
  return { ...state, baseline: state.pending.snapshot, pending: null, appliedAt: now };
}

export function recordError(state: WatchState, now: number): WatchState {
  return { ...state, lastError: { at: now } };
}

/* ---------------- schema check ---------------- */

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isRouteId = (x: unknown): x is RouteId => x === "A" || x === "B" || x === "C";
const isLevel = (x: unknown): x is RiskLevel => typeof x === "string" && (LEVELS as readonly string[]).includes(x);

function isChange(x: unknown): x is CheckpointChange {
  return (
    isRecord(x) &&
    isRouteId(x["routeId"]) &&
    isNum(x["mile"]) &&
    isLevel(x["from"]) &&
    isLevel(x["to"]) &&
    (x["direction"] === "worse" || x["direction"] === "better") &&
    (VARIABLES as readonly unknown[]).includes(x["variable"]) &&
    isNum(x["fromValue"]) &&
    isNum(x["toValue"])
  );
}

export function isPlanDiff(x: unknown): x is PlanDiff {
  if (!isRecord(x)) return false;
  const rec = x["recommendation"];
  return (
    isRecord(rec) &&
    typeof rec["changed"] === "boolean" &&
    isRouteId(rec["from"]) &&
    isRouteId(rec["to"]) &&
    Array.isArray(x["changes"]) &&
    x["changes"].length <= MAX_CHANGES_PER_DIFF &&
    x["changes"].every(isChange) &&
    isNum(x["worse"]) &&
    isNum(x["better"]) &&
    (x["kind"] === "none" || x["kind"] === "worse" || x["kind"] === "better" || x["kind"] === "recommendation")
  );
}

/** The watch fields that do not depend on which plan is the baseline (the fleet board keeps the baseline itself). */
export type WatchMeta = Omit<WatchState, "baseline" | "query">;

export function isWatchMeta(x: unknown): x is WatchMeta {
  if (!isRecord(x)) return false;
  if (!isNum(x["startedAt"]) || !isNum(x["lastCheckAt"])) return false;
  if (x["appliedAt"] !== null && !isNum(x["appliedAt"])) return false;
  const err = x["lastError"];
  if (err !== null && !(isRecord(err) && isNum(err["at"]))) return false;
  const p = x["pending"];
  if (p !== null && !(isRecord(p) && isNum(p["at"]) && isPlanSnapshot(p["snapshot"]) && isPlanDiff(p["diff"]))) return false;
  const log = x["log"];
  return Array.isArray(log) && log.length <= LOG_LIMIT && log.every((e) => isRecord(e) && isNum(e["at"]) && isPlanDiff(e["diff"]));
}

export function isWatchState(x: unknown): x is WatchState {
  if (!isRecord(x) || !isWatchMeta(x)) return false;
  const r: Record<string, unknown> = x;
  return typeof r["query"] === "string" && r["query"].length > 0 && r["query"].length <= 600 && isPlanSnapshot(r["baseline"]);
}
