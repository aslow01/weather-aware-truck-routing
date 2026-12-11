import { describe, expect, it } from "vitest";
import {
  NBSP,
  formatDuration,
  formatMileMarker,
  formatMiles,
  formatRate,
  formatRouteLabel,
  formatRouteLabelParts,
  formatStops,
  formatWind,
} from "./format";

const plain = (s: string) => s.replaceAll(NBSP, " ");

describe("formatDuration", () => {
  it("rounds half-up to whole minutes and pads minutes after hours", () => {
    expect([28140, 2700, 3600, 29100, 0, 89, 90].map((s) => plain(formatDuration(s)))).toEqual([
      "7 h 49 min", "45 min", "1 h 00 min", "8 h 05 min", "0 min", "1 min", "2 min",
    ]);
    expect(plain(formatDuration(27 * 3600 + 600))).toBe("27 h 10 min");
  });
});

describe("formatMiles", () => {
  it("uses 1 decimal and a thousands separator", () => {
    expect([520.4, 1234.5, 0].map((m) => plain(formatMiles(m)))).toEqual(["520.4 mi", "1,234.5 mi", "0.0 mi"]);
  });
  it("drops a trailing .0 on checkpoint miles", () => {
    expect([175, 498.2, 0, 1234].map(formatMileMarker)).toEqual(["175", "498.2", "0", "1,234"]);
  });
});

describe("rates and wind", () => {
  it("keeps 2 decimals and up to 4 when the API sent them", () => {
    expect([0, 0.1, 0.12, 1.003, 1.0004, 3.003].map(formatRate)).toEqual(["0.00", "0.10", "0.12", "1.003", "1.0004", "3.003"]);
  });
  it("writes gusts or n/a", () => {
    expect(plain(formatWind(47, 66))).toBe("47 mph (gusts 66)");
    expect(plain(formatWind(47, null))).toBe("47 mph (gusts n/a)");
  });
});

describe("route label", () => {
  it("builds the permanent label", () => {
    expect(plain(formatRouteLabel("B", true, 520.4, 28140, "High"))).toBe("B ★ · 520 mi · 7 h 49 min · worst High");
    expect(plain(formatRouteLabel("A", false, 549, 27600, "No Travel"))).toBe("A · 549 mi · 7 h 40 min · worst No Travel");
    const parts = formatRouteLabelParts("B", true, 520.4, 28140, "High");
    expect([plain(parts.main), parts.worst]).toEqual(["B ★ · 520 mi · 7 h 49 min", "worst High"]);
  });
});

describe("stops line", () => {
  it("counts and pluralizes", () => {
    const b = { kind: "break_30min" as const, mile: 1, start_utc: "", duration_s: 1800, lat: 0, lon: 0 };
    const r = { kind: "rest_10h" as const, mile: 2, start_utc: "", duration_s: 36000, lat: 0, lon: 0 };
    expect(formatStops([])).toBeNull();
    expect(plain(formatStops([b]) ?? "")).toBe("Includes 1 break of 30 min");
    expect(plain(formatStops([r, b, r, b, b]) ?? "")).toBe("Includes 2 rests of 10 h and 3 breaks of 30 min");
  });
});
