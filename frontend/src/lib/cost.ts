import type { RouteId, RouteOption } from "../api/types";

/**
 * Trip cost estimate. Pure, no DOM. It never reorders routes and is never part of the verdict:
 * the recommendation keeps the existing order (see DECISIONS: "Trip cost is shown, not ranked").
 *
 *   fuel   = miles / mpg * diesel price
 *   driver = trip hours (driving + breaks and rests) * pay per hour
 *   late   = hours over the fastest route * late-delivery penalty per hour (on top of driver pay: it models a missed
 *            delivery window, not wages, so the slower route is not charged twice for the same hour)
 *
 * Each component is rounded to whole dollars and the total is the sum of the rounded components,
 * so the table on screen always adds up.
 */

export interface CostAssumptions {
  /** USD per gallon. */
  diesel: number;
  /** Miles per gallon. */
  mpg: number;
  /** Driver pay, USD per hour. */
  pay: number;
  /** Late-delivery penalty for each hour slower than the fastest route, USD per hour. */
  delay: number;
}

export type CostField = keyof CostAssumptions;
export const COST_FIELDS: readonly CostField[] = ["diesel", "mpg", "pay", "delay"];

/** Editable estimates, not quotes. Sources and dates are in docs/DECISIONS.md. */
export const DEFAULT_COST: Readonly<CostAssumptions> = { diesel: 3.75, mpg: 6.5, pay: 32, delay: 65 };

export const COST_LIMITS: Readonly<Record<CostField, { min: number; max: number; step: number }>> = {
  diesel: { min: 1, max: 10, step: 0.01 },
  mpg: { min: 3, max: 15, step: 0.1 },
  pay: { min: 0, max: 200, step: 0.5 },
  delay: { min: 0, max: 1000, step: 1 },
};

/** URL parameter of each field (`diesel` travels as `fuel`). */
export const COST_PARAM: Readonly<Record<CostField, string>> = { diesel: "fuel", mpg: "mpg", pay: "pay", delay: "delay" };

const PLAIN = /^\d+(\.\d+)?$/;
const DECIMAL_COMMA = /^\d+,\d+$/;
const THOUSANDS = /^\d{1,3}(,\d{3})+(\.\d+)?$/;

/** Text typed by the user to a number inside the field's range, or null. Plain digits only: no signs, exponents or hex. */
export function parseCostInput(field: CostField, raw: string): number | null {
  const s = raw.trim();
  let normalized: string;
  if (PLAIN.test(s)) normalized = s;
  else if (THOUSANDS.test(s)) normalized = s.replaceAll(",", "");
  else if (DECIMAL_COMMA.test(s)) normalized = s.replace(",", ".");
  else return null;
  const n = Number(normalized);
  const { min, max } = COST_LIMITS[field];
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export interface RouteCost {
  id: RouteId;
  fuel: number;
  driver: number;
  delay: number;
  total: number;
  /** Within $1 of the cheapest total. */
  cheapest: boolean;
  /** Total minus the cheapest total, 0 for the cheapest. */
  deltaVsCheapest: number;
}

type Costed = Pick<RouteOption, "id" | "distance_mi" | "duration_s">;

/** One entry per route, in the order given (callers pass rank order). */
export function computeCosts(routes: readonly Costed[], a: CostAssumptions): RouteCost[] {
  if (routes.length === 0) return [];
  const fastest = Math.min(...routes.map((r) => r.duration_s));
  const rows = routes.map((r) => {
    const fuel = Math.round((r.distance_mi / a.mpg) * a.diesel);
    const driver = Math.round((r.duration_s / 3600) * a.pay);
    const delay = Math.round(((r.duration_s - fastest) / 3600) * a.delay);
    return { id: r.id, fuel, driver, delay, total: fuel + driver + delay };
  });
  const min = Math.min(...rows.map((r) => r.total));
  return rows.map((r) => ({ ...r, cheapest: r.total - min <= 1, deltaVsCheapest: r.total - min <= 1 ? 0 : r.total - min }));
}

/** Total of one route of a saved plan (the penalty is measured against the fastest route of that plan); null when it is not there. */
export function routeTotal(routes: readonly Costed[], id: RouteId, a: CostAssumptions): number | null {
  return computeCosts(routes, a).find((c) => c.id === id)?.total ?? null;
}

export { formatUsd } from "./format";

/* ---- URL state: ?fuel=&mpg=&pay=&delay= (only what differs from the defaults) ---- */

export function costFromSearch(search: string): CostAssumptions {
  const q = new URLSearchParams(search);
  const out: CostAssumptions = { ...DEFAULT_COST };
  for (const field of COST_FIELDS) {
    const raw = q.get(COST_PARAM[field]);
    const n = raw === null ? null : parseCostInput(field, raw);
    if (n !== null) out[field] = n;
  }
  return out;
}

export function costToSearch(a: CostAssumptions): Array<[string, string]> {
  return COST_FIELDS.filter((f) => a[f] !== DEFAULT_COST[f]).map((f) => [COST_PARAM[f], String(a[f])]);
}

/** The same query with the cost parameters replaced; every other parameter (trip, language, view) is kept. */
export function withCostParams(search: string, a: CostAssumptions): string {
  const q = new URLSearchParams(search);
  for (const f of COST_FIELDS) q.delete(COST_PARAM[f]);
  for (const [k, v] of costToSearch(a)) q.append(k, v);
  const text = q.toString();
  return text ? `?${text}` : "";
}
