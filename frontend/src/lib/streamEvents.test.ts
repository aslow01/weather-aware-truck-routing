import { describe, expect, it } from "vitest";
import { StreamProtocolError } from "./ndjson";
import { parseStreamEvent } from "./streamEvents";

const place = { query: "Seattle, WA", label: "Seattle, WA", lat: 47.6, lon: -122.3 };
const cp = { index: 0, lat: 47.6, lon: -122.3, mile: 0, level: "low", score: 0 };

describe("parseStreamEvent", () => {
  it("reads a stage, with or without a status, and the number of checkpoints", () => {
    expect(parseStreamEvent('{"event":"stage","stage":"routing"}')).toEqual({ type: "stage", stage: "routing", status: "start", checkpoints: null });
    expect(parseStreamEvent('{"event":"stage","stage":"weather","status":"done","checkpoints":24}')).toEqual({
      type: "stage",
      stage: "weather",
      status: "done",
      checkpoints: 24,
    });
  });

  it("accepts `type` as the name of the event", () => {
    expect(parseStreamEvent('{"type":"done"}')).toEqual({ type: "done" });
  });

  it("reads the two places", () => {
    const e = parseStreamEvent(JSON.stringify({ event: "places", origin: place, destination: { ...place, label: "Spokane, WA" } }));
    expect(e).toMatchObject({ type: "places", origin: { label: "Seattle, WA" }, destination: { label: "Spokane, WA" } });
  });

  it("reads the preview: the first route, before the others", () => {
    const route = { distance_mi: 10.5, duration_s: 900, geometry: "_p~iF" };
    expect(parseStreamEvent(JSON.stringify({ type: "preview", route }))).toEqual({ type: "preview", route });
    expect(parseStreamEvent('{"type":"preview","route":{"geometry":5}}')).toEqual({ type: "unknown" });
  });

  it("reads the routes as previews and drops what is not a route", () => {
    const route = { id: "A", name: "I-90", source: "osrm_primary", distance_mi: 280.5, duration_s: 15000, geometry: "_p~iF~ps|U_ulLnnqC" };
    const e = parseStreamEvent(JSON.stringify({ event: "routes", routes: [route, { id: "Z" }, { id: "B", geometry: 5 }, null] }));
    expect(e).toMatchObject({ type: "routes", routes: [{ id: "A", name: "I-90", distance_mi: 280.5, duration_s: 15000 }] });
    expect(e.type === "routes" && e.routes).toHaveLength(1);
  });

  it("reads the weather of one route, keeping only well-formed checkpoints", () => {
    const e = parseStreamEvent(JSON.stringify({ event: "route_weather", route_id: "B", checkpoints: [cp, { index: 1 }, { ...cp, level: "bogus" }] }));
    expect(e).toMatchObject({ type: "route_weather", routeId: "B" });
    expect(e.type === "route_weather" && e.checkpoints).toHaveLength(1);
  });

  it("also reads the weather as a whole route object", () => {
    const e = parseStreamEvent(JSON.stringify({ event: "route_weather", route: { id: "C", checkpoints: [cp] } }));
    expect(e).toMatchObject({ type: "route_weather", routeId: "C" });
  });

  it("reads the alerts count when it is there", () => {
    expect(parseStreamEvent('{"event":"alerts","count":3}')).toEqual({ type: "alerts", count: 3 });
    expect(parseStreamEvent('{"event":"alerts"}')).toEqual({ type: "alerts", count: null });
  });

  it("reads the final plan from `plan` or `data`", () => {
    const plan = { routes: [{ id: "A" }], recommendation: {}, request: {} };
    expect(parseStreamEvent(JSON.stringify({ event: "plan", plan }))).toEqual({ type: "plan", plan });
    expect(parseStreamEvent(JSON.stringify({ event: "plan", data: plan }))).toEqual({ type: "plan", plan });
  });

  it("reads an error with its code, message, fields and service", () => {
    const body = { code: "location_not_found", message: "We could not find it.", fields: { origin: "x" }, fields_data: {}, service: "geocoding" };
    expect(parseStreamEvent(JSON.stringify({ event: "error", error: body }))).toEqual({ type: "error", error: body, status: null });
    expect(parseStreamEvent(JSON.stringify({ type: "error", status: 502, error: body }))).toMatchObject({ status: 502 });
  });

  it("an error with no readable body still becomes an internal error", () => {
    const e = parseStreamEvent('{"event":"error"}');
    expect(e).toMatchObject({ type: "error", error: { code: "internal_error" } });
  });

  it("ignores an event it does not know (a newer server)", () => {
    expect(parseStreamEvent('{"event":"heartbeat"}')).toEqual({ type: "unknown" });
  });

  it("a plan or a line that is not what it says is a protocol error", () => {
    expect(() => parseStreamEvent("not json")).toThrow(StreamProtocolError);
    expect(() => parseStreamEvent("[1,2]")).toThrow(StreamProtocolError);
    expect(() => parseStreamEvent('{"event":"plan"}')).toThrow(StreamProtocolError);
    expect(() => parseStreamEvent('{"event":"plan","plan":{"routes":5}}')).toThrow(StreamProtocolError);
    expect(() => parseStreamEvent('{"noevent":1}')).toThrow(StreamProtocolError);
  });

  it("a half-formed progress event is ignored, not fatal", () => {
    expect(parseStreamEvent('{"event":"places","origin":5}')).toEqual({ type: "unknown" });
    expect(parseStreamEvent('{"event":"route_weather"}')).toEqual({ type: "unknown" });
    expect(parseStreamEvent('{"event":"routes","routes":"x"}')).toEqual({ type: "unknown" });
  });
});
