import type { Checkpoint, Place, RiskLevel, RouteId } from "../api/types";
import { LEVELS } from "./risk";
import type { FirstRoute, RoutePreview, StreamEvent } from "./streamEvents";

/** The steps of a plan, in the order the server runs them. */
export const STEP_ORDER = ["places", "routing", "elevation", "weather", "alerts", "ranking"] as const;
export type StepId = (typeof STEP_ORDER)[number];
export type StepState = "done" | "now" | "wait";

/** What the page knows of a plan that is still being built. */
export interface PlanProgress {
  started: readonly StepId[];
  done: readonly StepId[];
  origin: Place | null;
  destination: Place | null;
  /** The first route, before the router has found the others. */
  preview: FirstRoute | null;
  routes: readonly RoutePreview[];
  weather: Readonly<Partial<Record<RouteId, readonly Checkpoint[]>>>;
  /** Checkpoints of the whole plan, when the server says so. */
  checkpointTotal: number | null;
}

export const emptyProgress = (): PlanProgress => ({ started: [], done: [], origin: null, destination: null, preview: null, routes: [], weather: {}, checkpointTotal: null });

/** The server's names for a stage, and the step each one is. */
const STAGE_NAMES: Readonly<Record<string, StepId>> = {
  places: "places",
  geocode: "places",
  geocoding: "places",
  routing: "routing",
  routes: "routing",
  elevation: "elevation",
  weather: "weather",
  alerts: "alerts",
  ranking: "ranking",
  scoring: "ranking",
};

const add = (list: readonly StepId[], ...ids: StepId[]): StepId[] => [...new Set([...list, ...ids])];

export function reduceProgress(p: PlanProgress, e: StreamEvent): PlanProgress {
  switch (e.type) {
    case "stage": {
      const step = STAGE_NAMES[e.stage];
      if (!step) return p;
      const checkpointTotal = e.checkpoints ?? p.checkpointTotal;
      if (e.status === "done") return { ...p, done: add(p.done, step), checkpointTotal };
      // The server runs the steps one after the other: a step that starts means the ones before it are over.
      return { ...p, started: add(p.started, step), done: add(p.done, ...STEP_ORDER.slice(0, STEP_ORDER.indexOf(step))), checkpointTotal };
    }
    case "places":
      return { ...p, done: add(p.done, "places"), origin: e.origin, destination: e.destination };
    case "preview":
      return { ...p, preview: e.route };
    case "routes":
      return { ...p, done: add(p.done, "places", "routing"), routes: e.routes };
    case "route_weather": {
      const weather = { ...p.weather, [e.routeId]: e.checkpoints };
      const complete = p.routes.length > 0 && p.routes.every((r) => weather[r.id] !== undefined);
      return { ...p, weather, started: add(p.started, "weather"), done: complete ? add(p.done, "weather") : p.done };
    }
    case "alerts":
      return { ...p, done: add(p.done, "alerts") };
    case "plan":
      return { ...p, done: [...STEP_ORDER] };
    default:
      return p;
  }
}

/** The one step that shows a spinner: the first that has started and is not done, else the first that is not done. */
export function nowStep(p: PlanProgress): StepId | null {
  const open = STEP_ORDER.filter((s) => !p.done.includes(s));
  return open.find((s) => p.started.includes(s)) ?? open[0] ?? null;
}

export function stepStates(p: PlanProgress): Array<{ id: StepId; state: StepState }> {
  const now = nowStep(p);
  return STEP_ORDER.map((id) => ({ id, state: p.done.includes(id) ? "done" : id === now ? "now" : "wait" }));
}

export function worstLevel(checkpoints: readonly Checkpoint[]): RiskLevel | null {
  let worst = -1;
  for (const c of checkpoints) worst = Math.max(worst, LEVELS.indexOf(c.level));
  return worst < 0 ? null : (LEVELS[worst] ?? null);
}
