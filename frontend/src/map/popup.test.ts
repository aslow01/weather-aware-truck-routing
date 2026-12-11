import { describe, expect, it } from "vitest";
import type { Checkpoint, RouteOption } from "../api/types";
import { buildPopupModel, dotTooltipText } from "./popup";

const evil = `<img src=x onerror=alert(1)>"&'`;

const cp: Checkpoint = {
  index: 7, lat: 41.6, lon: -106.3, mile: 175, represented_mi: 25, eta_utc: "2026-12-11T01:44:00Z",
  weather: { forecast_time_utc: "2026-12-11T01:00:00Z", wind_mph: 46, gust_mph: 65, rain_in_hr: 0, snow_in_hr: 0.11, filled: true },
  levels: { wind_table: "severe", wind: "no_travel", rain: "low", snow: "low" },
  load_rule: "no_travel_wind_45_54_over_30000_lb", level: "no_travel", score: 4, reasons: [evil], reasons_data: [], decider: null,
};
const route = { id: "B", name: evil, distance_mi: 498.2, checkpoints: Array.from({ length: 21 }, () => cp) } as unknown as RouteOption;

describe("popup model", () => {
  const m = buildPopupModel(route, cp, "America/Denver", 35000);
  it("keeps API text verbatim as plain strings", () => {
    expect(m.reasons).toEqual([evil]);
  });
  it("shows the forecast hour as a range and the fallback note", () => {
    expect(m.forecastHour).toBe("6:00–7:00 PM MST");
    expect(m.filled).toBe(true);
    expect(m.eta).toBe("Thu, Dec 10, 6:44 PM MST");
  });
  it("titles and mile line", () => {
    expect(m.title).toBe("Route B · Checkpoint 8 of 21");
    expect(m.mileLine).toBe("Mile 175 of 498.2");
  });
  it("explains the load rule and marks the decisive row", () => {
    const wind = m.rows[0]!;
    expect(wind.note).toBe("Severe → No Travel with load");
    expect(wind.decisive).toBe(true);
    expect(m.rows[1]!.decisive).toBe(false);
    expect(wind.value.replaceAll("\u00A0", " ")).toBe("46 mph (gusts 65)");
  });
});

describe("popup: Why this level?", () => {
  const plain = (s: string) => s.replaceAll(" ", " ");

  it("explains the load rule with the table level and the raised level", () => {
    const why = buildPopupModel(route, cp, "America/Denver", 35000).why;
    expect(why?.title).toBe("Why this level?");
    expect(why?.lines.map(plain)).toEqual([
      "Wind 46 mph is Severe by the wind table.",
      "Loads over 30,000 lb raise it to No Travel (this load: 35,000 lb).",
    ]);
    expect(plain(why?.others ?? "")).toBe("Rain 0.00 in/hr → Low · Snow 0.11 in/hr → Low");
    expect(why?.rule).toBe("The level is the worst of wind, rain and snow.");
  });

  it("draws one ruler per deciding variable: the table band is current, the raised band is marked", () => {
    const ruler = buildPopupModel(route, cp, "America/Denver", 35000).why?.rulers[0];
    expect(ruler?.bands.map((b) => b.state)).toEqual(["muted", "muted", "muted", "current", "raised"]);
    expect(ruler?.bands.map((b) => b.level)).toEqual(["low", "moderate", "high", "severe", "no_travel"]);
    expect(plain(ruler?.flag ?? "")).toBe("46 mph");
    expect(ruler?.ticks.map((t) => t.label)).toEqual(["0", "25", "35", "45", "55"]);
    expect(ruler?.position).toBeCloseTo((3 + 0.1) / 5, 6);
  });

  it("only the band holding the value is current when no load rule applies", () => {
    const snowy: Checkpoint = {
      ...cp,
      weather: { ...cp.weather, wind_mph: 11, snow_in_hr: 2.74 },
      levels: { wind_table: "low", wind: "low", rain: "low", snow: "severe" },
      load_rule: "none", level: "severe", score: 3,
    };
    const why = buildPopupModel(route, snowy, "America/Denver", 35000).why;
    expect(why?.rulers[0]?.bands.map((b) => b.state)).toEqual(["muted", "muted", "muted", "current", "muted"]);
    expect(why?.lines.map(plain)).toEqual(["Snow decided it: 2.74 in/hr is in the Severe band (2.0–3.0 in/hr)."]);
    expect(why?.rulers[0]?.caption).toBeNull(); // a caption only when there are several rulers
  });

  it("falls back to the server's reasons when the mirror and the server disagree", () => {
    const odd: Checkpoint = { ...cp, level: "high", score: 2 };
    const m = buildPopupModel(route, odd, "America/Denver", 35000);
    expect(m.why).toBeNull();
    expect(m.reasons).toEqual([evil]);
  });
});

describe("dot tooltip", () => {
  it("builds `Mile 175 · 6:44 PM MST · No Travel`", () => {
    expect(dotTooltipText(cp, "America/Denver")).toBe("Mile 175 · 6:44 PM MST · No Travel");
  });
});

describe("popup road and weather detail", () => {
  const pass: Checkpoint = {
    ...cp,
    index: 4,
    tz: "America/Los_Angeles",
    elevation_ft: 3022,
    high_point: { name: "Snoqualmie Pass", elevation_ft: 3022, relief_ft: 2100 },
    lead: "trend",
    weather: { ...cp.weather, filled: false, temp_f: 31, feels_like_f: 24, condition: "snow_heavy", visibility_mi: 0.4, precip_probability: 76, freezing_level_ft: 2300, is_day: false },
  };
  const wRoute = {
    id: "A",
    name: "I-90",
    distance_mi: 138,
    checkpoints: [pass],
    advisories: [{ code: "ice_possible", from_mi: 150, to_mi: 200, eta_from_utc: "2026-12-11T01:00:00Z", eta_to_utc: "2026-12-11T03:00:00Z", params: { temp_f: 22 } }],
    nws_alerts: [
      { id: "n1", event: "Winter Weather Advisory", category: "winter", severity: "Minor", headline: "x", from_mi: 140, to_mi: 160, eta_from_utc: "2026-12-11T01:00:00Z", ends_utc: "2026-12-11T14:00:00Z", tz: "America/Los_Angeles", url: null },
    ],
  } as unknown as RouteOption;
  const m = buildPopupModel(wRoute, pass, "America/Denver", 35000);

  it("names the pass with its height and the freezing level", () => {
    expect(m.detail.pass).toBe("Snoqualmie Pass · 3,022\u00A0ft · freezing level 2,300\u00A0ft");
    // the pass line already says the height, so the popup does not repeat it as a row
    expect(m.detail.elevation).toBe("3,022\u00A0ft");
  });
  it("writes the weather, the chance of precipitation, night and the forecast age", () => {
    expect(m.detail.temperature).toBe("31°F (feels 24°F)");
    expect(m.detail.sky?.replace(/\u00A0/g, " ")).toBe("Light snow (0.11 in/hr) · Vis 0.4 mi");
    expect(m.detail.precip).toBe("76%");
    expect(m.detail.night).toBe(true);
    expect(m.detail.lead?.text).toBe("Trend");
  });
  it("reads the time on the checkpoint's own clock, not the trip's", () => {
    expect(m.eta).toBe("Thu, Dec 10, 5:44 PM PST");
  });
  it("lists the advisories that cover this mile only", () => {
    const here = buildPopupModel(wRoute, { ...pass, mile: 155 }, "America/Denver", 35000);
    expect(here.detail.advisories.map((c) => c.kind)).toEqual(["nws", "ice"]);
    expect(m.detail.advisories.map((c) => c.kind)).toEqual(["ice"]);
    expect(buildPopupModel(wRoute, { ...pass, mile: 20 }, "America/Denver", 35000).detail.advisories).toEqual([]);
  });
  it("says nothing extra for a checkpoint with none of it (an old plan)", () => {
    const plain = buildPopupModel(route, cp, "America/Denver", 35000);
    expect(plain.detail).toEqual({ pass: null, temperature: null, sky: null, elevation: null, precip: null, night: false, lead: null, advisories: [] });
  });
  it("puts the tooltip of a dot on the checkpoint's clock too", () => {
    expect(dotTooltipText({ mile: 51, eta_utc: "2026-12-11T01:44:00Z", level: "low", tz: "America/Los_Angeles" }, "America/Denver")).toBe("Mile 51 · 5:44 PM PST · Low");
  });
});
