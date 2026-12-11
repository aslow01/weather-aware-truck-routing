/**
 * Time zones of a plan. The API reads the departure in the zone it was asked for (or the origin's) and gives every
 * checkpoint its own zone; the page writes each time in the zone of the place it is about. `request.tz` is kept for
 * what was asked; what the page shows as "the trip's zone" is the origin's.
 */
import type { PlanResponse, RouteOption } from "../api/types";
import { isValidZone, utcToLocalString } from "./zoneMath";

/** The zone of the first checkpoint of the first route that names one (the origin), else the request's. */
export function originZone(plan: Pick<PlanResponse, "request" | "routes">): string {
  for (const r of plan.routes) {
    const z = r.checkpoints[0]?.tz;
    if (z && isValidZone(z)) return z;
  }
  return plan.request.tz;
}

/** The zone of a route's destination: `arrival_tz`, else its last checkpoint's, else the fallback. */
export function arrivalZone(route: Pick<RouteOption, "arrival_tz" | "checkpoints">, fallback: string): string {
  const z = route.arrival_tz ?? route.checkpoints.at(-1)?.tz;
  return z && isValidZone(z) ? z : fallback;
}

/**
 * The plan with `request.tz` and `departure_local` in the origin's zone. A departure sent in UTC ("leave now" before the
 * origin's zone is known) or in the browser's zone then reads on the origin's clock everywhere. The instant is untouched.
 */
export function withOriginZone(plan: PlanResponse): PlanResponse {
  const zone = originZone(plan);
  if (zone === plan.request.tz) return plan;
  const ms = Date.parse(plan.request.departure_utc);
  if (!Number.isFinite(ms)) return plan;
  return { ...plan, request: { ...plan.request, tz: zone, departure_local: utcToLocalString(ms, zone) } };
}

/** The zone a mile of the route is in: the zone of the last checkpoint at or before it (stops have no zone of their own). */
export function zoneAtMile(route: { checkpoints: ReadonlyArray<{ mile: number; tz?: string | undefined }> }, mile: number, fallback: string): string {
  let zone: string | undefined;
  for (const c of route.checkpoints) {
    if (c.mile > mile + 1e-6) break;
    if (c.tz && isValidZone(c.tz)) zone = c.tz;
  }
  return zone ?? route.checkpoints[0]?.tz ?? fallback;
}
