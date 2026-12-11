import { describe, expect, it, vi } from "vitest";
import type { StopsResponse } from "../api/types";
import { StopSearchStore, searchKey } from "./stopSearch";

const response = (n: number, mode: "live" | "fixture" = "live"): StopsResponse => ({
  request: { lat: 40, lon: -105, radius_mi: 10, limit: 12, need: "any" },
  stops: Array.from({ length: n }, (_, i) => ({
    id: `node/${i}`, kind: "fuel", name: null, brand: null, lat: 40, lon: -105, distance_mi: i, hgv: "yes", hgv_diesel: null,
    hgv_spaces: null, toilets: null, shower: null, open_24_7: null, osm_url: `https://www.openstreetmap.org/node/${i}`,
  })),
  total: n,
  meta: { mode, source: "openstreetmap", attribution: "", generated_at: "", timings_ms: {} },
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("StopSearchStore", () => {
  it("goes loading, then ok, and asks once per point", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(2, "fixture"));
    const store = new StopSearchStore(fetcher);
    store.find(40.12345, -105.5);
    expect(store.get(40.12345, -105.5)).toEqual({ status: "loading" });
    store.find(40.12349, -105.5); // same ~100 m cell
    await tick();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const s = store.get(40.12345, -105.5);
    expect(s?.status === "ok" && s.places.length).toBe(2);
    expect(s?.status === "ok" && s.recorded).toBe(true);
  });

  it("an empty answer is ok with no places", async () => {
    const store = new StopSearchStore(async () => response(0));
    store.find(1, 2);
    await tick();
    expect(store.get(1, 2)).toEqual({ status: "ok", places: [], recorded: false });
  });

  it("a failure is an error that a second find retries", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(response(1));
    const store = new StopSearchStore(fetcher);
    store.find(1, 2);
    await tick();
    expect(store.get(1, 2)).toEqual({ status: "error" });
    store.find(1, 2);
    await tick();
    expect(store.get(1, 2)?.status).toBe("ok");
  });

  it("clear drops results and ignores answers that arrive late", async () => {
    let resolve: (r: StopsResponse) => void = () => {};
    const store = new StopSearchStore(() => new Promise((r) => (resolve = r)));
    store.find(1, 2);
    store.clear();
    resolve(response(3));
    await tick();
    expect(store.get(1, 2)).toBeUndefined();
  });

  it("notifies subscribers and hands React a new snapshot each time", async () => {
    const store = new StopSearchStore(async () => response(1));
    const seen = vi.fn();
    const off = store.subscribe(seen);
    const before = store.snapshot();
    store.find(1, 2);
    await tick();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(store.snapshot()).not.toBe(before);
    off();
  });

  it("keys points to three decimals", () => {
    expect(searchKey(40.1234, -105.9996)).toBe("40.123,-106.000");
  });
});
