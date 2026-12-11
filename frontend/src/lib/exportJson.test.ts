import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PlanResponse } from "../api/types";
import { DEFAULT_COST } from "./cost";
import { buildPlanExport } from "./exportJson";

const plan = JSON.parse(readFileSync(new URL("../../dev-samples/plan.json", import.meta.url), "utf8")) as PlanResponse;

describe("buildPlanExport", () => {
  const out = buildPlanExport(plan, DEFAULT_COST, "https://rutas.example/?origin=Denver");

  it("wraps the API answer untouched and names the format", () => {
    expect(out.format).toBe("weather-truck-routing-plan");
    expect(out.version).toBe(1);
    expect(out.plan).toEqual(plan);
    expect(out.share_link).toBe("https://rutas.example/?origin=Denver");
  });

  it("includes the cost assumptions and the per-route estimate, flagged as estimates", () => {
    expect(out.cost.assumptions).toEqual(DEFAULT_COST);
    expect(out.cost.routes.map((r) => r.id)).toEqual([...plan.routes].sort((a, b) => a.rank - b.rank).map((r) => r.id));
    expect(out.cost.note).toMatch(/estimate/i);
  });

  it("survives a JSON round trip", () => {
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });
});

describe("the JSON file keeps the road and weather detail", () => {
  it("carries the advisories, the NWS alerts, the passes and the weather of each checkpoint untouched", async () => {
    const { samplePlan } = await import("./testPlan");
    const plan = samplePlan();
    const out = buildPlanExport(plan, { diesel: 3.9, mpg: 6.5, pay: 30, delay: 80 } as never, "https://x.example/?a=1");
    const route = out.plan.routes[0]!;
    expect(route.advisories?.length).toBeGreaterThan(0);
    expect(route.nws_alerts?.[0]?.event).toBe("High Wind Warning");
    expect(route.high_points?.length).toBeGreaterThan(0);
    expect(route.checkpoints[3]?.weather.temp_f).toBe(24);
    expect(out.plan.meta.nws?.status).toBe("ok");
  });
});
