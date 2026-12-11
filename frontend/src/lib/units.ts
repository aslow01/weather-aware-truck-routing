/**
 * Imperial (default, the unit of US trucking) or metric, for what the page shows. The API always speaks miles, mph,
 * degrees Fahrenheit, feet and inches per hour: this module only converts for display, and the scoring thresholds
 * (written in mph and in/hr in the rules) stay in their own units.
 *
 * Kept apart from the catalogs and from `window`: nothing runs at import time (the unit choice is read once, at start).
 * Mile markers (the "mile 51" of a highway) are addresses on US roads and stay in miles in both systems.
 */

export type UnitSystem = "imperial" | "metric";

export const UNITS_PARAM = "units";
export const UNITS_STORAGE_KEY = "wtr.units";

export const MI_TO_KM = 1.609344;
export const FT_TO_M = 0.3048;
export const IN_TO_MM = 25.4;

export const isUnitSystem = (x: unknown): x is UnitSystem => x === "imperial" || x === "metric";

/** Order of precedence: `?units=` in the address, then the saved choice, then imperial. */
export function detectUnits(input: { search: string; stored: string | null }): UnitSystem {
  const fromUrl = new URLSearchParams(input.search).get(UNITS_PARAM);
  if (isUnitSystem(fromUrl)) return fromUrl;
  if (isUnitSystem(input.stored)) return input.stored;
  return "imperial";
}

let current: UnitSystem = "imperial";
const listeners = new Set<() => void>();

export const getUnits = (): UnitSystem => current;
export const isMetric = (): boolean => current === "metric";

export function subscribeUnits(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyUnits(units: UnitSystem): void {
  if (units === current) return;
  current = units;
  for (const l of [...listeners]) l();
}

/** Run `fn` with a system active and put the previous one back (tests, the print sheet and the exports). */
export function withUnits<T>(units: UnitSystem, fn: () => T): T {
  const before = current;
  current = units;
  try {
    return fn();
  } finally {
    current = before;
  }
}

/** Distances: miles or kilometers. */
export const distanceValue = (mi: number): number => (isMetric() ? mi * MI_TO_KM : mi);
export const distanceUnit = (): string => (isMetric() ? "km" : "mi");

/** Speeds: mph or km/h. */
export const speedValue = (mph: number): number => (isMetric() ? mph * MI_TO_KM : mph);
export const speedUnit = (): string => (isMetric() ? "km/h" : "mph");

/** Temperatures: °F or °C. */
export const tempValue = (f: number): number => (isMetric() ? ((f - 32) * 5) / 9 : f);
export const tempUnit = (): string => (isMetric() ? "°C" : "°F");

/** Heights above sea level: feet or meters. */
export const elevationValue = (ft: number): number => (isMetric() ? ft * FT_TO_M : ft);
export const elevationUnit = (): string => (isMetric() ? "m" : "ft");

/** Rain and snow rates: inches or millimeters per hour. */
export const rateValue = (inHr: number): number => (isMetric() ? inHr * IN_TO_MM : inHr);
export const rateUnit = (): string => (isMetric() ? "mm/h" : "in/hr");

/** The load stays in pounds in both systems: the form field, the API and the rules are written in pounds. */
