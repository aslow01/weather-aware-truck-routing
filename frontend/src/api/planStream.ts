import { NdjsonSplitter } from "../lib/ndjson";
import { type StreamEvent, isPlan, parseStreamEvent } from "../lib/streamEvents";
import { ApiError, MSG_INTERNAL, REQUEST_TIMEOUT_MS } from "./client";
import type { ApiErrorBody, PlanResponse } from "./types";

/** The stream cannot be used (not there, cut, not what it says): the caller asks `/api/plan` instead. Never shown to the user. */
export class StreamUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "StreamUnavailable";
  }
}

/** A server without the endpoint answers 404, 405 or 501: do not ask again until the page is reloaded. */
let missing = false;
export const resetStreamSupport = (): void => {
  missing = false;
};

export interface StreamOptions {
  signal?: AbortSignal | undefined;
  onEvent(event: StreamEvent): void;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function apiErrorFrom(body: ApiErrorBody["error"], status: number): ApiError {
  const { code, message, fields, fields_data, service } = body;
  return new ApiError(code, message || MSG_INTERNAL, status, fields ?? {}, service, fields_data ?? {});
}

function errorBody(x: unknown): ApiErrorBody["error"] | null {
  if (typeof x !== "object" || x === null || !("error" in x)) return null;
  const e = (x as { error: unknown }).error;
  return typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string" ? (e as ApiErrorBody["error"]) : null;
}

/** A plan from a server that answers plain JSON (a proxy, or the old endpoint): the same as one `plan` event. */
function planFromJson(text: string): PlanResponse {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new StreamUnavailable("the answer is not JSON");
  }
  if (!isPlan(body)) throw new StreamUnavailable("the answer is not a plan");
  return body;
}

/**
 * Ask for a plan as a stream of events (`GET /api/plan/stream`, one JSON object per line) and hand each one to
 * `onEvent` as it arrives. Resolves with the plan. Rejects with `ApiError` for an answer from the server (a refused
 * request, or an `error` event), with an AbortError when the caller stopped it, and with `StreamUnavailable` for
 * anything that means "use the plain endpoint instead".
 */
export async function streamPlan(query: string, opts: StreamOptions): Promise<PlanResponse> {
  if (missing) throw new StreamUnavailable("the server has no stream");
  const doFetch = opts.fetchImpl ?? fetch;
  const inner = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    inner.abort();
  }, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onOuterAbort = () => inner.abort();
  if (opts.signal?.aborted) inner.abort();
  else opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const aborted = () => new DOMException("Aborted", "AbortError");

  try {
    let res: Response;
    try {
      res = await doFetch(`/api/plan/stream?${query}`, { signal: inner.signal, headers: { Accept: "application/x-ndjson, application/json;q=0.5" } });
    } catch {
      if (opts.signal?.aborted) throw aborted();
      throw new StreamUnavailable(timedOut ? "timeout" : "network");
    }

    if (!res.ok) {
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        missing = true;
        throw new StreamUnavailable("the server has no stream");
      }
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        if (opts.signal?.aborted) throw aborted();
      }
      const err = errorBody(body);
      if (err) throw apiErrorFrom(err, res.status);
      throw new StreamUnavailable(`status ${res.status}`);
    }

    const type = res.headers.get("content-type") ?? "";
    if (type.includes("application/json") || !res.body) {
      let text: string;
      try {
        text = await res.text();
      } catch {
        if (opts.signal?.aborted) throw aborted();
        throw new StreamUnavailable("cut");
      }
      return planFromJson(text);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const splitter = new NdjsonSplitter();
    const got: { plan: PlanResponse | null; done: boolean } = { plan: null, done: false };

    const handle = (lines: string[]): void => {
      for (const line of lines) {
        let event: StreamEvent;
        try {
          event = parseStreamEvent(line);
        } catch (e) {
          throw new StreamUnavailable(e instanceof Error ? e.message : "bad line");
        }
        if (event.type === "error") throw apiErrorFrom(event.error, event.status ?? res.status);
        if (event.type === "plan") got.plan = event.plan;
        if (event.type === "done") got.done = true;
        opts.onEvent(event);
        if (got.plan || got.done) return;
      }
    };

    try {
      while (!got.plan && !got.done) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          if (opts.signal?.aborted) throw aborted();
          throw new StreamUnavailable(timedOut ? "timeout" : "cut");
        }
        if (chunk.done) {
          handle(splitter.push(decoder.decode()));
          handle(splitter.flush());
          break;
        }
        handle(splitter.push(decoder.decode(chunk.value, { stream: true })));
      }
    } catch (e) {
      if (e instanceof Error && e.name === "StreamProtocolError") throw new StreamUnavailable(e.message);
      throw e;
    } finally {
      void reader.cancel().catch(() => undefined);
    }
    if (!got.plan) throw new StreamUnavailable("the stream ended without a plan");
    return got.plan;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}
