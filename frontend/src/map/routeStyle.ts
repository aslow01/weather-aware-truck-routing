import type { RouteId } from "../api/types";

export interface LineLayer {
  color: string;
  weight: number;
  opacity: number;
}

/** Route line styles. Every route draws up to three paths, bottom to top: halo, casing, line. */
export interface RouteStyle {
  color: string;
  weight: number;
  opacity: number;
  dashArray: string | null;
  lineCap: "round";
  /** Soft shadow under the recommended and the selected route. */
  halo: LineLayer | null;
  /** White edge that separates the line from the basemap and from the other routes. */
  casing: LineLayer;
}

export const COLOR_RECOMMENDED = "#1D4ED8";
export const COLOR_OTHER = "#475569";
export const COLOR_OTHER_SELECTED = "#1E293B";
const INK = "#0D1321";
const WHITE = "#FFFFFF";

/** Dash of the 1st and 2nd non-recommended route in id order (round caps turn `2 8` into dots). */
const DASHES = ["10 8", "2 8"] as const;

export interface RouteStyleInput {
  id: RouteId;
  recommended: boolean;
  selected: boolean;
  /** Position among the non-recommended routes in id order (0 or 1). */
  otherIndex: number;
}

const HALO: LineLayer = { color: INK, weight: 14, opacity: 0.1 };

export function routeStyle(i: RouteStyleInput): RouteStyle {
  if (i.recommended) {
    return {
      color: COLOR_RECOMMENDED,
      weight: 6,
      opacity: 1,
      dashArray: null,
      lineCap: "round",
      halo: HALO,
      casing: { color: WHITE, weight: 10, opacity: 1 },
    };
  }
  const dash = DASHES[Math.min(i.otherIndex, 1)] ?? DASHES[0];
  if (i.selected) {
    return {
      color: COLOR_OTHER_SELECTED,
      weight: 6,
      opacity: 1,
      dashArray: dash,
      lineCap: "round",
      halo: HALO,
      casing: { color: WHITE, weight: 10, opacity: 1 },
    };
  }
  return {
    color: COLOR_OTHER,
    weight: 4,
    opacity: 0.9,
    dashArray: dash,
    lineCap: "round",
    halo: null,
    casing: { color: WHITE, weight: 7, opacity: 0.9 },
  };
}

/** Where a route label sits along the route: keeps three labels apart on shared roads. */
export function labelFraction(id: RouteId): number {
  return id === "A" ? 0.4 : id === "B" ? 0.5 : 0.6;
}
