/**
 * Where a suggested place sits against the route: on it or off it, ahead of the stop or behind it.
 * Pure geometry over the decoded route (the backend finds places around a point and does not know the route).
 * A place 9 mi from the stop that is on the road ahead costs nothing; one 9 mi off the road costs 18 mi.
 */
import { type DecodedRoute, type LatLon } from "./polyline";

/** A place this close to the line is on the road (an exit ramp, a service road). */
export const ON_ROUTE_MI = 0.75;
const MI_PER_DEG_LAT = 69.0;

export interface PlaceFit {
  /** Distance from the route line, miles. */
  offMi: number;
  /** Mile along the route of the point nearest to the place. */
  alongMi: number;
  onRoute: boolean;
  /** Nearest point is at or past the stop (1 mi of slack for rounding). */
  ahead: boolean;
}

/** Nearest point of the polyline to `place`, by projecting on each segment in a local flat plane. */
export function placeFit(route: DecodedRoute, place: { lat: number; lon: number }, stopMile: number): PlaceFit | null {
  const { points, cumMiles } = route;
  if (points.length < 2) return null;
  const kx = Math.cos((place.lat * Math.PI) / 180) * MI_PER_DEG_LAT;
  const flat = (p: LatLon): [number, number] => [(p[1] - place.lon) * kx, (p[0] - place.lat) * MI_PER_DEG_LAT];
  let best = { off: Infinity, along: 0 };
  let prev = flat(points[0] as LatLon);
  for (let i = 1; i < points.length; i++) {
    const next = flat(points[i] as LatLon);
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len2 = dx * dx + dy * dy;
    // Projection of the place (the origin) on the segment, clamped to it.
    const f = len2 > 0 ? Math.max(0, Math.min(1, -(prev[0] * dx + prev[1] * dy) / len2)) : 0;
    const off = Math.hypot(prev[0] + f * dx, prev[1] + f * dy);
    if (off < best.off) {
      const a = cumMiles[i - 1] as number;
      const b = cumMiles[i] as number;
      best = { off, along: a + f * (b - a) };
    }
    prev = next;
  }
  if (!Number.isFinite(best.off)) return null;
  return { offMi: best.off, alongMi: best.along, onRoute: best.off <= ON_ROUTE_MI, ahead: best.along >= stopMile - 1 };
}

/** 0: on the road ahead, 1: off the road but ahead, 2: behind the stop. Lower is better. */
export function fitGroup(fit: PlaceFit | null): number {
  if (!fit) return 1;
  if (!fit.ahead) return 2;
  return fit.onRoute ? 0 : 1;
}

/** Stable: places on the road ahead first, then off-road ahead, then behind; each group keeps its nearest-first order. */
export function preferAhead<T>(places: readonly T[], fitOf: (place: T) => PlaceFit | null): T[] {
  return places
    .map((place, index) => ({ place, index, group: fitGroup(fitOf(place)) }))
    .sort((a, b) => a.group - b.group || a.index - b.index)
    .map((x) => x.place);
}
