import { tx } from "../i18n/progress";
import { type PlanProgress, emptyProgress, reduceProgress } from "../lib/planProgress";
import { applyPicks, apiQuery, namePlace, tripPicks } from "../lib/picks";
import { loadPlaces, loadedPlaces } from "../lib/placesIndex";
import { type PlaceIndex, resolveTyped } from "../lib/places";
import { withOriginZone } from "../lib/planZone";
import { type TripValues, isCoordinates } from "../lib/validation";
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

/** How long a submit waits for the places list that is still loading: longer and the geocoder is the better bet. */
export const PLACES_WAIT_MS = 4_000;

/**
 * The places list, for resolving a typed "City, ST" here instead of at the geocoder. The list is read when a place field
 * first gets the focus, so a trip typed and sent at once can arrive before it: wait for it (briefly) when a field needs it.
 */
async function placesFor(values: TripValues): Promise<PlaceIndex | null> {
  const ready = loadedPlaces();
  if (ready) return ready;
  const needed = tripPicks(values);
  const typed = (text: string, pick: unknown) => !pick && !isCoordinates(text.trim());
  if (!typed(values.origin, needed.origin) && !typed(values.destination, needed.destination)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PLACES_WAIT_MS);
  });
  try {
    return await Promise.race([loadPlaces().catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Find the plan for the form's trip, showing progress as the server reports it.
 * Places the person picked go as coordinates, so the server skips looking them up; the plan comes back with the
 * names that were picked. When the stream cannot be used, the plain endpoint answers (without progress).
 */
export async function runPlan({ values, signal, onProgress, announce, coordinates, byName }: RunOptions): Promise<PlanResponse> {
  const useCoordinates = coordinates && !byName;
  const index = useCoordinates ? await placesFor(values) : null;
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
