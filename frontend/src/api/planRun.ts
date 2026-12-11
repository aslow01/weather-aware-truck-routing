import { tx } from "../i18n/progress";
import { type PlanProgress, emptyProgress, reduceProgress } from "../lib/planProgress";
import { applyPicks, apiQuery, namePlace, tripPicks } from "../lib/picks";
import { loadedPlaces } from "../lib/placesIndex";
import { resolveTyped } from "../lib/places";
import { withOriginZone } from "../lib/planZone";
import type { TripValues } from "../lib/validation";
import { getPlan } from "./client";
import { StreamUnavailable, streamPlan } from "./planStream";
import type { PlanResponse } from "./types";

export interface RunOptions {
  values: TripValues;
  signal: AbortSignal;
  /** Called with what is known so far each time a new event arrives; `null` when the stream is not in use (the plain endpoint answers). */
  onProgress(progress: PlanProgress | null): void;
  /** Send picked places as coordinates. Off in the recorded-data mode, where the server only knows places by name. */
  coordinates: boolean;
  /** The trip is one of the example trips: the server keeps those planned under their names, so they go by name. */
  byName?: boolean;
  /** Words for the screen reader, said once when the routes are known. */
  announce(message: string): void;
}

/**
 * Find the plan for the form's trip, showing progress as the server reports it.
 * Places the person picked go as coordinates, so the server skips looking them up; the plan comes back with the
 * names that were picked. When the stream cannot be used, the plain endpoint answers (without progress).
 */
export async function runPlan({ values, signal, onProgress, announce, coordinates, byName }: RunOptions): Promise<PlanResponse> {
  const useCoordinates = coordinates && !byName;
  const index = useCoordinates ? loadedPlaces() : null;
  const picks = useCoordinates ? tripPicks(values, index ? (text) => resolveTyped(index, text) : undefined) : { origin: null, destination: null };
  const query = apiQuery(values, picks);
  let progress = emptyProgress();
  onProgress(progress); // the steps show before the first word from the server
  try {
    const plan = await streamPlan(query, {
      signal,
      onEvent: (event) => {
        const named = event.type === "places" ? { ...event, origin: namePlace(event.origin, picks.origin), destination: namePlace(event.destination, picks.destination) } : event;
        progress = reduceProgress(progress, named);
        if (event.type === "routes") announce(tx("announce.routes", { count: event.routes.length }));
        if (event.type !== "plan") onProgress(progress);
      },
    });
    return applyPicks(withOriginZone(plan), picks);
  } catch (e) {
    if (!(e instanceof StreamUnavailable)) throw e;
    onProgress(null);
    return applyPicks(await getPlan(query, signal), picks);
  }
}
