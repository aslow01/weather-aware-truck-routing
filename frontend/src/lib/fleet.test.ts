import { describe, expect, it } from "vitest";
import type { ExampleTrip } from "../api/types";
import {
  FLEET_LIMIT,
  type FleetTrip,
  acceptPending,
  addTrip,
  createFleetStore,
  fleetInsight,
  fleetSummary,
  isFleet,
  mergeSample,
  newTrip,
  nextTruck,
  refreshTrip,
  removeTrip,
  sampleFleetSpecs,
  setWatching,
  severeMiles,
  sortTrips,
  tripWatchState,
  withSampleChange,
  worsenSnapshot,
} from "./fleet";
import { type PlanSnapshot, snapshotFromPlan } from "./snapshot";
import { memoryStorage } from "./store";
import { samplePlan, withCheckpoint } from "./testPlan";
import { localToUtcMs } from "./time";
import { validateTrip } from "./validation";

const NOW = Date.parse("2026-12-10T15:00:00Z");
const EXAMPLES: ExampleTrip[] = [
  { label: "Denver → Salt Lake City", origin: "Denver, CO", destination: "Salt Lake City, UT", tz: "America/Denver", scenario: "live" },
  { label: "Chicago → Minneapolis", origin: "Chicago, IL", destination: "Minneapolis, MN", tz: "America/Chicago", scenario: "live" },
];

const snapOf = (query: string, patch: Partial<PlanSnapshot> = {}): PlanSnapshot => ({ ...snapshotFromPlan(samplePlan(), query, NOW), ...patch });
const trip = (truck: string, query: string, patch: Partial<PlanSnapshot> = {}): FleetTrip => newTrip(snapOf(query, patch), truck, `Driver ${truck}`, false);

describe("sampleFleetSpecs", () => {
  const specs = sampleFleetSpecs(EXAMPLES, NOW, 25);

  it("builds six trips from the example trips, one watched with a change waiting and one watched quietly", () => {
    expect(specs).toHaveLength(6);
    expect(specs.filter((s) => s.watch === "changed")).toHaveLength(1);
    expect(specs.filter((s) => s.watch === "quiet")).toHaveLength(1);
    expect(new Set(specs.map((s) => s.values.origin))).toEqual(new Set(["Denver, CO", "Chicago, IL"]));
  });

  it("uses fictitious driver names, all different", () => {
    expect(new Set(specs.map((s) => s.driver)).size).toBe(6);
  });

  it("varies loads and departures, and every trip passes the form validation at the shared clock", () => {
    expect(new Set(specs.map((s) => s.values.weight)).size).toBeGreaterThan(3);
    expect(new Set(specs.map((s) => localToUtcMs(s.values.departure, s.values.tz))).size).toBe(6);
    for (const s of specs) {
      expect(validateTrip(s.values, NOW)).toEqual({});
      const dep = localToUtcMs(s.values.departure, s.values.tz);
      expect(dep).not.toBeNull();
      expect(dep ?? 0).toBeGreaterThan(NOW);
    }
  });

  it("falls back to the first example when only one exists", () => {
    const one = sampleFleetSpecs(EXAMPLES.slice(0, 1), NOW, 25);
    expect(one).toHaveLength(6);
    expect(one.every((s) => s.values.origin === "Denver, CO")).toBe(true);
  });

  it("is empty without examples", () => {
    expect(sampleFleetSpecs([], NOW, 25)).toEqual([]);
  });
});

describe("sample fleet on a board", () => {
  const loaded = () =>
    sampleFleetSpecs(EXAMPLES, NOW, 25).map((spec) => ({ spec, snapshot: snapOf(`${spec.values.origin}|${spec.values.departure}`) }));

  it("never repeats a truck number that is already on the board", () => {
    const mine = trip("101", "mine");
    const merged = mergeSample([mine], loaded(), NOW);
    expect(merged).toHaveLength(7);
    expect(merged.map((t) => t.truck)).toEqual(["101", "102", "103", "104", "105", "106", "107"]);
    expect(new Set(merged.map((t) => t.truck)).size).toBe(7);
    expect(merged[0]).toBe(mine);
  });

  it("loading the sample twice replaces the first sample instead of doubling it", () => {
    const once = mergeSample([], loaded(), NOW);
    const twice = mergeSample(once, loaded(), NOW);
    expect(twice).toHaveLength(6);
    expect(twice.map((t) => t.truck)).toEqual(["101", "102", "103", "104", "105", "106"]);
  });

  it("keeps the plans the dispatcher added and gives the sample the next free numbers", () => {
    const added = [trip("101", "a"), trip("102", "b")];
    const merged = mergeSample(added, loaded(), NOW);
    expect(merged.filter((t) => t.sample).map((t) => t.truck)).toEqual(["103", "104", "105", "106", "107", "108"]);
  });

  it("makes one trip watched with a labelled pending change and one watched without", () => {
    const merged = mergeSample([], loaded(), NOW);
    const changed = merged.filter((t) => t.watch?.pending);
    expect(changed).toHaveLength(1);
    expect(changed[0]?.sampleChange).toBe(true);
    expect(merged.filter((t) => t.watch && !t.watch.pending)).toHaveLength(1);
    expect(fleetSummary(merged).changed).toBe(1);
  });

  it("is a valid stored fleet", () => {
    expect(isFleet(mergeSample([], loaded(), NOW))).toBe(true);
  });
});

describe("the made-up forecast change", () => {
  it("worsens one checkpoint of the recommended route to Severe by snow and keeps the totals consistent", () => {
    const s = snapOf("a");
    const next = worsenSnapshot(s);
    expect(next).not.toBeNull();
    const before = s.routes.find((r) => r.id === s.recommended)!;
    const after = next!.routes.find((r) => r.id === s.recommended)!;
    const changed = after.checkpoints.filter((c, i) => c.level !== before.checkpoints[i]!.level);
    expect(changed).toHaveLength(1);
    expect(changed[0]?.level).toBe("severe");
    expect(changed[0]?.variable).toBe("snow");
    const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
    expect(sum(after.miles_by_level)).toBeCloseTo(sum(before.miles_by_level), 6);
    expect(after.miles_by_level.severe).toBeGreaterThan(before.miles_by_level.severe);
    expect(severeMiles(next!)).toBeGreaterThan(severeMiles(s));
  });

  it("is deterministic and leaves the original untouched", () => {
    const s = snapOf("a");
    const copy = structuredClone(s);
    expect(worsenSnapshot(s)).toEqual(worsenSnapshot(s));
    expect(s).toEqual(copy);
  });

  it("returns null when nothing can get worse", () => {
    const s = snapOf("a");
    for (const r of s.routes) for (const c of r.checkpoints) c.level = "no_travel";
    expect(worsenSnapshot(s)).toBeNull();
    expect(withSampleChange(newTrip(s, "101", "X", true), NOW).watch?.pending).toBeNull();
  });

  it("is not undone by a refresh, and accepting it makes it the plan and drops the label", () => {
    const t = withSampleChange(newTrip(snapOf("a"), "101", "X", true), NOW);
    expect(t.watch?.pending?.diff.kind).toBe("worse");
    const r = refreshTrip(t, snapOf("a"), NOW + 60_000);
    expect(r.diff).toBeNull();
    expect(r.trip.watch?.pending).not.toBeNull();
    expect(r.trip.watch?.lastCheckAt).toBe(NOW + 60_000);
    const accepted = acceptPending(r.trip, NOW + 90_000);
    expect(accepted.sampleChange).toBeUndefined();
    expect(accepted.watch?.pending).toBeNull();
    expect(severeMiles(accepted.snapshot)).toBeGreaterThan(severeMiles(snapOf("a")));
  });
});

describe("fleet insight", () => {
  const lane = (truck: string, depart: string, level: "low" | "severe") => {
    const t = trip(truck, `q${truck}`);
    t.snapshot.departure_utc = depart;
    t.snapshot.routes.find((r) => r.id === t.snapshot.recommended)!.max_level = level;
    return t;
  };

  it("finds two trips on the same lane with different worst levels and puts the earlier departure first", () => {
    const a = lane("102", "2026-12-10T16:00:00Z", "severe");
    const b = lane("106", "2026-12-11T04:00:00Z", "low");
    const found = fleetInsight([b, a]);
    expect(found?.early.truck).toBe("102");
    expect(found?.late.truck).toBe("106");
  });

  it("is null when every trip has the same worst level or the lanes differ", () => {
    expect(fleetInsight([lane("101", "2026-12-10T16:00:00Z", "low"), lane("102", "2026-12-10T20:00:00Z", "low")])).toBeNull();
    const other = lane("103", "2026-12-10T20:00:00Z", "severe");
    other.snapshot.toLabel = "Elsewhere";
    expect(fleetInsight([lane("101", "2026-12-10T16:00:00Z", "low"), other])).toBeNull();
    expect(fleetInsight([])).toBeNull();
  });

  it("prefers the biggest difference in level", () => {
    const low = lane("101", "2026-12-10T16:00:00Z", "low");
    const mid = lane("102", "2026-12-10T17:00:00Z", "low");
    mid.snapshot.routes.find((r) => r.id === mid.snapshot.recommended)!.max_level = "moderate";
    const sev = lane("103", "2026-12-10T18:00:00Z", "severe");
    expect(fleetInsight([low, mid, sev])?.late.truck).toBe("103");
  });
});

describe("board operations", () => {
  it("adds, replaces by id and caps the board", () => {
    let list: FleetTrip[] = [];
    for (let i = 0; i < FLEET_LIMIT + 2; i++) list = addTrip(list, trip(String(100 + i), `q${i}`));
    expect(list).toHaveLength(FLEET_LIMIT);
    const again = addTrip(list, { ...list[0]!, driver: "Changed" });
    expect(again).toHaveLength(FLEET_LIMIT);
    expect(again.find((t) => t.id === list[0]!.id)?.driver).toBe("Changed");
  });

  it("removes by id", () => {
    const list = [trip("101", "a"), trip("102", "b")];
    expect(removeTrip(list, list[0]!.id).map((t) => t.truck)).toEqual(["102"]);
  });

  it("picks the next free truck number from 101", () => {
    expect(nextTruck([])).toBe("101");
    expect(nextTruck([trip("101", "a"), trip("103", "b")])).toBe("102");
  });
});

describe("summary and sorting", () => {
  const low = trip("101", "a");
  const severe = trip("102", "b");
  severe.snapshot.routes.find((r) => r.id === "B")!.max_level = "severe";
  const notravel = trip("103", "c");
  notravel.snapshot.routes.find((r) => r.id === "B")!.max_level = "no_travel";
  const list = [low, severe, notravel];

  it("counts trips, No Travel, Severe and changed trips", () => {
    const changed = { ...low, watch: { ...setWatching(low, true, NOW).watch!, pending: { at: NOW, snapshot: low.snapshot, diff: { recommendation: { changed: false, from: "B" as const, to: "B" as const }, changes: [], worse: 1, better: 0, kind: "worse" as const } } } };
    expect(fleetSummary(list)).toEqual({ trips: 3, noTravel: 1, severe: 1, changed: 0 });
    expect(fleetSummary([changed, severe]).changed).toBe(1);
  });

  it("sorts by worst level first by default, then by departure", () => {
    expect(sortTrips(list, "worst", "desc").map((t) => t.truck)).toEqual(["103", "102", "101"]);
    expect(sortTrips(list, "truck", "asc").map((t) => t.truck)).toEqual(["101", "102", "103"]);
    expect(sortTrips(list, "truck", "desc").map((t) => t.truck)).toEqual(["103", "102", "101"]);
  });

  it("breaks ties by earlier departure", () => {
    const early = trip("104", "d");
    const late = trip("105", "e");
    early.snapshot.departure_utc = "2026-12-10T10:00:00Z";
    late.snapshot.departure_utc = "2026-12-10T20:00:00Z";
    expect(sortTrips([late, early], "worst", "desc").map((t) => t.truck)).toEqual(["104", "105"]);
  });

  it("sorts by Severe and No Travel miles of the recommended route", () => {
    const a = trip("201", "m1");
    const b = trip("202", "m2");
    a.snapshot.routes.find((r) => r.id === a.snapshot.recommended)!.miles_by_level.severe = 80;
    b.snapshot.routes.find((r) => r.id === b.snapshot.recommended)!.miles_by_level.severe = 5;
    expect(sortTrips([b, a], "miles", "desc").map((t) => t.truck)).toEqual(["201", "202"]);
  });

  it("sorts by cost only through the injected cost function", () => {
    const cost = (s: PlanSnapshot) => (s === severe.snapshot ? 10 : 20);
    expect(sortTrips([low, severe], "cost", "asc", cost).map((t) => t.truck)).toEqual(["102", "101"]);
  });
});

describe("watching a board trip", () => {
  it("starts and stops watching without touching the plan", () => {
    const t = trip("101", "a");
    const on = setWatching(t, true, NOW);
    expect(on.watch).not.toBeNull();
    expect(tripWatchState(on)?.baseline).toEqual(t.snapshot);
    expect(setWatching(on, false, NOW).watch).toBeNull();
  });

  it("refresh on a watched trip holds the change as pending and keeps the shown plan", () => {
    const t = setWatching(trip("101", "a"), true, NOW);
    const next = snapshotFromPlan(withCheckpoint(samplePlan(), "B", 4, { level: "severe", snow: 2.4 }), "a", NOW + 10);
    const r = refreshTrip(t, next, NOW + 1000);
    expect(r.diff?.kind).toBe("worse");
    expect(r.trip.snapshot).toEqual(t.snapshot);
    expect(r.trip.watch?.pending?.diff.worse).toBe(1);
  });

  it("refresh on a trip that is not watched replaces the plan", () => {
    const t = trip("101", "a");
    const next = snapshotFromPlan(withCheckpoint(samplePlan(), "B", 4, { level: "severe", snow: 2.4 }), "a", NOW + 10);
    const r = refreshTrip(t, next, NOW + 1000);
    expect(r.trip.snapshot).toEqual(next);
    expect(r.trip.watch).toBeNull();
  });
});

describe("storage", () => {
  it("round trips and rejects broken data", () => {
    const mem = memoryStorage();
    const store = createFleetStore(() => mem);
    const list = [setWatching(trip("101", "a"), true, NOW), trip("102", "b")];
    expect(store.write(list)).toBe(true);
    expect(store.read()).toEqual(list);
    expect(isFleet([{ id: "x" }])).toBe(false);
    expect(isFleet(Array.from({ length: FLEET_LIMIT + 1 }, () => list[1]))).toBe(false);
  });
});
