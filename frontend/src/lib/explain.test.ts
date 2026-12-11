import { describe, expect, it } from "vitest";
import type { Checkpoint, RiskLevel } from "../api/types";
import { classify } from "./risk";
import { decidingVariables, explainCheckpoint, rulerPosition } from "./explain";
import { whyText } from "./explainText";

const plain = (s: string) => s.replaceAll(" ", " ");

/** A checkpoint whose levels come from the same mirror the server rules are copied from. */
function cp(wind: number, rain: number, snow: number, weightLb: number): Checkpoint {
  const c = classify(wind, rain, snow, weightLb);
  const level = (n: number): RiskLevel => (["low", "moderate", "high", "severe", "no_travel"] as const)[n] ?? "low";
  const tableScore = classify(wind, 0, 0, 0).score;
  return {
    index: 0, lat: 40, lon: -105, mile: 100, represented_mi: 25, eta_utc: "2026-12-10T18:00:00Z",
    weather: { forecast_time_utc: "2026-12-10T18:00:00Z", wind_mph: wind, gust_mph: null, rain_in_hr: rain, snow_in_hr: snow, filled: false },
    levels: {
      wind_table: level(tableScore),
      wind: level(classify(wind, 0, 0, weightLb).score),
      rain: level(classify(0, rain, 0, weightLb).score),
      snow: level(classify(0, 0, snow, weightLb).score),
    },
    load_rule: c.loadRule, level: c.level, score: c.score, reasons: ["server reason"], reasons_data: [], decider: null,
  };
}

describe("explainCheckpoint", () => {
  it("snow decides: ruler on the Severe band with the value placed inside it", () => {
    const e = explainCheckpoint(cp(11, 0, 2.74, 35000), 35000);
    expect(e?.kind).toBe("decided");
    expect(e?.deciding).toEqual(["snow"]);
    expect(e?.viaLoad).toBe(false);
    const r = e?.rulers[0];
    expect(r?.variable).toBe("snow");
    expect(r?.band).toBe(3);
    expect(r?.raisedBand).toBeNull();
    expect(r?.edges).toEqual([0.5, 1, 2, 3]);
    expect(r?.position).toBeCloseTo((3 + 0.74) / 5, 6);
    expect(e?.others.map((o) => o.variable)).toEqual(["wind", "rain"]);
  });

  it("the load rule raises wind: ruler shows the table band and the raised band", () => {
    const e = explainCheckpoint(cp(38, 0, 0, 42000), 42000);
    expect(e?.level).toBe("severe");
    expect(e?.viaLoad).toBe(true);
    expect(e?.load).toEqual({ limitLb: 40000, tableLevel: "high", raisedTo: "severe" });
    expect(e?.rulers[0]).toMatchObject({ variable: "wind", band: 2, raisedBand: 3 });
    expect(decidingVariables(e!)).toEqual(["windLoad"]);
  });

  it("heavier load limit for 45-54 mph winds", () => {
    const e = explainCheckpoint(cp(46, 0, 0, 35000), 35000);
    expect(e?.load).toEqual({ limitLb: 30000, tableLevel: "severe", raisedTo: "no_travel" });
    expect(e?.level).toBe("no_travel");
  });

  it("same wind at a light load has no load line", () => {
    const e = explainCheckpoint(cp(38, 0, 0, 30000), 30000);
    expect(e?.level).toBe("high");
    expect(e?.viaLoad).toBe(false);
    expect(e?.load).toBeNull();
    expect(decidingVariables(e!)).toEqual(["wind"]);
  });

  it("a tie lists every variable at the worst level, in wind, rain, snow order", () => {
    const e = explainCheckpoint(cp(46, 0, 2.5, 25000), 25000);
    expect(e?.level).toBe("severe");
    expect(e?.deciding).toEqual(["wind", "snow"]);
    expect(e?.rulers.map((r) => r.variable)).toEqual(["wind", "snow"]);
  });

  it("all Low has no ruler", () => {
    const e = explainCheckpoint(cp(11, 0, 0, 35000), 35000);
    expect(e?.kind).toBe("all-low");
    expect(e?.rulers).toEqual([]);
    expect(e?.deciding).toEqual([]);
  });

  it("returns null when the mirror and the server disagree (the old reasons are shown instead)", () => {
    const c = cp(11, 0, 2.74, 35000);
    expect(explainCheckpoint({ ...c, level: "high", score: 2 }, 35000)).toBeNull();
    expect(explainCheckpoint({ ...c, levels: { ...c.levels, rain: "severe" } }, 35000)).toBeNull();
  });

  it("an open top band is drawn with the value capped at 1.5 times its lower edge", () => {
    const e = explainCheckpoint(cp(0, 0, 4, 35000), 35000);
    expect(e?.level).toBe("no_travel");
    expect(e?.rulers[0]?.band).toBe(4);
    expect(e?.rulers[0]?.position).toBeCloseTo((4 + 1 / 1.5) / 5, 6);
    expect(rulerPosition("snow", 99)).toBe(1);
  });
});

describe("rulerPosition", () => {
  it("places values by band index plus the linear fraction inside the band", () => {
    expect(rulerPosition("wind", 0)).toBe(0);
    expect(rulerPosition("wind", 12.5)).toBeCloseTo(0.5 / 5, 6);
    expect(rulerPosition("wind", 25)).toBeCloseTo(1 / 5, 6);
    expect(rulerPosition("rain", 0.375)).toBeCloseTo(2.5 / 5, 6);
  });
});

describe("whyText", () => {
  it("one deciding variable", () => {
    const e = explainCheckpoint(cp(11, 0, 2.74, 35000), 35000)!;
    const w = whyText(e, 35000);
    expect(w.lines.map(plain)).toEqual(["Snow decided it: 2.74 in/hr is in the Severe band (2.0–3.0 in/hr)."]);
    expect(plain(w.others ?? "")).toBe("Wind 11 mph → Low · Rain 0.00 in/hr → Low");
    expect(w.rule).toBe("The level is the worst of wind, rain and snow.");
  });

  it("open top band uses `over` for rain and snow and `or more` for wind", () => {
    expect(whyText(explainCheckpoint(cp(0, 0, 4, 35000), 35000)!, 35000).lines.map(plain)).toEqual([
      "Snow decided it: 4.00 in/hr is in the No Travel band (over 3.0 in/hr).",
    ]);
    expect(whyText(explainCheckpoint(cp(60, 0, 0, 10000), 10000)!, 10000).lines.map(plain)).toEqual([
      "Wind decided it: 60 mph is in the No Travel band (55 mph or more).",
    ]);
  });

  it("load rule: two lines", () => {
    const w = whyText(explainCheckpoint(cp(38, 0, 0, 42000), 42000)!, 42000);
    expect(w.lines.map(plain)).toEqual([
      "Wind 38 mph is High by the wind table.",
      "Loads over 40,000 lb raise it to Severe (this load: 42,000 lb).",
    ]);
  });

  it("tie: one sentence", () => {
    const w = whyText(explainCheckpoint(cp(46, 0, 2.5, 25000), 25000)!, 25000);
    expect(w.lines).toEqual(["Wind and snow both reach Severe."]);
  });

  it("all Low: the thresholds, no rule line", () => {
    const w = whyText(explainCheckpoint(cp(11, 0, 0, 35000), 35000)!, 35000);
    expect(w.lines).toEqual([
      "All three are under the first threshold: wind under 25 mph, rain under 0.1 in/hr, snow under 0.5 in/hr.",
    ]);
    expect(w.others).toBeNull();
    expect(w.rule).toBeNull();
  });
});

describe("decidingLabel (Level column)", () => {
  it("names the variable that decided, or none for Low", async () => {
    const { decidingLabel } = await import("./explainText");
    expect(decidingLabel(explainCheckpoint(cp(11, 0, 2.74, 35000), 35000))).toBe("snow");
    expect(decidingLabel(explainCheckpoint(cp(38, 0, 0, 42000), 42000))).toBe("wind + load");
    expect(decidingLabel(explainCheckpoint(cp(46, 0, 2.5, 25000), 25000))).toBe("wind, snow");
    expect(decidingLabel(explainCheckpoint(cp(5, 0, 0, 35000), 35000))).toBeNull();
    expect(decidingLabel(null)).toBeNull();
  });
});
