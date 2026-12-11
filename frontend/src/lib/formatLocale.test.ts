import { describe, expect, it } from "vitest";
import "../i18n/testLocales";
import { withLocale } from "../i18n/locale";
import { formatAvgRisk, formatDuration, formatMileMarker, formatMiles, formatMilesWhole, formatRate, formatRouteLabel, formatStops, formatUsd, formatWeight, formatWind } from "./format";
import { formatValue } from "./watchText";
import { formatClockOnly, formatClockTime, formatDateTime, formatSliderLabel, formatSlotRange, formatTableEta, zoneOptions } from "./time";
import { levelLabel } from "./risk";

/** Spaces of every kind (no-break, narrow no-break) read as one plain space. */
const plain = (s: string) => s.replace(/[\u00A0\u202F]/g, " ");

const ms = Date.parse("2026-12-10T18:42:00Z");
const zone = "America/Denver";

describe("driver view figures follow the language", () => {
  it("the clock without the zone: 12 h in English, 24 h elsewhere", () => {
    expect(withLocale("en", () => formatClockOnly(ms, zone))).toBe("11:42 AM");
    expect(withLocale("es", () => formatClockOnly(ms, zone))).toBe("11:42");
    expect(withLocale("pt", () => formatClockOnly(ms, zone))).toBe("11:42");
  });

  it("rain and snow rates use the language's decimal mark; wind stays whole", () => {
    expect(withLocale("en", () => formatValue("rain", 0.4))).toBe("0.4");
    expect(withLocale("es", () => formatValue("rain", 0.4))).toBe("0,4");
    expect(withLocale("fr", () => formatValue("snow", 2.4))).toBe("2,4");
    expect(withLocale("es", () => formatValue("snow", 2))).toBe("2");
    expect(withLocale("es", () => formatValue("wind", 37.4))).toBe("37");
  });
});

describe("numbers follow the language", () => {
  it("decimal and thousands separators", () => {
    expect(withLocale("en", () => plain(formatMiles(1234.5)))).toBe("1,234.5 mi");
    expect(withLocale("es", () => plain(formatMiles(1234.5)))).toBe("1234,5 mi");
    expect(withLocale("fr", () => plain(formatMiles(1234.5)))).toBe("1 234,5 mi");
    expect(withLocale("pt", () => plain(formatMiles(1234.5)))).toBe("1.234,5 mi");
  });

  it("rates, risk and weights", () => {
    expect(withLocale("fr", () => [formatRate(0.1), formatRate(1.0004), formatAvgRisk(0.5), plain(formatWeight(35000))])).toEqual(["0,10", "1,0004", "0,50", "35 000 lb"]);
    expect(withLocale("pt", () => [formatMileMarker(498.2), formatMileMarker(1234), plain(formatWeight(35000))])).toEqual(["498,2", "1.234", "35.000 lb"]);
    expect(withLocale("es", () => plain(formatMilesWhole(498.4)))).toBe("498 mi");
  });

  it("US dollars in the language's own style", () => {
    expect(withLocale("en", () => formatUsd(1681))).toBe("$1,681");
    expect(withLocale("pt", () => plain(formatUsd(1681)))).toBe("US$ 1.681");
    expect(withLocale("fr", () => plain(formatUsd(1681)))).toContain("1 681");
    expect(withLocale("es", () => formatUsd(1681))).toContain("US$");
  });

  it("units stay mph, in/hr, lb and mi in every language", () => {
    for (const l of ["en", "es", "fr", "pt"] as const) {
      withLocale(l, () => {
        expect(plain(formatWind(47, 66))).toContain("47 mph");
        expect(plain(formatMiles(10))).toMatch(/ mi$/);
        expect(plain(formatWeight(1000))).toMatch(/ lb$/);
      });
    }
  });

  it("durations keep h and min", () => {
    for (const l of ["en", "es", "fr", "pt"] as const) expect(withLocale(l, () => plain(formatDuration(29100)))).toBe("8 h 05 min");
  });
});

describe("words in formatted text follow the language", () => {
  it("gusts, stops and the route label", () => {
    expect(withLocale("es", () => plain(formatWind(47, null)))).toBe("47 mph (ráfagas s/d)");
    expect(withLocale("fr", () => plain(formatWind(47, 66)))).toBe("47 mph (rafales 66)");
    expect(withLocale("pt", () => plain(formatWind(47, null)))).toBe("47 mph (rajadas n/d)");
    const b = { kind: "break_30min" as const, mile: 1, start_utc: "", duration_s: 1800, lat: 0, lon: 0 };
    const r = { kind: "rest_10h" as const, mile: 2, start_utc: "", duration_s: 36000, lat: 0, lon: 0 };
    expect(withLocale("es", () => plain(formatStops([r, b, r, b, b]) ?? ""))).toBe("Incluye 2 descansos de 10 h y 3 pausas de 30 min");
    expect(withLocale("fr", () => plain(formatStops([b]) ?? ""))).toBe("Comprend 1 pause de 30 min");
    expect(withLocale("pt", () => plain(formatRouteLabel("B", true, 520.4, 28140, levelLabel("high"))))).toBe("B ★ · 520 mi · 7 h 49 min · pior nível: Alto");
    expect(withLocale("fr", () => plain(formatRouteLabel("A", false, 549, 27600, levelLabel("no_travel"))))).toContain("pire niveau : Trajet déconseillé");
  });

  it("level names", () => {
    expect(["en", "es", "fr", "pt"].map((l) => withLocale(l as "en", () => levelLabel("no_travel")))).toEqual(["No Travel", "No viajar", "Trajet déconseillé", "Não viajar"]);
  });
});

describe("times keep the US zone abbreviation and use the language's clock", () => {
  it("English is the 12-hour clock", () => {
    expect(withLocale("en", () => formatDateTime(ms, zone))).toBe("Thu, Dec 10, 11:42 AM MST");
  });

  it("the others use 24 hours and their own day and month names", () => {
    expect(withLocale("es", () => formatDateTime(ms, zone))).toBe("jue, 10 dic, 11:42 MST");
    expect(withLocale("fr", () => formatDateTime(ms, zone))).toBe("jeu. 10 déc., 11:42 MST");
    expect(withLocale("pt", () => formatDateTime(ms, zone))).toBe("qui., 10 de dez., 11:42 MST");
    expect(withLocale("fr", () => formatClockTime(Date.parse("2026-12-10T23:30:00Z"), zone))).toBe("16:30 MST");
  });

  it("table cells and the forecast range", () => {
    expect(withLocale("es", () => formatTableEta(ms, zone, "MST"))).toBe("jue 11:42");
    expect(withLocale("pt", () => formatTableEta(ms, "America/New_York", "MST"))).toBe("qui. 13:42 EST");
    expect(withLocale("fr", () => formatSlotRange(Date.parse("2026-12-10T18:00:00Z"), ms, zone))).toBe("11:00–12:00 MST");
    // The slot starts on another calendar day than the ETA: the date is added.
    expect(withLocale("es", () => formatSlotRange(Date.parse("2026-12-10T06:00:00Z"), ms, zone))).toBe("mié, 9 dic, 23:00–00:00 MST");
  });

  it("the slider label", () => {
    expect(withLocale("en", () => formatSliderLabel(ms, 12, zone))).toBe("+12 h after departure · Thu, Dec 10, 11:42 PM MST");
    expect(withLocale("es", () => formatSliderLabel(ms, 0, zone))).toBe("+0 h después de la salida · jue, 10 dic, 11:42 MST");
  });
});

describe("zone names", () => {
  it("are listed in the language, with the browser zone first when it is not listed", () => {
    expect(withLocale("es", () => zoneOptions(null)[0]?.label)).toBe("Hora del Este (Nueva York)");
    expect(withLocale("fr", () => zoneOptions("Europe/Paris")[0])).toEqual({ value: "Europe/Paris", label: "Votre fuseau horaire (Europe/Paris)" });
    expect(zoneOptions(null).map((z) => z.value)).toContain("America/Denver");
  });
});
