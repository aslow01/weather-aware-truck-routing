import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePlaces } from "../lib/places";
import type { TripValues } from "../lib/validation";
import { resetStreamSupport } from "./planStream";
import { runPlan } from "./planRun";

const index = parsePlaces("#places-us v1\nDenver\tCO\t39.762\t-104.876\t715522\nSalt Lake City\tUT\t40.777\t-111.931\t217783\n");
const places = vi.hoisted(() => ({ loaded: true, load: null as null | (() => Promise<unknown>) }));
vi.mock("../lib/placesIndex", () => ({
  loadedPlaces: () => (places.loaded ? index : null),
  loadPlaces: () => (places.load ? places.load() : Promise.resolve(index)),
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
  places.loaded = true;
  places.load = null;
  vi.useRealTimers();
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

  it("waits for the places list when it is still loading, so a typed City, ST is not left to the geocoder", async () => {
    places.loaded = false;
    places.load = async () => {
      places.loaded = true; // the list arrives a moment after the person pressed the button
      return index;
    };
    const urls = spy();
    await run({});
    const sent = decodeURIComponent(urls[0]!);
    expect(sent).toContain("origin=39.762,-104.876");
    expect(sent).toContain("destination=40.777,-111.931");
  });

  it("does not wait for the list when both places are already coordinates or picks", async () => {
    places.loaded = false;
    const load = vi.fn(() => new Promise<never>(() => {}));
    places.load = load;
    const urls = spy();
    const pick = { label: "Denver, CO", lat: 39.762, lon: -104.876 };
    await runPlan({ values: { ...trip, origin: "Denver, CO", originPick: pick, destination: "40.777,-111.931" }, signal: new AbortController().signal, onProgress: () => {}, announce: () => {}, coordinates: true });
    expect(load).not.toHaveBeenCalled();
    expect(decodeURIComponent(urls[0]!)).toContain("origin=39.762,-104.876");
  });

  it("gives up on a list that does not arrive and sends the names", async () => {
    vi.useFakeTimers();
    places.loaded = false;
    places.load = () => new Promise<never>(() => {});
    const urls = spy();
    const done = run({});
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(decodeURIComponent(urls[0]!)).toContain("origin=Denver, CO");
  });

  it("sends the names when the list cannot be read", async () => {
    places.loaded = false;
    places.load = () => Promise.reject(new Error("places 500"));
    const urls = spy();
    await run({});
    expect(decodeURIComponent(urls[0]!)).toContain("origin=Denver, CO");
  });
});
