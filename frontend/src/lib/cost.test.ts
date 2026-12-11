import { describe, expect, it } from "vitest";
import {
  COST_FIELDS,
  DEFAULT_COST,
  computeCosts,
  costFromSearch,
  costToSearch,
  formatUsd,
  parseCostInput,
  routeTotal,
  withCostParams,
} from "./cost";
import { createCostStore } from "./costStore";

const R1 = { id: "A" as const, distance_mi: 600, duration_s: 36000 }; // 10 h
const R2 = { id: "B" as const, distance_mi: 650, duration_s: 39600 }; // 11 h

describe("defaults", () => {
  it("are the documented values", () => {
    expect(DEFAULT_COST).toEqual({ diesel: 3.75, mpg: 6.5, pay: 32, delay: 65 });
  });
});

describe("computeCosts", () => {
  it("fuel = miles / mpg * diesel, driver = hours * pay, late-delivery penalty = hours over the fastest * penalty rate, on top of driver pay", () => {
    const [a, b] = computeCosts([R1, R2], DEFAULT_COST);
    expect(a).toMatchObject({ id: "A", fuel: 346, driver: 320, delay: 0, total: 666, cheapest: true, deltaVsCheapest: 0 });
    expect(b).toMatchObject({ id: "B", fuel: 375, driver: 352, delay: 65, total: 792, cheapest: false, deltaVsCheapest: 126 });
  });

  it("the total is the sum of the displayed components", () => {
    const [a] = computeCosts([{ id: "A", distance_mi: 545.1, duration_s: 35634 }], DEFAULT_COST);
    expect(a?.total).toBe((a?.fuel ?? 0) + (a?.driver ?? 0) + (a?.delay ?? 0));
  });

  it("keeps the order it was given (rank order) and never reorders", () => {
    expect(computeCosts([R2, R1], DEFAULT_COST).map((c) => c.id)).toEqual(["B", "A"]);
  });

  it("a route costing within $1 of the cheapest is also cheapest", () => {
    const close = { id: "C" as const, distance_mi: 601, duration_s: 36000 }; // 347 vs 346 in fuel, same driver cost
    const out = computeCosts([R1, close], DEFAULT_COST);
    expect(out.map((c) => c.cheapest)).toEqual([true, true]);
  });

  it("one route: no delay, cheapest", () => {
    const [only] = computeCosts([R2], DEFAULT_COST);
    expect(only).toMatchObject({ delay: 0, cheapest: true, deltaVsCheapest: 0 });
  });

  it("responds to the assumptions", () => {
    const [a] = computeCosts([R1], { diesel: 4, mpg: 5, pay: 0, delay: 0 });
    expect(a).toMatchObject({ fuel: 480, driver: 0, total: 480 });
  });

  it("empty input", () => {
    expect(computeCosts([], DEFAULT_COST)).toEqual([]);
  });
});

describe("routeTotal", () => {
  it("is the total of the route asked for, measured against the fastest route of the same plan", () => {
    expect(routeTotal([R1, R2], "B", DEFAULT_COST)).toBe(792);
    expect(routeTotal([R1, R2], "A", DEFAULT_COST)).toBe(666);
  });

  it("is null for a route that is not in the plan", () => {
    expect(routeTotal([R1], "C", DEFAULT_COST)).toBeNull();
    expect(routeTotal([], "A", DEFAULT_COST)).toBeNull();
  });
});

describe("parseCostInput", () => {
  it("accepts plain numbers, a decimal comma and thousands separators", () => {
    expect(parseCostInput("diesel", "3.75")).toBe(3.75);
    expect(parseCostInput("diesel", "3,75")).toBe(3.75);
    expect(parseCostInput("pay", " 32 ")).toBe(32);
    expect(parseCostInput("delay", "1,000")).toBe(1000);
    expect(parseCostInput("pay", "0")).toBe(0);
  });

  it("rejects empty, text, exponents, signs and out-of-range values", () => {
    for (const bad of ["", "abc", "1e2", "-5", "+5", "3.", ".5", "0x10", "3.7.5", "Infinity", "NaN"]) {
      expect(parseCostInput("pay", bad), bad).toBeNull();
    }
    expect(parseCostInput("diesel", "0.99")).toBeNull();
    expect(parseCostInput("diesel", "10.01")).toBeNull();
    expect(parseCostInput("mpg", "2.9")).toBeNull();
    expect(parseCostInput("mpg", "15.1")).toBeNull();
    expect(parseCostInput("pay", "200.5")).toBeNull();
    expect(parseCostInput("delay", "1001")).toBeNull();
  });

  it("knows every field", () => {
    expect([...COST_FIELDS]).toEqual(["diesel", "mpg", "pay", "delay"]);
  });
});

describe("URL state", () => {
  it("reads fuel, mpg, pay and delay; a bad value falls back to its default", () => {
    expect(costFromSearch("?fuel=4.1&mpg=7&pay=40&delay=80")).toEqual({ diesel: 4.1, mpg: 7, pay: 40, delay: 80 });
    expect(costFromSearch("?fuel=99&mpg=abc&pay=40")).toEqual({ ...DEFAULT_COST, pay: 40 });
    expect(costFromSearch("")).toEqual(DEFAULT_COST);
  });

  it("writes only what differs from the defaults", () => {
    expect(costToSearch(DEFAULT_COST)).toEqual([]);
    expect(costToSearch({ ...DEFAULT_COST, mpg: 7.2 })).toEqual([["mpg", "7.2"]]);
  });

  it("withCostParams keeps every other parameter, swaps the cost ones, and drops defaults", () => {
    const next = withCostParams("?origin=Denver&lang=es&fuel=4&mpg=7", { ...DEFAULT_COST, pay: 40 });
    const q = new URLSearchParams(next);
    expect(q.get("origin")).toBe("Denver");
    expect(q.get("lang")).toBe("es");
    expect(q.get("pay")).toBe("40");
    expect(q.has("fuel")).toBe(false);
    expect(q.has("mpg")).toBe(false);
  });
});

describe("formatUsd", () => {
  it("whole dollars with a thousands separator", () => {
    expect(formatUsd(681)).toBe("$681");
    expect(formatUsd(1234)).toBe("$1,234");
    expect(formatUsd(0)).toBe("$0");
  });
});

describe("cost store", () => {
  it("holds the assumptions, notifies subscribers and resets", () => {
    const seen: number[] = [];
    const store = createCostStore(DEFAULT_COST);
    const off = store.subscribe(() => seen.push(store.get().mpg));
    store.set({ mpg: 8 });
    expect(store.get()).toEqual({ ...DEFAULT_COST, mpg: 8 });
    store.reset();
    expect(store.get()).toEqual(DEFAULT_COST);
    off();
    store.set({ mpg: 9 });
    expect(seen).toEqual([8, 6.5]);
  });

  it("a snapshot is stable until something changes (needed by useSyncExternalStore)", () => {
    const store = createCostStore(DEFAULT_COST);
    expect(store.get()).toBe(store.get());
    store.set({ pay: 33 });
    const after = store.get();
    store.set({ pay: 33 });
    expect(store.get()).toBe(after);
  });

  it("calls onChange so the URL can follow", () => {
    const calls: number[] = [];
    const store = createCostStore(DEFAULT_COST, (a) => calls.push(a.pay));
    store.set({ pay: 50 });
    expect(calls).toEqual([50]);
  });
});
