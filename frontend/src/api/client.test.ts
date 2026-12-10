import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, MSG_INTERNAL, MSG_NETWORK, createSequence, getJson } from "./client";

function respond(status: number, body: unknown, asText = false): Response {
  return new Response(asText ? String(body) : JSON.stringify(body), { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("api client", () => {
  it("returns the parsed body on success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(200, { ok: 1 })));
    await expect(getJson("/api/x")).resolves.toEqual({ ok: 1 });
  });
  it("uses the message of an ApiErrorBody", async () => {
    const body = { error: { code: "route_not_found", message: "No road route connects these places." } };
    vi.stubGlobal("fetch", vi.fn(async () => respond(422, body)));
    const err = await getJson("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "route_not_found", message: "No road route connects these places.", status: 422 });
  });
  it("keeps field errors and the service", async () => {
    const body = { error: { code: "validation_error", message: "Some fields are not valid.", fields: { weight_lb: "Enter a whole number from 0 to 150,000." }, service: "weather" } };
    vi.stubGlobal("fetch", vi.fn(async () => respond(400, body)));
    const err = (await getJson("/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err.fields).toEqual({ weight_lb: "Enter a whole number from 0 to 150,000." });
    expect(err.service).toBe("weather");
  });
  it("maps a non-JSON error page to the generic message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(400, "<html>Bad Request</html>", true)));
    const err = (await getJson("/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err.message).toBe(MSG_INTERNAL);
  });
  it("maps a network failure to the network message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const err = (await getJson("/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err.message).toBe(MSG_NETWORK);
  });
  it("is silent (AbortError) when the caller aborts", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener("abort", () => rej(new DOMException("Aborted", "AbortError")));
    })));
    const c = new AbortController();
    const p = getJson("/api/x", c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
  it("gives up after the timeout with the network message", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener("abort", () => rej(new DOMException("Aborted", "AbortError")));
    })));
    const p = getJson("/api/x").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(110_001);
    expect(((await p) as ApiError).message).toBe(MSG_NETWORK);
  });
});

describe("sequence guard", () => {
  it("only the latest request is current", () => {
    const s = createSequence();
    const a = s.next();
    const b = s.next();
    expect(s.isCurrent(a)).toBe(false);
    expect(s.isCurrent(b)).toBe(true);
  });
});
