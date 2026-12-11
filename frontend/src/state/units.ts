import { UNITS_PARAM, UNITS_STORAGE_KEY, type UnitSystem, applyUnits, detectUnits, isUnitSystem } from "../lib/units";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(UNITS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** First paint: `?units=` in the address, then the saved choice, then imperial. Returns the system chosen. */
export function initUnits(): UnitSystem {
  const units = detectUnits({ search: window.location.search, stored: readStored() });
  applyUnits(units);
  // A system asked for in the address is a choice: it is remembered like one made with the switch.
  if (isUnitSystem(new URLSearchParams(window.location.search).get(UNITS_PARAM))) remember(units);
  return units;
}

function remember(units: UnitSystem): void {
  try {
    window.localStorage.setItem(UNITS_STORAGE_KEY, units);
  } catch {
    /* storage blocked: the choice lasts until the tab closes */
  }
}

/** The user picked a system: switch, remember it and mirror it in the address (`?units=`, so a shared link keeps it). */
export function changeUnits(units: UnitSystem): void {
  if (!isUnitSystem(units)) return;
  applyUnits(units);
  remember(units);
  const url = new URL(window.location.href);
  if (units === "imperial") url.searchParams.delete(UNITS_PARAM);
  else url.searchParams.set(UNITS_PARAM, units);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}
