import type { RouteId } from "../api/types";

/** Route line styles. */
export interface RouteStyle {
  color: string;
  weight: number;
  opacity: number;
  dashArray: string | null;
  casing: { color: string; weight: number } | null;
}

export const COLOR_RECOMMENDED = "#1D4ED8";
export const COLOR_OTHER = "#475569";
export const COLOR_OTHER_SELECTED = "#1E293B";

/** Dash of the 1st and 2nd non-recommended route in id order. */
const DASHES = ["10 8", "2 8"] as const;

export interface RouteStyleInput {
  id: RouteId;
  recommended: boolean;
  selected: boolean;
  /** Position among the non-recommended routes in id order (0 or 1). */
  otherIndex: number;
}

export function routeStyle(i: RouteStyleInput): RouteStyle {
  if (i.recommended) {
    return { color: COLOR_RECOMMENDED, weight: 6, opacity: 1, dashArray: null, casing: { color: "#FFFFFF", weight: 9 } };
  }
  const dash = DASHES[Math.min(i.otherIndex, 1)] ?? DASHES[0];
  if (i.selected) {
    return { color: COLOR_OTHER_SELECTED, weight: 6, opacity: 1, dashArray: dash, casing: { color: "#FFFFFF", weight: 9 } };
  }
  return { color: COLOR_OTHER, weight: 4, opacity: 0.85, dashArray: dash, casing: null };
}

/** Where a route label sits along the route: keeps three labels apart on shared roads. */
export function labelFraction(id: RouteId): number {
  return id === "A" ? 0.4 : id === "B" ? 0.5 : 0.6;
}
