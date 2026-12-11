import { describe, expect, it } from "vitest";
import { mergeSearch, parseUrlState, planQuery } from "./urlState";

const trip = {
  origin: "Denver, CO",
  destination: "Salt Lake City, UT",
  departure: "2026-12-10T09:00",
  tz: "America/Denver",
  weight: "35,000",
  interval: "25",
  scenario: "live" as const,
};

describe("mergeSearch", () => {
  it("keeps parameters that are not part of the trip (cost, language, view) after the trip query", () => {
    const merged = mergeSearch(planQuery(trip), "?origin=Old&mpg=7&lang=es&view=fleet");
    const q = new URLSearchParams(merged);
    expect(q.get("origin")).toBe("Denver, CO");
    expect(q.get("mpg")).toBe("7");
    expect(q.get("lang")).toBe("es");
    expect(q.get("view")).toBe("fleet");
    expect(merged.startsWith(planQuery(trip))).toBe(true);
  });

  it("drops stale trip parameters instead of duplicating them", () => {
    const merged = mergeSearch(planQuery(trip), "?origin=Old&scenario=demo&weight_lb=1");
    const q = new URLSearchParams(merged);
    expect(q.getAll("origin")).toEqual(["Denver, CO"]);
    expect(q.has("scenario")).toBe(false);
    expect(q.get("weight_lb")).toBe("35000");
  });

  it("with nothing to keep it is the trip query unchanged", () => {
    expect(mergeSearch(planQuery(trip), "")).toBe(planQuery(trip));
  });

  it("the merged address still parses as the same trip", () => {
    const parsed = parseUrlState(`?${mergeSearch(planQuery(trip), "?fuel=4&pay=40")}`);
    expect(parsed?.origin).toBe("Denver, CO");
    expect(parsed?.destination).toBe("Salt Lake City, UT");
  });
});
