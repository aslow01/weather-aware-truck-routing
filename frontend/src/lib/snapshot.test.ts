import { describe, expect, it } from "vitest";
import { decidingVariable, isPlanSnapshot, recommendedRoute, shortPlace, snapshotFromPlan, tripTitle, withoutCheckpoints, worstLevel } from "./snapshot";
import { samplePlan } from "./testPlan";

const QUERY = "origin=Denver,%20CO&destination=Salt%20Lake%20City,%20UT&departure=2026-12-10T16:00&tz=America/Denver&weight_lb=35000&interval_mi=25";

describe("shortPlace", () => {
  it("keeps the first segment of the label", () => {
    expect(shortPlace("Denver, CO", "Denver, Colorado, United States", 39.7, -104.9)).toBe("Denver");
  });
  it("shows coordinates typed by the user with 2 decimals", () => {
    expect(shortPlace("39.7392, -104.9849", "39.7392, -104.9849", 39.7392, -104.9849)).toBe("39.74, -104.98");
  });
});

describe("decidingVariable", () => {
  it("picks the highest level and prefers wind on a tie", () => {
    expect(decidingVariable({ wind: "low", rain: "low", snow: "high" })).toBe("snow");
    expect(decidingVariable({ wind: "high", rain: "high", snow: "moderate" })).toBe("wind");
    expect(decidingVariable({ wind: "low", rain: "low", snow: "low" })).toBe("wind");
    expect(decidingVariable({ wind: "moderate", rain: "severe", snow: "severe" })).toBe("rain");
  });
});

describe("snapshotFromPlan", () => {
  const plan = samplePlan();
  const snap = snapshotFromPlan(plan, QUERY, 1_000);

  it("keeps the trip, the recommendation and every route", () => {
    expect(snap.from).toBe("Denver");
    expect(snap.to).toBe("Salt Lake City");
    expect(tripTitle(snap)).toBe("Denver → Salt Lake City");
    expect(snap.recommended).toBe("B");
    expect(snap.routes.map((r) => r.id)).toEqual(["A", "B", "C"]);
    expect(snap.query).toBe(QUERY);
    expect(snap.savedAt).toBe(1_000);
  });

  it("reduces each checkpoint to level, variable and values", () => {
    const b = recommendedRoute(snap);
    expect(b?.checkpoints).toHaveLength(plan.routes[1]?.checkpoints.length ?? -1);
    const mile100 = b?.checkpoints.find((c) => c.mile === 100);
    expect(mile100).toMatchObject({ level: "high", variable: "wind" });
    expect(JSON.stringify(snap)).not.toContain("geometry");
  });

  it("reports the worst level of the recommended route", () => {
    expect(worstLevel(snap)).toBe("high");
  });

  it("is a valid snapshot, and so is its summary", () => {
    expect(isPlanSnapshot(snap)).toBe(true);
    const summary = withoutCheckpoints(snap);
    expect(isPlanSnapshot(summary)).toBe(true);
    expect(summary.routes.every((r) => r.checkpoints.length === 0)).toBe(true);
    expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(snap).length / 2);
  });

  it("survives a JSON round trip", () => {
    expect(isPlanSnapshot(JSON.parse(JSON.stringify(snap)))).toBe(true);
  });
});

describe("isPlanSnapshot rejects tampered data", () => {
  const good = () => JSON.parse(JSON.stringify(snapshotFromPlan(samplePlan(), QUERY, 1))) as Record<string, unknown>;

  it.each([
    ["not an object", null],
    ["an array", []],
    ["a string", "x"],
  ])("%s", (_name, value) => {
    expect(isPlanSnapshot(value)).toBe(false);
  });

  it("rejects a bad level, a missing recommended route and oversized text", () => {
    const a = good();
    ((a["routes"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["max_level"] = "extreme";
    expect(isPlanSnapshot(a)).toBe(false);

    const b = good();
    b["recommended"] = "Z";
    expect(isPlanSnapshot(b)).toBe(false);

    const c = good();
    c["from"] = "x".repeat(5_000);
    expect(isPlanSnapshot(c)).toBe(false);

    const d = good();
    d["routes"] = [];
    expect(isPlanSnapshot(d)).toBe(false);

    const e = good();
    e["departure_utc"] = "not a date";
    expect(isPlanSnapshot(e)).toBe(false);
  });

  it("rejects non-finite numbers and a recommendation that is not among the routes", () => {
    const a = good();
    a["weight_lb"] = Number.NaN;
    expect(isPlanSnapshot(JSON.parse(JSON.stringify({ ...a, weight_lb: "35000" })))).toBe(false);

    const b = good();
    b["routes"] = (b["routes"] as Array<Record<string, unknown>>).filter((r) => r["id"] !== "B");
    expect(isPlanSnapshot(b)).toBe(false);
  });
});

describe("snapshot keeps the road and weather detail", () => {
  it("carries the weather of each checkpoint, the advisories, the NWS alerts and the passes", async () => {
    const { samplePlan } = await import("./testPlan");
    const snap = snapshotFromPlan(samplePlan(), "q", 0);
    const route = snap.routes[0]!;
    expect(route.arrival_tz).toBeTruthy();
    expect(route.checkpoints[3]?.temp_f).toBe(24);
    expect(route.checkpoints[3]?.condition).toBe("snow_heavy");
    expect(route.checkpoints[3]?.tz).toBe("America/Denver");
    expect(route.advisories?.length).toBeGreaterThan(0);
    expect(route.nws_alerts?.[0]?.event).toBe("High Wind Warning");
    expect(route.high_points?.[0]?.elevation_ft).toBe(8031);
    expect(isPlanSnapshot(JSON.parse(JSON.stringify(snap)))).toBe(true);
  });

  it("still accepts a snapshot saved before any of this existed", () => {
    const old = JSON.parse(JSON.stringify(snapshotFromPlan(samplePlan(), "q", 0)));
    for (const r of old.routes) {
      for (const k of ["arrival_tz", "after_dark_min", "advisories", "nws_alerts", "high_points"]) delete r[k];
      for (const c of r.checkpoints) for (const k of ["tz", "temp_f", "feels_like_f", "condition", "visibility_mi"]) delete c[k];
    }
    expect(isPlanSnapshot(old)).toBe(true);
  });

  it("refuses saved detail of the wrong shape (storage is untrusted)", () => {
    const bad = JSON.parse(JSON.stringify(snapshotFromPlan(samplePlan(), "q", 0)));
    bad.routes[0].nws_alerts = [{ id: "x", event: "Boom", url: "javascript:alert(1)" }];
    expect(isPlanSnapshot(bad)).toBe(false);
    const bad2 = JSON.parse(JSON.stringify(snapshotFromPlan(samplePlan(), "q", 0)));
    bad2.routes[0].checkpoints[0].temp_f = "hot";
    expect(isPlanSnapshot(bad2)).toBe(false);
    const bad3 = JSON.parse(JSON.stringify(snapshotFromPlan(samplePlan(), "q", 0)));
    bad3.routes[0].advisories = [{ code: "ice_possible", from_mi: 1 }];
    expect(isPlanSnapshot(bad3)).toBe(false);
  });
});
