import type { Place, PlanResponse } from "../api/types";
import type { PlacePick } from "./places";
import { planQuery } from "./urlState";
import { type TripValues, isCoordinates } from "./validation";

/** The picks that stand for the two fields: the picked suggestion while the text is still its label, else the typed place if it is exactly one. */
export interface TripPicks {
  origin: PlacePick | null;
  destination: PlacePick | null;
}

export const pickQuery = (p: PlacePick): string => `${p.lat},${p.lon}`;

const same = (text: string, pick: PlacePick | undefined): PlacePick | null => (pick && text.trim() === pick.label ? pick : null);

export function tripPicks(v: TripValues, resolveTyped?: (text: string) => PlacePick | null): TripPicks {
  return {
    origin: same(v.origin, v.originPick) ?? resolveTyped?.(v.origin) ?? null,
    destination: same(v.destination, v.destinationPick) ?? resolveTyped?.(v.destination) ?? null,
  };
}

/**
 * The query the server is asked: a picked place goes as its coordinates (the server does not look it up again).
 * The query kept for the address bar and the history, `planQuery`, keeps the names.
 */
export function apiQuery(v: TripValues, picks: TripPicks): string {
  return planQuery({
    ...v,
    origin: picks.origin ? pickQuery(picks.origin) : v.origin,
    destination: picks.destination ? pickQuery(picks.destination) : v.destination,
  });
}

/** A place the server knows only by its coordinates takes back the name the person picked. */
export function namePlace(place: Place, pick: PlacePick | null): Place {
  // The server may write the coordinates its own way ("47.619, -122.352"): what counts is that it was asked for them.
  if (!pick || !isCoordinates(place.query.trim()) || Math.abs(place.lat - pick.lat) > 0.001 || Math.abs(place.lon - pick.lon) > 0.001) return place;
  const { full_label: _unused, ...rest } = place;
  return { ...rest, query: pick.label, label: pick.label };
}

export function applyPicks(plan: PlanResponse, picks: TripPicks): PlanResponse {
  if (!picks.origin && !picks.destination) return plan;
  return {
    ...plan,
    request: { ...plan.request, origin: namePlace(plan.request.origin, picks.origin), destination: namePlace(plan.request.destination, picks.destination) },
  };
}
