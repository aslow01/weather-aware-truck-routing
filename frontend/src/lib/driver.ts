/**
 * Driver view maths: where the truck is by the schedule (no GPS), the next stretch and the next stop.
 * Pure functions over a saved route (`SnapRoute`). A checkpoint stands for the road from its mile to the next one.
 */
import type { RiskLevel, Stop } from "../api/types";
import type { SnapCheckpoint, SnapHighPoint } from "./snapshot";
import { levelScore } from "./risk";
import type { SnapRoute, Variable } from "./snapshot";

export interface Segment {
  fromMile: number;
  toMile: number;
  level: RiskLevel;
  variable: Variable;
  /** Largest value of `variable` among the merged checkpoints. */
  value: number;
}

/** Points (mile, time) along the route: every checkpoint plus the arrival. Times only go forward. */
function timeline(route: SnapRoute): Array<{ mile: number; t: number }> {
  const points = route.checkpoints.map((c) => ({ mile: c.mile, t: Date.parse(c.eta_utc) }));
  const first = points[0];
  if (!first || first.mile > 0) points.unshift({ mile: 0, t: Date.parse(route.departure_utc) });
  const last = points.at(-1);
  if (!last || last.mile < route.distance_mi) points.push({ mile: route.distance_mi, t: Date.parse(route.arrival_utc) });
  // Drop a final checkpoint that sits on the destination: the arrival time is the better value there.
  const out: Array<{ mile: number; t: number }> = [];
  for (const p of points) {
    const prev = out.at(-1);
    if (prev && Math.abs(prev.mile - p.mile) < 1e-6) out[out.length - 1] = p.mile >= route.distance_mi ? { mile: p.mile, t: Date.parse(route.arrival_utc) } : p;
    else out.push(p);
  }
  return out;
}

export function timeAtMile(route: SnapRoute, mile: number): number {
  const pts = timeline(route);
  const m = Math.max(0, Math.min(route.distance_mi, mile));
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (!a || !b) continue;
    if (m <= b.mile) {
      const span = b.mile - a.mile;
      return span <= 0 ? b.t : Math.round(a.t + ((m - a.mile) / span) * (b.t - a.t));
    }
  }
  return pts.at(-1)?.t ?? Date.parse(route.arrival_utc);
}

export function mileAt(route: SnapRoute, nowMs: number): number {
  const pts = timeline(route);
  const firstPoint = pts[0];
  const lastPoint = pts.at(-1);
  if (!firstPoint || !lastPoint || nowMs <= firstPoint.t) return 0;
  if (nowMs >= lastPoint.t) return route.distance_mi;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (!a || !b) continue;
    if (nowMs <= b.t) {
      const span = b.t - a.t;
      return span <= 0 ? b.mile : a.mile + ((nowMs - a.t) / span) * (b.mile - a.mile);
    }
  }
  return route.distance_mi;
}

export type DriverStatus =
  | { phase: "before"; mile: 0; total: number; departsInMs: number }
  | { phase: "road"; mile: number; total: number }
  | { phase: "arrived"; mile: number; total: number };

export function driverStatus(route: SnapRoute, nowMs: number): DriverStatus {
  const dep = Date.parse(route.departure_utc);
  const arr = Date.parse(route.arrival_utc);
  const total = route.distance_mi;
  if (nowMs < dep) return { phase: "before", mile: 0, total, departsInMs: dep - nowMs };
  if (nowMs >= arr) return { phase: "arrived", mile: total, total };
  return { phase: "road", mile: mileAt(route, nowMs), total };
}

/** Consecutive checkpoints with the same level merged into stretches that cover the whole route. */
export function segmentsOf(route: SnapRoute): Segment[] {
  const cps = route.checkpoints;
  const out: Segment[] = [];
  cps.forEach((c, i) => {
    const end = i + 1 < cps.length ? (cps[i + 1]?.mile ?? route.distance_mi) : route.distance_mi;
    if (end - c.mile <= 1e-6) return; // a checkpoint on the destination adds no road
    const prev = out.at(-1);
    if (prev && prev.level === c.level) {
      prev.toMile = end;
      if (c.variable === prev.variable) prev.value = Math.max(prev.value, c[c.variable]);
      return;
    }
    out.push({ fromMile: c.mile, toMile: end, level: c.level, variable: c.variable, value: c[c.variable] });
  });
  return out;
}

export interface NextWindow {
  fromMile: number;
  toMile: number;
  worst: Segment;
  etaFrom: number;
  etaTo: number;
}

/** The next `span` miles from `mile`: the worst stretch inside it and the times at both ends. Null when the trip is over. */
export function nextWindow(route: SnapRoute, mile: number, span = 50): NextWindow | null {
  const from = Math.max(0, mile);
  const to = Math.min(route.distance_mi, from + span);
  if (to - from <= 1e-6) return null;
  const inside = segmentsOf(route).filter((s) => s.toMile > from + 1e-6 && s.fromMile < to - 1e-6);
  let worst: Segment | undefined;
  for (const s of inside) if (!worst || levelScore(s.level) > levelScore(worst.level)) worst = s;
  if (!worst) return null;
  return { fromMile: from, toMile: to, worst, etaFrom: timeAtMile(route, from), etaTo: timeAtMile(route, to) };
}

/** The checkpoint that stands for the road at `mile`: the last one at or before it (the first when none is). */
export function checkpointAtMile(route: SnapRoute, mile: number): SnapCheckpoint | null {
  let found: SnapCheckpoint | null = route.checkpoints[0] ?? null;
  for (const c of route.checkpoints) {
    if (c.mile > mile + 1e-6) break;
    found = c;
  }
  return found;
}

/** The next pass or summit ahead of `mile` within `withinMi` miles, with how far it is; null when none. */
export function nextHighPoint(route: SnapRoute, mile: number, withinMi = 150): { point: SnapHighPoint; inMi: number } | null {
  let best: { point: SnapHighPoint; inMi: number } | null = null;
  for (const h of route.high_points ?? []) {
    const inMi = h.mile - mile;
    if (inMi < -1e-6 || inMi > withinMi) continue;
    if (!best || inMi < best.inMi) best = { point: h, inMi };
  }
  return best;
}

export function nextStop(route: SnapRoute, mile: number): Stop | null {
  const ahead = route.stops.filter((s) => s.mile >= mile - 1e-6).sort((a, b) => a.mile - b.mile);
  return ahead[0] ?? null;
}

/** The stretches that start at or after `mile` (the road after the next-window card). */
export function restOfTrip(route: SnapRoute, mile: number): Segment[] {
  return segmentsOf(route).filter((s) => s.fromMile >= mile - 1e-6);
}
