import type { ApiErrorBody, Checkpoint, Place, PlanResponse, RiskLevel, RouteId, RouteOption } from "../api/types";
import { StreamProtocolError } from "./ndjson";
import { LEVELS } from "./risk";

/**
 * One line of `GET /api/plan/stream`, read and checked. The line says what it is in `type` (`event` is accepted too).
 *
 *   {"type":"stage","stage":"geocode|routing|elevation|weather|alerts|ranking"}   a step has started
 *   {"type":"places","origin":Place,"destination":Place}
 *   {"type":"preview","route":{"distance_mi","duration_s","geometry"}}            the first route, before the others
 *   {"type":"routes","routes":[{id,name,geometry,distance_mi,duration_s,...}]}    every route, without weather
 *   {"type":"route_weather","route_id":"A","checkpoints":[Checkpoint,...],...}    one route's weather
 *   {"type":"alerts",...}   {"type":"elevation",...}                              read, not drawn
 *   {"type":"plan","plan":PlanResponse}  {"type":"done"}
 *   {"type":"error","status":502,"error":{code,message,fields?,fields_data?,service?}}
 *
 * Progress events are help for the screen: one that is not well formed is ignored. `plan` is the answer and must be a
 * plan; `error` ends the request.
 */
export type StreamEvent =
  | { type: "stage"; stage: string; status: "start" | "done"; checkpoints: number | null }
  | { type: "places"; origin: Place; destination: Place }
  | { type: "preview"; route: FirstRoute }
  | { type: "routes"; routes: RoutePreview[] }
  | { type: "route_weather"; routeId: RouteId; checkpoints: Checkpoint[] }
  | { type: "alerts"; count: number | null }
  | { type: "plan"; plan: PlanResponse }
  | { type: "done" }
  | { type: "error"; error: ApiErrorBody["error"]; status: number | null }
  | { type: "unknown" };

/** A route as soon as it is known: where it goes and how long it is, before any weather. */
export type RoutePreview = Pick<RouteOption, "geometry" | "distance_mi" | "duration_s"> & { id: RouteId } & Partial<Pick<RouteOption, "name" | "source" | "arrival_utc">>;
/** The first route the router returned: no id yet, the options are still being looked for. */
export type FirstRoute = Pick<RoutePreview, "geometry" | "distance_mi" | "duration_s">;

const ROUTE_IDS: readonly string[] = ["A", "B", "C"];
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isRouteId = (x: unknown): x is RouteId => typeof x === "string" && ROUTE_IDS.includes(x);

function readPlace(x: unknown): Place | null {
  if (!isRecord(x) || typeof x["label"] !== "string" || !isNum(x["lat"]) || !isNum(x["lon"])) return null;
  return { ...(x as unknown as Place), query: typeof x["query"] === "string" ? x["query"] : x["label"] };
}

function readRoute(x: unknown): RoutePreview | null {
  if (!isRecord(x) || !isRouteId(x["id"]) || typeof x["geometry"] !== "string" || !isNum(x["distance_mi"]) || !isNum(x["duration_s"])) return null;
  const out: RoutePreview = { id: x["id"], geometry: x["geometry"], distance_mi: x["distance_mi"], duration_s: x["duration_s"] };
  if (typeof x["name"] === "string") out.name = x["name"];
  if (x["source"] === "osrm_primary" || x["source"] === "osrm_alternative" || x["source"] === "via_waypoint") out.source = x["source"];
  if (typeof x["arrival_utc"] === "string") out.arrival_utc = x["arrival_utc"];
  return out;
}

function readFirstRoute(x: unknown): FirstRoute | null {
  if (!isRecord(x) || typeof x["geometry"] !== "string" || !isNum(x["distance_mi"]) || !isNum(x["duration_s"])) return null;
  return { geometry: x["geometry"], distance_mi: x["distance_mi"], duration_s: x["duration_s"] };
}

function readCheckpoint(x: unknown): Checkpoint | null {
  if (!isRecord(x) || !isNum(x["index"]) || !isNum(x["lat"]) || !isNum(x["lon"]) || !isNum(x["mile"])) return null;
  if (typeof x["level"] !== "string" || !LEVELS.includes(x["level"] as RiskLevel)) return null;
  return x as unknown as Checkpoint;
}

/** Plan check at the border: the parts the page reads without asking. The full shape is the contract's job. */
export function isPlan(x: unknown): x is PlanResponse {
  return (
    isRecord(x) &&
    Array.isArray(x["routes"]) &&
    x["routes"].length > 0 &&
    x["routes"].every((r) => isRecord(r) && isRouteId(r["id"])) &&
    isRecord(x["recommendation"]) &&
    isRecord(x["request"])
  );
}

function readError(x: unknown): ApiErrorBody["error"] {
  if (isRecord(x) && typeof x["code"] === "string" && typeof x["message"] === "string") return x as unknown as ApiErrorBody["error"];
  return { code: "internal_error", message: "" };
}

const UNKNOWN: StreamEvent = { type: "unknown" };

export function parseStreamEvent(line: string): StreamEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new StreamProtocolError("a line of the stream is not JSON");
  }
  if (!isRecord(raw)) throw new StreamProtocolError("a line of the stream is not an object");
  const kind = raw["event"] ?? raw["type"];
  if (typeof kind !== "string") throw new StreamProtocolError("a line of the stream has no event name");

  switch (kind) {
    case "stage": {
      if (typeof raw["stage"] !== "string") return UNKNOWN;
      return { type: "stage", stage: raw["stage"], status: raw["status"] === "done" ? "done" : "start", checkpoints: isNum(raw["checkpoints"]) ? raw["checkpoints"] : null };
    }
    case "places": {
      const origin = readPlace(raw["origin"]);
      const destination = readPlace(raw["destination"]);
      return origin && destination ? { type: "places", origin, destination } : UNKNOWN;
    }
    case "preview": {
      const route = readFirstRoute(raw["route"]);
      return route ? { type: "preview", route } : UNKNOWN;
    }
    case "routes": {
      if (!Array.isArray(raw["routes"])) return UNKNOWN;
      const routes = raw["routes"].map(readRoute).filter((r): r is RoutePreview => r !== null);
      return routes.length > 0 ? { type: "routes", routes } : UNKNOWN;
    }
    case "route_weather": {
      const route = isRecord(raw["route"]) ? raw["route"] : null;
      const id = raw["route_id"] ?? route?.["id"];
      const list = raw["checkpoints"] ?? route?.["checkpoints"];
      if (!isRouteId(id) || !Array.isArray(list)) return UNKNOWN;
      return { type: "route_weather", routeId: id, checkpoints: list.map(readCheckpoint).filter((c): c is Checkpoint => c !== null) };
    }
    case "alerts":
      return { type: "alerts", count: isNum(raw["count"]) ? raw["count"] : null };
    case "plan": {
      const plan = raw["plan"] ?? raw["data"];
      if (!isPlan(plan)) throw new StreamProtocolError("the plan event does not carry a plan");
      return { type: "plan", plan };
    }
    case "done":
      return { type: "done" };
    case "error":
      return { type: "error", error: readError(raw["error"]), status: isNum(raw["status"]) ? raw["status"] : null };
    default:
      return UNKNOWN;
  }
}
