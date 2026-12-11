import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PlanResponse } from "../api/types";
import "../i18n/testLocales";
import { withLocale } from "../i18n/locale";
import { checkpointReasonLine, checkpointReasonLines, recommendationReason, warningText } from "./reasonText";

const dir = new URL("../../dev-samples/", import.meta.url);
const plans = readdirSync(dir)
  .filter((f) => f.startsWith("plan") && f.endsWith(".json"))
  .map((f) => ({ name: f, plan: JSON.parse(readFileSync(new URL(f, dir), "utf8")) as PlanResponse }))
  .filter((p) => p.name !== "plan-xss.json");

const plain = (s: string) => s.replaceAll("\u00A0", " ");

describe("English parity with the sentences the server wrote", () => {
  it("every checkpoint reason, in every sample plan", () => {
    let checked = 0;
    for (const { name, plan } of plans) {
      for (const route of plan.routes) {
        for (const cp of route.checkpoints) {
          cp.reasons.forEach((english, i) => {
            const data = cp.reasons_data[i];
            expect(data, `${name} ${route.id} #${cp.index}`).toBeDefined();
            expect(plain(checkpointReasonLine(data!) ?? "?"), `${name} ${route.id} #${cp.index}`).toBe(english);
            checked += 1;
          });
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("the recommendation's reason, in every sample plan", () => {
    for (const { name, plan } of plans) {
      expect(plain(recommendationReason(plan.recommendation)), name).toBe(plan.recommendation.reason);
    }
  });

  it("every warning, in every sample plan", () => {
    const seen = new Set<string>();
    for (const { name, plan } of plans) {
      for (const w of plan.warnings) {
        expect(plain(warningText(w)), name).toBe(w.message);
        seen.add(w.code);
      }
    }
    expect([...seen].sort()).toEqual(["fewer_than_three_routes", "no_safe_route"]);
  });
});

describe("the other reasons the server can give", () => {
  const rec = (code: string, params: object, reason = "ENGLISH") =>
    ({ reason, reason_data: { code, params: { winner: "B", metric: null, unit: null, equal_on: [], winner_value: null, others: [], avoids_no_travel: true, slower_min: null, tie_routes: [], ...params } } }) as never;

  it("builds each metric's sentence", () => {
    const sev = rec("fewest_severe_miles", { metric: "severe_mi", unit: "mi", winner_value: 0, others: [{ route_id: "A", value: 12.5 }, { route_id: "C", value: 30 }] });
    expect(recommendationReason(sev)).toBe("Same No Travel miles as Routes A and C; Route B has fewer Severe miles (0.0 vs 12.5 on Route A and 30.0 on Route C).");
    const time = rec("shortest_time", { metric: "duration", unit: "min", winner_value: 485, others: [{ route_id: "A", value: 500 }], slower_min: 75 });
    expect(plain(recommendationReason(time))).toBe(
      "Same weather risk as Route A; Route B has a shorter travel time (8 h 05 min vs 8 h 20 min on Route A). It is 1 h 15 min slower than Route A, the fastest route.",
    );
    const risk = rec("lowest_avg_risk", { metric: "avg_risk", unit: "score", winner_value: 0.52, others: [{ route_id: "A", value: 0.6 }] });
    expect(recommendationReason(risk)).toContain("(0.52 vs 0.60 on Route A)");
    const dist = rec("shortest_distance", { metric: "distance_mi", unit: "mi", winner_value: 520.4, others: [{ route_id: "A", value: 549 }] });
    expect(plain(recommendationReason(dist))).toContain("Route B is shorter (520.4 mi vs 549.0 mi on Route A)");
    const tie = rec("tie", { tie_routes: ["A", "B", "C"], winner: "A" });
    expect(recommendationReason(tie)).toBe("Routes A, B and C are equal on risk, time and distance; Route A is listed first.");
  });

  it("falls back to the API's text for a code it does not know", () => {
    expect(recommendationReason(rec("brand_new_code", {}, "The API's own sentence."))).toBe("The API's own sentence.");
    expect(recommendationReason({ reason: "Only text", reason_data: undefined as never })).toBe("Only text");
    expect(warningText({ code: "something_new" as never, message: "Hello", params: {} })).toBe("Hello");
    expect(checkpointReasonLines({ reasons: ["API text"], reasons_data: [{ code: "future" as never, params: {} } as never] })).toEqual(["API text"]);
  });
});

describe("other languages", () => {
  const plan = plans.find((p) => p.name === "plan.json")!.plan;
  const wind = { code: "wind_load_rule", params: { value: 41, from: 35, to: 44, weight_lb: 45000, over_lb: 40000, level: "severe" } } as const;

  it("writes the checkpoint sentence in each language, with the same figures", () => {
    expect(withLocale("en", () => plain(checkpointReasonLine(wind)!))).toBe("Wind 41 mph (35–44 mph) with 45,000 lb load (over 40,000 lb) → Severe.");
    expect(withLocale("es", () => plain(checkpointReasonLine(wind)!))).toBe("Viento de 41 mph (35–44 mph) con una carga de 45.000 lb (más de 40.000 lb) → Severo.");
    expect(withLocale("fr", () => checkpointReasonLine(wind)!)).toContain("→ Sévère.");
    expect(withLocale("pt", () => checkpointReasonLine(wind)!)).toContain("→ Severo.");
  });

  it("rain and snow use the decimal separator of the language", () => {
    const rain = { code: "precip_band", params: { variable: "rain", value: 0.12, from: 0.1, to: 0.25, level: "moderate" } } as const;
    expect(withLocale("en", () => plain(checkpointReasonLine(rain)!))).toBe("Rain 0.12 in/hr (0.10–0.25 in/hr) → Moderate.");
    expect(withLocale("es", () => plain(checkpointReasonLine(rain)!))).toBe("Lluvia de 0,12 in/hr (0,10–0,25 in/hr) → Moderado.");
    expect(withLocale("fr", () => plain(checkpointReasonLine(rain)!))).toBe("Pluie de 0,12 in/hr (0,10–0,25 in/hr) → Modéré.");
    expect(withLocale("pt", () => plain(checkpointReasonLine(rain)!))).toBe("Chuva de 0,12 in/hr (0,10–0,25 in/hr) → Moderado.");
  });

  it("the recommendation and its warnings read in each language", () => {
    for (const l of ["es", "fr", "pt"] as const) {
      withLocale(l, () => {
        const text = plain(recommendationReason(plan.recommendation));
        expect(text).not.toBe(plan.recommendation.reason);
        expect(text).toMatch(/B/);
        expect(text).toMatch(/1 h 00 min/);
        expect(text).toMatch(/25,0 mi/);
        expect(warningText({ code: "no_safe_route", message: "x", params: {} })).not.toBe("x");
        expect(warningText({ code: "severe_on_recommended", message: "x", params: { severe_mi: 12.5 } })).toContain("12,5");
      });
    }
  });
});
