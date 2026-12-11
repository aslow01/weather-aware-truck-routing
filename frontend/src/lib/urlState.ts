import type { Scenario } from "../api/types";
import type { TripValues } from "./validation";
import { weightForApi } from "./weightInput";

/** Ordered like the API: origin, destination, departure, tz, weight_lb, interval_mi, scenario. */
export function planQuery(v: TripValues): string {
  const pairs: Array<[string, string]> = [
    ["origin", v.origin.trim()],
    ["destination", v.destination.trim()],
    ["departure", v.departure.trim()],
    ["weight_lb", weightForApi(v.weight)],
    ["interval_mi", v.interval],
  ];
  // Automatic (empty) leaves the zone out: the server reads the departure on the origin's clock.
  if (v.tz) pairs.splice(3, 0, ["tz", v.tz]);
  if (v.scenario === "demo") pairs.push(["scenario", "demo"]);
  return pairs.map(([k, val]) => `${k}=${encode(val)}`).join("&");
}

/** `encodeURIComponent` that leaves `:` readable (canonical query of the test plan, 3.3). */
function encode(s: string): string {
  return encodeURIComponent(s).replaceAll("%3A", ":");
}

/**
 * Read the page URL. Returns null unless the four required parameters are present (origin, destination, departure,
 * weight; a complete URL runs the plan). `tz` is optional: without it the departure is on the origin's clock.
 * Values stay raw strings: the validator decides.
 */
export function parseUrlState(search: string): TripValues | null {
  const q = new URLSearchParams(search);
  const get = (k: string): string | null => {
    const all = q.getAll(k);
    return all.length > 0 ? (all[all.length - 1] as string) : null;
  };
  const origin = get("origin");
  const destination = get("destination");
  const departure = get("departure");
  const tz = get("tz") ?? "";
  const weight = get("weight_lb");
  if ([origin, destination, departure, weight].some((x) => x === null || x === "")) return null;
  const scenario = get("scenario");
  if (scenario !== null && scenario !== "live" && scenario !== "demo") return null;
  return {
    origin: origin as string,
    destination: destination as string,
    departure: departure as string,
    tz,
    weight: weight as string,
    interval: get("interval_mi") ?? "25",
    scenario: (scenario ?? "live") as Scenario,
  };
}

const TRIP_KEYS = new Set(["origin", "destination", "departure", "tz", "weight_lb", "interval_mi", "scenario"]);

/** The trip query followed by every other parameter of the current address (cost assumptions, language, view). */
export function mergeSearch(tripQuery: string, currentSearch: string): string {
  const kept = new URLSearchParams();
  for (const [k, val] of new URLSearchParams(currentSearch)) if (!TRIP_KEYS.has(k)) kept.append(k, val);
  const rest = kept.toString();
  return rest ? `${tripQuery}&${rest}` : tripQuery;
}

/** Put the submitted trip in the address bar without adding a history entry; other parameters stay. */
export function writeUrl(v: TripValues): void {
  const url = `${window.location.pathname}?${mergeSearch(planQuery(v), window.location.search)}`;
  window.history.replaceState(null, "", url);
}
