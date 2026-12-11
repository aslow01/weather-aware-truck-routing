import { describe, expect, it } from "vitest";
import { type KeyValueStorage, createJsonStore, isRecord, memoryStorage } from "./store";

const isNumberList = (x: unknown): x is number[] => Array.isArray(x) && x.every((n) => typeof n === "number");

function makeStore(storage: KeyValueStorage | null) {
  return createJsonStore<number[]>({ key: "test.list", version: 1, validate: isNumberList, fallback: () => [], storage: () => storage });
}

describe("createJsonStore", () => {
  it("returns the fallback when nothing is saved", () => {
    expect(makeStore(memoryStorage()).read()).toEqual([]);
  });

  it("saves and reads back inside a versioned envelope", () => {
    const mem = memoryStorage();
    const store = makeStore(mem);
    expect(store.write([1, 2, 3])).toBe(true);
    expect(JSON.parse(mem.getItem("test.list") ?? "null")).toEqual({ v: 1, data: [1, 2, 3] });
    expect(store.read()).toEqual([1, 2, 3]);
  });

  it("treats broken JSON as corruption: fallback, and the bad entry is removed", () => {
    const mem = memoryStorage();
    mem.setItem("test.list", "{not json");
    expect(makeStore(mem).read()).toEqual([]);
    expect(mem.getItem("test.list")).toBeNull();
  });

  it("drops data written with another version", () => {
    const mem = memoryStorage();
    mem.setItem("test.list", JSON.stringify({ v: 2, data: [1] }));
    expect(makeStore(mem).read()).toEqual([]);
    expect(mem.getItem("test.list")).toBeNull();
  });

  it("drops data that fails the schema check", () => {
    const mem = memoryStorage();
    mem.setItem("test.list", JSON.stringify({ v: 1, data: ["a"] }));
    expect(makeStore(mem).read()).toEqual([]);
    expect(mem.getItem("test.list")).toBeNull();
  });

  it("refuses an oversized saved value instead of parsing it", () => {
    const mem = memoryStorage();
    mem.setItem("test.list", `{"v":1,"data":[${"1,".repeat(400_000)}1]}`);
    expect(makeStore(mem).read()).toEqual([]);
    // and it does not stay in the quota
    expect(mem.getItem("test.list")).toBeNull();
  });

  it("reports a full storage (quota) as a failed write and keeps the old value", () => {
    const mem = memoryStorage();
    const store = makeStore(mem);
    store.write([1]);
    const full: KeyValueStorage = {
      getItem: (k) => mem.getItem(k),
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: (k) => mem.removeItem(k),
    };
    expect(makeStore(full).write([9, 9])).toBe(false);
    expect(store.read()).toEqual([1]);
  });

  it("works without any storage (blocked): reads the fallback, writes report false", () => {
    const store = makeStore(null);
    expect(store.available()).toBe(false);
    expect(store.read()).toEqual([]);
    expect(store.write([1])).toBe(false);
  });

  it("survives a storage whose getItem throws", () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(makeStore(broken).read()).toEqual([]);
  });

  it("clear removes the entry", () => {
    const mem = memoryStorage();
    const store = makeStore(mem);
    store.write([1]);
    store.clear();
    expect(mem.getItem("test.list")).toBeNull();
  });
});

describe("isRecord", () => {
  it("accepts plain objects only", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
  });
});
