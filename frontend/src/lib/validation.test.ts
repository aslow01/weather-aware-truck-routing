import { describe, expect, it } from "vitest";
import { MSG, cleanPlace, departureWindow, validateTrip, type TripValues } from "./validation";
import { parseUrlState, planQuery } from "./urlState";

const NOW = Date.parse("2026-12-10T15:00:00Z");
const base: TripValues = {
  origin: "Denver, CO",
  destination: "Salt Lake City, UT",
  departure: "2026-12-10T09:00",
  tz: "America/Denver",
  weight: "35,000",
  interval: "25",
  scenario: "live",
};
const v = (o: Partial<TripValues>) => validateTrip({ ...base, ...o }, NOW);

describe("client validation mirrors the server", () => {
  it("accepts the canonical trip", () => {
    expect(v({})).toEqual({});
  });
  it("origin: required, length, coordinates", () => {
    expect(v({ origin: "   " }).origin).toBe(MSG.originRequired);
    expect(v({ destination: "" }).destination).toBe(MSG.destinationRequired);
    expect(v({ origin: "D" }).origin).toBe(MSG.tooShort);
    expect(v({ origin: "é".repeat(200) }).origin).toBeUndefined();
    expect(v({ origin: "é".repeat(201) }).origin).toBe(MSG.tooLong);
    expect(v({ origin: "x".repeat(1001) }).origin).toBe(MSG.tooLong);
    expect(v({ origin: "95, -100" }).origin).toBe(MSG.latRange);
    expect(v({ origin: "40, -190" }).origin).toBe(MSG.lonRange);
    expect(v({ origin: "39.7392, -104.9903" }).origin).toBeUndefined();
    expect(v({ origin: "39.7392\u2212, -104.99" }).origin).toBeUndefined();
  });
  it("cleans control and format characters and collapses spaces", () => {
    expect(cleanPlace("  Den\u200Bver,\t  CO ")).toBe("Denver, CO");
    expect(cleanPlace("\u221245, 10")).toBe("-45, 10");
  });
  it("departure: format, existence and window", () => {
    expect(v({ departure: "" }).departure).toBe(MSG.departureRequired);
    expect(v({ departure: "2026-12-10 09:00" }).departure).toBe(MSG.departureFormat);
    expect(v({ departure: "2026-02-30T09:00" }).departure).toBe(MSG.departureInvalid);
    expect(v({ departure: "2026-12-10T07:00" }).departure).toBeUndefined();
    expect(v({ departure: "2026-12-10T06:59" }).departure).toBe("Departure is in the past. Choose Thu, Dec 10, 7:00 AM MST or later.");
    expect(v({ departure: "2026-12-15T08:00" }).departure).toBeUndefined();
    expect(v({ departure: "2026-12-15T08:01" }).departure).toBe("Departure can be at most 5 days ahead (Tue, Dec 15, 8:00 AM MST or earlier).");
  });
  it("weight: commas ok, decimals and letters rejected", () => {
    expect(v({ weight: "35000" }).weight_lb).toBeUndefined();
    expect(v({ weight: "0" }).weight_lb).toBeUndefined();
    expect(v({ weight: "150,000" }).weight_lb).toBeUndefined();
    expect(v({ weight: "35.000" }).weight_lb).toBe(MSG.weight);
    expect(v({ weight: "35000.5" }).weight_lb).toBe(MSG.weight);
    expect(v({ weight: "-5" }).weight_lb).toBe(MSG.weight);
    expect(v({ weight: "150001" }).weight_lb).toBe(MSG.weight);
    expect(v({ weight: "" }).weight_lb).toBe(MSG.weightRequired);
  });
  it("interval", () => {
    expect(v({ interval: "30" }).interval_mi).toBe(MSG.interval);
  });
  it("returns every error together", () => {
    expect(Object.keys(v({ origin: "", destination: "", weight: "x" }))).toEqual(["origin", "destination", "weight_lb"]);
  });
  it("window bounds are inclusive", () => {
    const w = departureWindow(NOW);
    expect(new Date(w.minMs).toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(new Date(w.maxMs).toISOString()).toBe("2026-12-15T15:00:00.000Z");
  });
});

describe("url state", () => {
  it("writes the canonical query", () => {
    expect(planQuery(base)).toBe(
      "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-12-10T09:00&tz=America%2FDenver&weight_lb=35000&interval_mi=25",
    );
    expect(planQuery({ ...base, scenario: "demo" })).toMatch(/&scenario=demo$/);
  });
  it("round-trips hostile characters exactly", () => {
    for (const origin of ["A&B=C#D%E+F", "😀 Reno", "<script>alert(1)</script>", "x y  z"]) {
      const parsed = parseUrlState(`?${planQuery({ ...base, origin })}`);
      expect(parsed?.origin).toBe(origin);
    }
  });
  it("returns null when incomplete or invalid", () => {
    expect(parseUrlState("")).toBeNull();
    expect(parseUrlState("?origin=a&destination=b")).toBeNull();
    expect(parseUrlState(`?${planQuery(base)}&scenario=x`)).toBeNull();
    const ok = parseUrlState(`?${planQuery(base)}`);
    expect(ok).toMatchObject({ weight: "35000", interval: "25", scenario: "live" });
  });
});
