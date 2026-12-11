import { describe, expect, it } from "vitest";
import type { Place, PlanResponse } from "../api/types";
import { applyPicks, apiQuery, namePlace, pickQuery, tripPicks } from "./picks";
import type { TripValues } from "./validation";

const seattle = { label: "Seattle, WA", lat: 47.619, lon: -122.352 };
const spokane = { label: "Spokane, WA", lat: 47.667, lon: -117.433 };
const values = (patch: Partial<TripValues> = {}): TripValues => ({
  origin: "Seattle, WA",
  destination: "Spokane, WA",
  departure: "2026-12-12T09:00",
  tz: "America/Los_Angeles",
  weight: "35,000",
  interval: "25",
  scenario: "live",
  ...patch,
});

describe("tripPicks", () => {
  it("keeps a pick while the text is still its label", () => {
    expect(tripPicks(values({ originPick: seattle })).origin).toEqual(seattle);
    expect(tripPicks(values({ originPick: seattle, origin: " Seattle, WA " })).origin).toEqual(seattle);
  });

  it("drops a pick when the text changed afterwards", () => {
    expect(tripPicks(values({ originPick: seattle, origin: "Seattle, WA 98101" })).origin).toBeNull();
  });

  it("a typed place that is exactly one is resolved by the function it is given", () => {
    const resolve = (t: string) => (t === "Spokane, WA" ? spokane : null);
    expect(tripPicks(values(), resolve)).toEqual({ origin: null, destination: spokane });
  });
});

describe("apiQuery", () => {
  it("sends coordinates for a pick and the text for the rest", () => {
    const q = apiQuery(values({ originPick: seattle }), tripPicks(values({ originPick: seattle })));
    expect(q).toContain("origin=47.619%2C-122.352");
    expect(q).toContain("destination=Spokane%2C%20WA");
    expect(q).toContain("tz=America%2FLos_Angeles");
  });

  it("without picks it is the same query as the address bar's", () => {
    const v = values();
    expect(apiQuery(v, tripPicks(v))).toBe("origin=Seattle%2C%20WA&destination=Spokane%2C%20WA&departure=2026-12-12T09:00&tz=America%2FLos_Angeles&weight_lb=35000&interval_mi=25");
  });

  it("the coordinates are the ones of the pick, exactly", () => {
    expect(pickQuery(seattle)).toBe("47.619,-122.352");
  });
});

describe("naming the places of a plan", () => {
  const coords: Place = { query: "47.619,-122.352", label: "47.619, -122.352", lat: 47.619, lon: -122.352 };
  it("a place the server knew by coordinates takes the picked name", () => {
    expect(namePlace(coords, seattle)).toEqual({ query: "Seattle, WA", label: "Seattle, WA", lat: 47.619, lon: -122.352 });
  });
  it("the server may write the coordinates with a space", () => {
    expect(namePlace({ ...coords, query: "47.619, -122.352" }, seattle).label).toBe("Seattle, WA");
  });
  it("a place the server named itself is left alone", () => {
    const named: Place = { query: "Seattle, WA", label: "Seattle, WA", lat: 47.6, lon: -122.3 };
    expect(namePlace(named, seattle)).toBe(named);
    expect(namePlace(coords, null)).toBe(coords);
  });
  it("applyPicks fixes the plan's request, and returns the same plan when nothing was picked", () => {
    const plan = { request: { origin: coords, destination: { ...coords, query: "47.667,-117.433", lat: 47.667, lon: -117.433 } }, routes: [] } as unknown as PlanResponse;
    const named = applyPicks(plan, { origin: seattle, destination: spokane });
    expect(named.request.origin.label).toBe("Seattle, WA");
    expect(named.request.destination.label).toBe("Spokane, WA");
    expect(applyPicks(plan, { origin: null, destination: null })).toBe(plan);
  });
});
