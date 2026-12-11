import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./client";
import { StreamUnavailable, resetStreamSupport, streamPlan } from "./planStream";
import type { StreamEvent } from "../lib/streamEvents";

const enc = new TextEncoder();
const plan = { request: {}, routes: [{ id: "A" }], recommendation: {} };
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const FULL = [
  line({ event: "stage", stage: "places" }),
  line({ event: "places", origin: { label: "A", lat: 1, lon: 2 }, destination: { label: "B", lat: 3, lon: 4 } }),
  line({ event: "plan", plan }),
  line({ event: "done" }),
].join("");

/** A fetch that answers with `chunks` (text), one `read()` each, with the headers given. */
function fakeFetch(chunks: string[], init: { status?: number; type?: string } = {}): typeof fetch {
  return (async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    });
    return new Response(body, { status: init.status ?? 200, headers: { "content-type": init.type ?? "application/x-ndjson" } });
  }) as typeof fetch;
}

const collect = () => {
  const events: StreamEvent[] = [];
  return { events, onEvent: (e: StreamEvent) => events.push(e) };
};

beforeEach(() => resetStreamSupport());

describe("streamPlan", () => {
  it("hands each event to the caller in order and resolves with the plan", async () => {
    const { events, onEvent } = collect();
    const result = await streamPlan("origin=A", { onEvent, fetchImpl: fakeFetch([FULL]) });
    expect(result).toEqual(plan);
    expect(events.map((e) => e.type)).toEqual(["stage", "places", "plan"]);
  });

  it("is the same whatever the chunks: one byte at a time", async () => {
    const { events, onEvent } = collect();
    const result = await streamPlan("q", { onEvent, fetchImpl: fakeFetch([...FULL].map((c) => c)) });
    expect(result).toEqual(plan);
    expect(events).toHaveLength(3);
  });

  it("splits a multi-byte character cut between two chunks", async () => {
    const text = line({ event: "plan", plan: { ...plan, note: "café → mañana" } });
    const bytes = enc.encode(text);
    const cut = bytes.indexOf(0xc3) + 1;
    const fetchImpl = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, cut));
          c.enqueue(bytes.slice(cut));
          c.close();
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    }) as typeof fetch;
    const result = (await streamPlan("q", { onEvent: () => undefined, fetchImpl })) as unknown as { note: string };
    expect(result.note).toBe("café → mañana");
  });

  it("an error event is an ApiError, with its fields", async () => {
    const body = { code: "location_not_found", message: "We could not find it.", fields: { origin: "nope" }, fields_data: { origin: { code: "x", params: {} } } };
    const failure = streamPlan("q", { onEvent: () => undefined, fetchImpl: fakeFetch([line({ event: "stage", stage: "places" }), line({ event: "error", error: body })]) });
    await expect(failure).rejects.toMatchObject({ name: "ApiError", code: "location_not_found", fields: { origin: "nope" } });
    await expect(failure).rejects.toBeInstanceOf(ApiError);
  });

  it("an error event keeps the status the server gave it, not the 200 of the stream", async () => {
    const failure = streamPlan("q", { onEvent: () => undefined, fetchImpl: fakeFetch([line({ type: "error", status: 503, error: { code: "busy", message: "Busy." } })]) });
    await expect(failure).rejects.toMatchObject({ code: "busy", status: 503 });
  });

  it("a plan with no routes, or a route with no id, is not a plan: use the plain endpoint", async () => {
    for (const bad of [{ request: {}, routes: [], recommendation: {} }, { request: {}, routes: [{}], recommendation: {} }]) {
      const fetchImpl = fakeFetch([line({ type: "plan", plan: bad })]);
      await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toBeInstanceOf(StreamUnavailable);
    }
  });

  it("a busy server (503) is an API error with its code, not a missing stream", async () => {
    const body = JSON.stringify({ error: { code: "busy", message: "The planner is busy right now." } });
    const fetchImpl = (async () => new Response(body, { status: 503, headers: { "content-type": "application/json", "retry-after": "5" } })) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toMatchObject({ code: "busy", status: 503 });
    // and the next plan still tries the stream
    const { events, onEvent } = collect();
    await streamPlan("q", { onEvent, fetchImpl: fakeFetch([FULL]) });
    expect(events).toHaveLength(3);
  });

  it("a request the server refuses up front (422 with the error body) is an ApiError too", async () => {
    const json = JSON.stringify({ error: { code: "validation_error", message: "Fix it.", fields: { departure: "late" } } });
    const fetchImpl = (async () => new Response(json, { status: 422, headers: { "content-type": "application/json" } })) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toMatchObject({ code: "validation_error", status: 422 });
  });

  it("404 means there is no stream: unavailable, and not asked again", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toBeInstanceOf(StreamUnavailable);
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toBeInstanceOf(StreamUnavailable);
    expect(calls).toBe(1);
  });

  it("a 500 with no error body, a network failure and a cut stream mean 'use the plain endpoint'", async () => {
    const boom = (async () => new Response("<html>", { status: 500 })) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl: boom })).rejects.toBeInstanceOf(StreamUnavailable);
    const down = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl: down })).rejects.toBeInstanceOf(StreamUnavailable);
    const early = fakeFetch([line({ event: "stage", stage: "places" })]);
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl: early })).rejects.toBeInstanceOf(StreamUnavailable);
  });

  it("a stream that dies half way is unavailable, not a plan", async () => {
    const fetchImpl = (async () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(line({ event: "stage", stage: "places" })));
        },
        pull() {
          throw new Error("reset");
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    }) as typeof fetch;
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl })).rejects.toBeInstanceOf(StreamUnavailable);
  });

  it("a line that is not JSON is unavailable", async () => {
    await expect(streamPlan("q", { onEvent: () => undefined, fetchImpl: fakeFetch(["<html>oops</html>\n"]) })).rejects.toBeInstanceOf(StreamUnavailable);
  });

  it("plain JSON (a proxy that does not stream, a mocked endpoint) is read as the plan", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify(plan, null, 2), { headers: { "content-type": "application/json" } })) as typeof fetch;
    expect(await streamPlan("q", { onEvent: () => undefined, fetchImpl })).toEqual(plan);
  });

  it("rejects with AbortError when the caller stops it", async () => {
    const ctrl = new AbortController();
    const fetchImpl = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      })) as typeof fetch;
    const pending = streamPlan("q", { onEvent: () => undefined, fetchImpl, signal: ctrl.signal });
    ctrl.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("asks for the query it was given", async () => {
    let seen = "";
    const fetchImpl = (async (url: string) => {
      seen = url;
      return new Response(FULL, { headers: { "content-type": "application/x-ndjson" } });
    }) as unknown as typeof fetch;
    await streamPlan("origin=A&destination=B", { onEvent: () => undefined, fetchImpl });
    expect(seen).toBe("/api/plan/stream?origin=A&destination=B");
  });
});
