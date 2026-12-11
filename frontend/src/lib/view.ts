/** Which screen the URL asks for. The "roles" are views of the same data: no login, nothing to protect. */

export type ViewName = "planner" | "fleet" | "driver";
export const VIEWS: readonly ViewName[] = ["planner", "fleet", "driver"];

export interface ViewState {
  view: ViewName;
  /** Fleet trip id, only for the driver view. */
  trip: string | null;
}

const TRIP_ID = /^[A-Za-z0-9-]{1,40}$/;

export function parseView(search: string): ViewState {
  const q = new URLSearchParams(search);
  const raw = q.get("view");
  const view = (VIEWS as readonly string[]).includes(raw ?? "") ? (raw as ViewName) : "planner";
  const trip = q.get("trip");
  return { view, trip: view === "driver" && trip !== null && TRIP_ID.test(trip) ? trip : null };
}

/** Relative link for a view; `planQuery` (already encoded) keeps the trip when going back to the planner. */
export function viewHref(view: ViewName, opts: { trip?: string; planQuery?: string } = {}): string {
  let href = `?view=${view}`;
  if (opts.trip) href += `&trip=${encodeURIComponent(opts.trip)}`;
  if (opts.planQuery) href += `&${opts.planQuery}`;
  return href;
}
