import { describe, expect, it } from "vitest";
import type { PlanSnapshot } from "./snapshot";
import { snapshotFromPlan } from "./snapshot";
import { samplePlan, withCheckpoint } from "./testPlan";
import {
  LOG_LIMIT,
  WATCH_INTERVAL_MS,
  applyCheck,
  applyPending,
  diffSnapshots,
  isDue,
  isWatchState,
  nextCheckAt,
  recordError,
  startWatch,
  summaryFacts,
} from "./watch";

const Q = "origin=Denver&destination=Salt%20Lake%20City&departure=2026-12-10T16:00&tz=America/Denver&weight_lb=35000&interval_mi=25";
const T0 = 1_000_000;

const base = (): PlanSnapshot => snapshotFromPlan(samplePlan(), Q, T0);
const changed = (routeId: "A" | "B" | "C", index: number, level: Parameters<typeof withCheckpoint>[3]["level"], extra: { snow?: number; wind?: number } = {}) =>
  snapshotFromPlan(withCheckpoint(samplePlan(), routeId, index, { level, ...extra }), Q, T0 + 1);

describe("diffSnapshots", () => {
  it("is empty when nothing changed", () => {
    const d = diffSnapshots(base(), base());
    expect(d).toMatchObject({ kind: "none", worse: 0, better: 0, changes: [] });
    expect(d.recommendation.changed).toBe(false);
  });

  it("finds a worsened checkpoint with route, mile, levels and the deciding variable", () => {
    // Route B, checkpoint 4 (mile 100) is High by wind; make it Severe by snow.
    const next = changed("B", 4, "severe", { snow: 2.4 });
    const d = diffSnapshots(base(), next);
    expect(d.kind).toBe("worse");
    expect(d.worse).toBe(1);
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ routeId: "B", mile: 100, from: "high", to: "severe", direction: "worse", variable: "snow", toValue: 2.4 });
  });

  it("marks an improvement as better and the kind as better when nothing got worse", () => {
    const next = changed("B", 4, "low", { wind: 10 });
    const d = diffSnapshots(base(), next);
    expect(d.kind).toBe("better");
    expect(d.better).toBe(1);
    expect(d.changes[0]).toMatchObject({ direction: "better", from: "high", to: "low", fromValue: expect.any(Number), toValue: 10 });
  });

  it("ranks a changed recommendation above everything else", () => {
    const prev = base();
    const next = base();
    next.recommended = "A";
    for (const r of next.routes) r.recommended = r.id === "A";
    const d = diffSnapshots(prev, next);
    expect(d.kind).toBe("recommendation");
    expect(d.recommendation).toEqual({ changed: true, from: "B", to: "A" });
  });

  it("orders worsened checkpoints of the recommended route first, then other routes, then improvements; by mile within a route", () => {
    let plan = samplePlan();
    plan = withCheckpoint(plan, "A", 2, { level: "severe", wind: 40 }); // other route, mile 50
    plan = withCheckpoint(plan, "B", 8, { level: "severe", wind: 40 }); // recommended, mile 200 (was low)
    plan = withCheckpoint(plan, "B", 2, { level: "high", wind: 36 }); // recommended, mile 50 (was low)
    plan = withCheckpoint(plan, "B", 4, { level: "low", wind: 5 }); // improvement, mile 100
    const d = diffSnapshots(base(), snapshotFromPlan(plan, Q, T0 + 1));
    expect(d.changes.map((c) => `${c.routeId}${c.mile}${c.direction[0]}`)).toEqual(["B50w", "B200w", "A50w", "B100b"]);
    expect(d.worse).toBe(3);
    expect(d.better).toBe(1);
  });

  it("ignores checkpoints that do not line up (different mile), so a re-routed trip is not reported as weather", () => {
    const next = base();
    const b = next.routes.find((r) => r.id === "B");
    if (!b) throw new Error("no route B");
    for (const c of b.checkpoints) c.mile += 7;
    b.checkpoints[0]!.level = "no_travel";
    expect(diffSnapshots(base(), next).changes).toEqual([]);
  });
});

describe("summaryFacts", () => {
  it("counts the changes of the route with the most, preferring the recommended one", () => {
    let plan = samplePlan();
    plan = withCheckpoint(plan, "B", 2, { level: "high", wind: 36 });
    plan = withCheckpoint(plan, "B", 3, { level: "high", wind: 36 });
    plan = withCheckpoint(plan, "B", 4, { level: "low", wind: 5 });
    const d = diffSnapshots(base(), snapshotFromPlan(plan, Q, T0 + 1));
    expect(summaryFacts(d)).toEqual({ routeId: "B", worse: 2, better: 1 });
    expect(summaryFacts(diffSnapshots(base(), base()))).toBeNull();
  });
});

describe("watch state", () => {
  it("starts with the shown plan as the baseline and no pending update", () => {
    const s = startWatch(base(), T0);
    expect(s).toMatchObject({ query: Q, startedAt: T0, lastCheckAt: T0, pending: null, log: [], lastError: null });
    expect(nextCheckAt(s)).toBe(T0 + WATCH_INTERVAL_MS);
  });

  it("a check with no change only moves the clock", () => {
    const s = startWatch(base(), T0);
    const r = applyCheck(s, base(), T0 + WATCH_INTERVAL_MS);
    expect(r.diff).toBeNull();
    expect(r.state.lastCheckAt).toBe(T0 + WATCH_INTERVAL_MS);
    expect(r.state.pending).toBeNull();
    expect(r.state.log).toEqual([]);
  });

  it("a change is held as pending and logged; the baseline (what the user sees) does not move", () => {
    const s = startWatch(base(), T0);
    const next = changed("B", 4, "severe", { snow: 2.4 });
    const r = applyCheck(s, next, T0 + 1000);
    expect(r.diff?.kind).toBe("worse");
    expect(r.state.baseline).toEqual(s.baseline);
    expect(r.state.pending?.snapshot).toEqual(next);
    expect(r.state.pending?.diff.worse).toBe(1);
    expect(r.state.log).toHaveLength(1);
    expect(r.state.log[0]?.at).toBe(T0 + 1000);
  });

  it("a second check reports only what is new, while the pending diff stays cumulative against the baseline", () => {
    let s = startWatch(base(), T0);
    s = applyCheck(s, changed("B", 4, "severe", { snow: 2.4 }), T0 + 1000).state;
    let plan = withCheckpoint(samplePlan(), "B", 4, { level: "severe", snow: 2.4 });
    plan = withCheckpoint(plan, "B", 6, { level: "high", wind: 36 });
    const r = applyCheck(s, snapshotFromPlan(plan, Q, T0 + 2), T0 + 2000);
    expect(r.diff?.changes).toHaveLength(1);
    expect(r.diff?.changes[0]?.mile).toBe(150);
    expect(r.state.pending?.diff.changes).toHaveLength(2);
    expect(r.state.log).toHaveLength(2);
  });

  it("the pending update disappears when the forecast goes back to what is shown", () => {
    let s = startWatch(base(), T0);
    s = applyCheck(s, changed("B", 4, "severe", { snow: 2.4 }), T0 + 1000).state;
    const r = applyCheck(s, base(), T0 + 2000);
    expect(r.state.pending).toBeNull();
    expect(r.diff?.kind).toBe("better");
  });

  it("applying the pending update makes it the baseline", () => {
    let s = startWatch(base(), T0);
    const next = changed("B", 4, "severe", { snow: 2.4 });
    s = applyCheck(s, next, T0 + 1000).state;
    const applied = applyPending(s, T0 + 5000);
    expect(applied.pending).toBeNull();
    expect(applied.baseline).toEqual(next);
    expect(applied.appliedAt).toBe(T0 + 5000);
    expect(applyPending(applied, T0 + 6000)).toEqual(applied);
  });

  it("keeps a short log, newest first", () => {
    let s = startWatch(base(), T0);
    for (let i = 0; i < LOG_LIMIT + 5; i++) {
      const level = i % 2 === 0 ? "severe" : "high";
      s = applyCheck(s, changed("B", 4, level, { snow: 2.4 }), T0 + 1000 * (i + 1)).state;
    }
    expect(s.log.length).toBeLessThanOrEqual(LOG_LIMIT);
    expect(s.log[0]?.at).toBeGreaterThan(s.log[1]?.at ?? Infinity);
  });

  it("records a failed check without losing anything", () => {
    const s = startWatch(base(), T0);
    const e = recordError(s, T0 + 1000);
    expect(e.lastError).toEqual({ at: T0 + 1000 });
    expect(e.baseline).toEqual(s.baseline);
    expect(applyCheck(e, base(), T0 + 2000).state.lastError).toBeNull();
  });

  it("is due every 15 minutes, and straight away after a long pause", () => {
    const s = startWatch(base(), T0);
    expect(isDue(s, T0 + WATCH_INTERVAL_MS - 1)).toBe(false);
    expect(isDue(s, T0 + WATCH_INTERVAL_MS)).toBe(true);
    expect(isDue(s, T0 + 3 * WATCH_INTERVAL_MS)).toBe(true);
  });

  it("validates what comes back from storage", () => {
    const s = applyCheck(startWatch(base(), T0), changed("B", 4, "severe", { snow: 2.4 }), T0 + 1000).state;
    expect(isWatchState(JSON.parse(JSON.stringify(s)))).toBe(true);
    expect(isWatchState({ ...s, query: 5 })).toBe(false);
    expect(isWatchState({ ...s, log: [{ at: "x" }] })).toBe(false);
    expect(isWatchState(null)).toBe(false);
  });
});
