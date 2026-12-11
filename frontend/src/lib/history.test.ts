import { describe, expect, it } from "vitest";
import { HISTORY_LIMIT, type HistoryEntry, addEntry, createHistoryStore, historyId, isHistory, relativeAge, removeEntry, restoreEntry } from "./history";
import { type PlanSnapshot, snapshotFromPlan } from "./snapshot";
import { memoryStorage } from "./store";
import { samplePlan } from "./testPlan";

const snap = (n: number): PlanSnapshot => ({ ...snapshotFromPlan(samplePlan(), `origin=A${n}&destination=B&departure=2026-12-10T16:00&tz=UTC&weight_lb=1&interval_mi=25`, n * 1000) });

describe("addEntry", () => {
  it("puts the newest plan first and keeps only the summary", () => {
    const list = addEntry(addEntry([], snap(1), 1000), snap(2), 2000);
    expect(list.map((e) => e.savedAt)).toEqual([2000, 1000]);
    expect(list[0]?.snapshot.routes.every((r) => r.checkpoints.length === 0)).toBe(true);
  });

  it("replaces an earlier entry of the same trip instead of listing it twice", () => {
    const list = addEntry(addEntry(addEntry([], snap(1), 1000), snap(2), 2000), snap(1), 3000);
    expect(list).toHaveLength(2);
    expect(list[0]?.savedAt).toBe(3000);
    expect(list[0]?.id).toBe(historyId(snap(1).query));
  });

  it("keeps the last 10", () => {
    let list: HistoryEntry[] = [];
    for (let i = 1; i <= HISTORY_LIMIT + 3; i++) list = addEntry(list, snap(i), i * 1000);
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0]?.savedAt).toBe((HISTORY_LIMIT + 3) * 1000);
    expect(list.at(-1)?.savedAt).toBe(4000);
  });
});

describe("removeEntry / restoreEntry", () => {
  it("removes by id and puts the entry back at its place (undo)", () => {
    const list = [3, 2, 1].reduce<HistoryEntry[]>((acc, n) => addEntry(acc, snap(n), n * 1000), []);
    const target = list[1];
    if (!target) throw new Error("missing");
    const without = removeEntry(list, target.id);
    expect(without).toHaveLength(2);
    expect(restoreEntry(without, target, 1)).toEqual(list);
  });

  it("does not duplicate on a double undo", () => {
    const list = addEntry([], snap(1), 1000);
    const target = list[0];
    if (!target) throw new Error("missing");
    expect(restoreEntry(list, target, 0)).toHaveLength(1);
  });
});

describe("relativeAge", () => {
  it.each([
    [30_000, { unit: "now", n: 0 }],
    [5 * 60_000, { unit: "min", n: 5 }],
    [2 * 3_600_000 + 10 * 60_000, { unit: "h", n: 2 }],
    [3 * 86_400_000, { unit: "d", n: 3 }],
  ])("%d ms", (ms, expected) => {
    expect(relativeAge(0, ms)).toEqual(expected);
  });
  it("never goes negative when the clock moved back", () => {
    expect(relativeAge(5_000, 1_000)).toEqual({ unit: "now", n: 0 });
  });
});

describe("history store", () => {
  it("reads back what was written and rejects garbage", () => {
    const mem = memoryStorage();
    const store = createHistoryStore(() => mem);
    const list = addEntry([], snap(1), 1000);
    expect(store.write(list)).toBe(true);
    expect(store.read()).toEqual(list);
    mem.setItem("wtr.history", JSON.stringify({ v: 1, data: [{ id: 1 }] }));
    expect(store.read()).toEqual([]);
  });

  it("isHistory rejects more than the limit", () => {
    const entry = addEntry([], snap(1), 1000)[0];
    expect(isHistory(Array.from({ length: HISTORY_LIMIT + 1 }, () => entry))).toBe(false);
  });
});
