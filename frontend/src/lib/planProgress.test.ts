import { describe, expect, it } from "vitest";
import type { Checkpoint, Place } from "../api/types";
import { STEP_ORDER, emptyProgress, nowStep, reduceProgress, stepStates, worstLevel } from "./planProgress";
import type { RoutePreview, StreamEvent } from "./streamEvents";

const place = (label: string): Place => ({ query: label, label, lat: 1, lon: 2 });
const route = (id: "A" | "B" | "C"): RoutePreview => ({ id, geometry: "x", distance_mi: 10, duration_s: 600 });
const cp = (level: Checkpoint["level"]): Checkpoint => ({ index: 0, lat: 0, lon: 0, mile: 0, level }) as Checkpoint;
const run = (...events: StreamEvent[]) => events.reduce(reduceProgress, emptyProgress());
const states = (p: ReturnType<typeof emptyProgress>) => Object.fromEntries(stepStates(p).map((s) => [s.id, s.state]));

describe("plan progress", () => {
  it("starts with the first step on and the rest waiting", () => {
    expect(states(emptyProgress())).toEqual({ places: "now", routing: "wait", elevation: "wait", weather: "wait", alerts: "wait", ranking: "wait" });
    expect(STEP_ORDER).toEqual(["places", "routing", "elevation", "weather", "alerts", "ranking"]);
  });

  it("the places event finishes the places and keeps them", () => {
    const p = run({ type: "places", origin: place("Seattle, WA"), destination: place("Spokane, WA") });
    expect(states(p).places).toBe("done");
    expect(nowStep(p)).toBe("routing");
    expect(p.origin?.label).toBe("Seattle, WA");
  });

  it("the routes event finishes routing and holds the routes", () => {
    const p = run({ type: "routes", routes: [route("A"), route("B")] });
    expect(states(p)).toMatchObject({ places: "done", routing: "done" });
    expect(p.routes.map((r) => r.id)).toEqual(["A", "B"]);
  });

  it("a step that starts means the steps before it are over; one spinner at a time", () => {
    const stage = (name: string): StreamEvent => ({ type: "stage", stage: name, status: "start", checkpoints: null });
    let p = run(stage("geocode"));
    expect(nowStep(p)).toBe("places");
    p = reduceProgress(p, stage("routing"));
    expect(states(p)).toMatchObject({ places: "done", routing: "now", elevation: "wait" });
    p = reduceProgress(p, stage("weather"));
    expect(states(p)).toMatchObject({ places: "done", routing: "done", elevation: "done", weather: "now", alerts: "wait", ranking: "wait" });
    expect(Object.values(states(p)).filter((s) => s === "now")).toHaveLength(1);
    p = reduceProgress(p, stage("ranking"));
    expect(states(p)).toMatchObject({ weather: "done", alerts: "done", ranking: "now" });
  });

  it("keeps the number of checkpoints when the server says it", () => {
    const p = run({ type: "stage", stage: "weather", status: "start", checkpoints: 30 });
    expect(p.checkpointTotal).toBe(30);
  });

  it("keeps the first route as a preview until the routes arrive", () => {
    const first = { geometry: "x", distance_mi: 5, duration_s: 60 };
    expect(run({ type: "preview", route: first }).preview).toEqual(first);
    expect(states(run({ type: "preview", route: first })).routing).not.toBe("done");
  });

  it("weather is done when every route has its checkpoints", () => {
    const base = run({ type: "routes", routes: [route("A"), route("B")] });
    const one = reduceProgress(base, { type: "route_weather", routeId: "A", checkpoints: [cp("low")] });
    expect(states(one).weather).not.toBe("done");
    expect(Object.keys(one.weather)).toEqual(["A"]);
    const both = reduceProgress(one, { type: "route_weather", routeId: "B", checkpoints: [cp("high")] });
    expect(states(both).weather).toBe("done");
  });

  it("alerts end their step; stage names the server may use are understood", () => {
    expect(states(run({ type: "alerts", count: 0 })).alerts).toBe("done");
    expect(states(run({ type: "stage", stage: "geocode", status: "done", checkpoints: null })).places).toBe("done");
    expect(states(run({ type: "stage", stage: "scoring", status: "start", checkpoints: null })).ranking).not.toBe("done");
    expect(states(run({ type: "stage", stage: "somethingnew", status: "done", checkpoints: null }))).toEqual(states(emptyProgress()));
  });

  it("the plan finishes everything", () => {
    const p = run({ type: "plan", plan: {} as never });
    expect(Object.values(states(p)).every((s) => s === "done")).toBe(true);
  });

  it("does not change the state it was given", () => {
    const before = emptyProgress();
    reduceProgress(before, { type: "routes", routes: [route("A")] });
    expect(before.routes).toEqual([]);
  });

  it("worstLevel is the highest level of a list, null for none", () => {
    expect(worstLevel([cp("low"), cp("severe"), cp("moderate")])).toBe("severe");
    expect(worstLevel([])).toBeNull();
  });
});
