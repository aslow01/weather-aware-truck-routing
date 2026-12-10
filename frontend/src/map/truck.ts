import type { RouteOption } from "../api/types";
import { positionAtMile, type DecodedRoute, type LatLon } from "../lib/polyline";

/**
 * Truck marker. Pure.
 *
 * Time is "moving time": the duration of the stops is subtracted, so the mile is interpolated
 * between checkpoint ETAs without drifting, and the truck holds still while a stop is in progress.
 */

interface StopSpan {
  start: number;
  end: number;
  mile: number;
}

function stopSpans(route: RouteOption): StopSpan[] {
  return route.stops
    .map((s) => {
      const start = Date.parse(s.start_utc);
      return { start, end: start + s.duration_s * 1000, mile: s.mile };
    })
    .sort((a, b) => a.start - b.start);
}

function movingTime(t: number, spans: StopSpan[]): number {
  let m = t;
  for (const s of spans) {
    if (t > s.start) m -= Math.min(t, s.end) - s.start;
  }
  return m;
}

/** Mile of the truck at instant `tMs`, or null after arrival. Before departure it sits at mile 0. */
export function truckMile(route: RouteOption, tMs: number): number | null {
  const dep = Date.parse(route.departure_utc);
  const arr = Date.parse(route.arrival_utc);
  const t = Math.max(tMs, dep);
  if (t > arr) return null;
  const spans = stopSpans(route);
  for (const s of spans) {
    if (t >= s.start && t < s.end) return s.mile;
  }
  const cps = route.checkpoints;
  if (cps.length === 0) return 0;
  const mt = movingTime(t, spans);
  const pts = cps.map((c) => ({ t: movingTime(Date.parse(c.eta_utc), spans), mile: c.mile }));
  const first = pts[0] as { t: number; mile: number };
  if (mt <= first.t) return first.mile;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as { t: number; mile: number };
    const b = pts[i] as { t: number; mile: number };
    if (mt <= b.t) {
      const span = b.t - a.t;
      return span > 0 ? a.mile + ((b.mile - a.mile) * (mt - a.t)) / span : b.mile;
    }
  }
  // After the last checkpoint ETA but before arrival: run on to the destination.
  const last = pts[pts.length - 1] as { t: number; mile: number };
  const arrM = movingTime(arr, spans);
  const span = arrM - last.t;
  if (span <= 0) return route.distance_mi;
  return last.mile + ((route.distance_mi - last.mile) * (mt - last.t)) / span;
}

export interface TruckState {
  mile: number;
  position: LatLon;
}

export function truckState(route: RouteOption, geometry: DecodedRoute, tMs: number): TruckState | null {
  const mile = truckMile(route, tMs);
  if (mile === null) return null;
  return { mile, position: positionAtMile(geometry, mile) };
}
