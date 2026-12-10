import { describe, expect, it } from "vitest";
import type { Checkpoint, RouteOption } from "../api/types";
import { buildPopupModel, dotTooltipText } from "./popup";

const evil = `<img src=x onerror=alert(1)>"&'`;

const cp: Checkpoint = {
  index: 7, lat: 41.6, lon: -106.3, mile: 175, represented_mi: 25, eta_utc: "2026-12-11T01:44:00Z",
  weather: { forecast_time_utc: "2026-12-11T01:00:00Z", wind_mph: 46, gust_mph: 65, rain_in_hr: 0, snow_in_hr: 0.11, filled: true },
  levels: { wind_table: "severe", wind: "no_travel", rain: "low", snow: "low" },
  load_rule: "no_travel_wind_45_54_over_30000_lb", level: "no_travel", score: 4, reasons: [evil],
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

describe("dot tooltip", () => {
  it("builds `Mile 175 · 6:44 PM MST · No Travel`", () => {
    expect(dotTooltipText(cp, "America/Denver")).toBe("Mile 175 · 6:44 PM MST · No Travel");
  });
});
