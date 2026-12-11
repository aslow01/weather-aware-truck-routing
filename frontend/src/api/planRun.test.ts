import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePlaces } from "../lib/places";
import type { TripValues } from "../lib/validation";
import { resetStreamSupport } from "./planStream";
import { runPlan } from "./planRun";

vi.mock("../lib/placesIndex", () => ({
  loadedPlaces: () => parsePlaces("#places-us v1\nDenver\tCO\t39.762\t-104.876\t715522\nSalt Lake City\tUT\t40.777\t-111.931\t217783\n"),
}));

const plan = { request: { origin: { query: "x", label: "x", lat: 0, lon: 0 }, destination: { query: "y", label: "y", lat: 0, lon: 0 } }, routes: [{ id: "A", checkpoints: [] }], recommendation: {}, meta: {} };
const body = `${JSON.stringify({ type: "plan", plan })}\n${JSON.stringify({ type: "done" })}\n`;
const trip: TripValues = { origin: "Denver, CO", destination: "Salt Lake City, UT", departure: "2026-12-10T16:00", tz: "America/Denver", weight: "35,000", interval: "25", scenario: "live" };

function spy() {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
  });
  return urls;
}
const run = (extra: { byName?: boolean }) => runPlan({ values: trip, signal: new AbortController().signal, onProgress: () => {}, announce: () => {}, coordinates: true, ...extra });

afterEach(() => {
  vi.unstubAllGlobals();
  resetStreamSupport();
});

describe("runPlan: names or coordinates", () => {
  it("sends a place typed exactly as City, ST as its coordinates once the index is loaded", async () => {
    const urls = spy();
    await run({});
    expect(decodeURIComponent(urls[0]!)).toContain("origin=39.762,-104.876");
  });

  it("sends an example trip by name, so the server finds the plan it kept warm", async () => {
    const urls = spy();
    await run({ byName: true });
    expect(decodeURIComponent(urls[0]!)).toContain("origin=Denver, CO");
    expect(decodeURIComponent(urls[0]!)).toContain("destination=Salt Lake City, UT");
  });
});
