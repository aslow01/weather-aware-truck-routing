// Contract drift guard: the backend golden files and the frontend mock samples must have the same shape,
// (the mock samples are what the typed UI code is exercised against).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ConfigResponse, HeatmapResponse, PlanResponse } from "./types";

const root = resolve(import.meta.dirname, "../../..");
const load = <T,>(path: string): T => JSON.parse(readFileSync(resolve(root, path), "utf8")) as T;

/** Recursive key shape: object keys sorted, arrays summarised by the shape of their first element. */
function shape(value: unknown, key = ""): unknown {
  if (key === "timings_ms") return "timings";
  if (key === "params") return "params"; // depends on `code`: the typed union covers it (see the API types)
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : [];
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = shape((value as Record<string, unknown>)[key], key);
    return out;
  }
  return value === null ? "null" : typeof value;
}

/** Keys present in `a` but not in `b`, as dotted paths (null/number differences are tolerated). */
function missingKeys(a: unknown, b: unknown, path = ""): string[] {
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    return Object.keys(ao).flatMap((k) => (k in bo ? missingKeys(ao[k], bo[k], `${path}.${k}`) : [`${path}.${k}`]));
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length && b.length) return missingKeys(a[0], b[0], `${path}[]`);
  return [];
}

describe("API contract drift", () => {
  it("plan golden file satisfies PlanResponse and matches the mock sample keys", () => {
    const golden: PlanResponse = load("backend/tests/data/plan.json");
    const sample = load<PlanResponse>("frontend/dev-samples/plan.json");
    expect(golden.routes.length).toBeGreaterThanOrEqual(2);
    expect(missingKeys(shape(golden), shape(sample))).toEqual([]);
    expect(missingKeys(shape(sample), shape(golden))).toEqual([]);
  });

  it("heatmap golden file matches the mock sample keys", () => {
    const golden: HeatmapResponse = load("backend/tests/data/heatmap.json");
    const sample = load<HeatmapResponse>("frontend/dev-samples/heatmap.json");
    expect(golden.risk.length).toBe(golden.count * golden.hours);
    expect(missingKeys(shape(golden), shape(sample))).toEqual([]);
    expect(missingKeys(shape(sample), shape(golden))).toEqual([]);
  });

  it("config golden file matches the mock sample keys", () => {
    const golden: ConfigResponse = load("backend/tests/data/config.json");
    const sample = load<ConfigResponse>("frontend/dev-samples/config.json");
    expect(missingKeys(shape(golden), shape(sample))).toEqual([]);
    expect(missingKeys(shape(sample), shape(golden))).toEqual([]);
  });
});
