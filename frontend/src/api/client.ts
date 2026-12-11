import { withOriginZone } from "../lib/planZone";
import type { ApiErrorBody, ConfigResponse, ErrorCode, FieldData, HeatmapResponse, PlanResponse, StopNeed, StopsResponse } from "./types";

export const MSG_NETWORK = "Cannot reach the server. Check your connection and try again.";
export const MSG_INTERNAL = "Something went wrong on our side.";
/** Slow servers: the free instance can take close to a minute to wake up. */
export const REQUEST_TIMEOUT_MS = 110_000;

export class ApiError extends Error {
  readonly code: ErrorCode | "network";
  readonly status: number;
  readonly fields: Record<string, string>;
  readonly service: string | undefined;
  /** The same messages as data (code + params), so the interface can write them in its own language. */
  readonly fieldsData: Record<string, FieldData>;
  constructor(
    code: ApiError["code"],
    message: string,
    status = 0,
    fields: Record<string, string> = {},
    service?: string,
    fieldsData: Record<string, FieldData> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.fields = fields;
    this.service = service;
    this.fieldsData = fieldsData;
  }
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

function isErrorBody(x: unknown): x is ApiErrorBody {
  if (typeof x !== "object" || x === null || !("error" in x)) return false;
  const err = (x as { error: unknown }).error;
  return typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string";
}

/**
 * GET JSON from the API. Throws ApiError (message ready for the user) or an AbortError
 * when the caller aborted (silent: a newer request replaced this one).
 */
export async function getJson<T>(path: string, signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  const inner = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    inner.abort();
  }, timeoutMs);
  const onOuterAbort = () => inner.abort();
  if (signal) {
    if (signal.aborted) inner.abort();
    else signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  try {
    let res: Response;
    try {
      res = await fetch(path, { signal: inner.signal, headers: { Accept: "application/json" } });
    } catch {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      throw new ApiError("network", MSG_NETWORK);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (timedOut) throw new ApiError("network", MSG_NETWORK);
      throw new ApiError("internal_error", MSG_INTERNAL, res.status);
    }
    if (!res.ok) {
      if (isErrorBody(body)) {
        const { code, message, fields, fields_data, service } = body.error;
        throw new ApiError(code, message, res.status, fields ?? {}, service, fields_data ?? {});
      }
      throw new ApiError("internal_error", MSG_INTERNAL, res.status);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

export const getConfig = (signal?: AbortSignal) => getJson<ConfigResponse>("/api/config", signal);
/** The plan, with its times on the origin's clock (see `withOriginZone`): every screen reads one zone for "the trip". */
export const getPlan = async (query: string, signal?: AbortSignal): Promise<PlanResponse> =>
  withOriginZone(await getJson<PlanResponse>(`/api/plan?${query}`, signal));
/** `heatmapQuery` is `plan.heatmap_query`, appended verbatim. */
export const getHeatmap = (heatmapQuery: string, signal?: AbortSignal) =>
  getJson<HeatmapResponse>(`/api/heatmap?${heatmapQuery}`, signal);

/** Sequence guard: only the latest request id is current; late answers are dropped. */
export function createSequence() {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (id: number) => id === current,
  };
}

/** Truck-relevant places around a point (on demand; the plan never depends on it). */
export const getStops = (lat: number, lon: number, need: StopNeed = "any", signal?: AbortSignal) =>
  getJson<StopsResponse>(`/api/stops?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&radius_mi=10&limit=12&need=${need}`, signal, 25_000);
