import { describe, expect, it } from "vitest";
import type { ConditionKey } from "../api/types";
import { ALL_LOCALES, withLocale } from "../i18n/testLocales";
import { messages } from "../i18n";
import { withUnits } from "./units";
import { CONDITION_ORDER, conditionLabel, conditionRank, glanceText, leadTagText, nowText, routeWeatherGlance, temperatureText, visibilityText, weatherLine, weatherLines } from "./weatherText";
import { samplePlan } from "./testPlan";

const plain = (s: string) => s.replaceAll("\u00A0", " ");

describe("conditions", () => {
  it("knows the 15 keys of the contract, mildest first, with the server's order", () => {
    expect(CONDITION_ORDER).toHaveLength(15);
    expect(new Set(CONDITION_ORDER).size).toBe(15);
    expect(CONDITION_ORDER[0]).toBe("clear");
    expect(CONDITION_ORDER.at(-1)).toBe("thunderstorm");
    expect(conditionRank("snow_heavy")).toBeGreaterThan(conditionRank("snow"));
    expect(conditionRank("freezing_rain")).toBeGreaterThan(conditionRank("rain_heavy"));
    expect(conditionRank(null)).toBe(-1);
  });

  it("has a catalog entry for every key in every language", () => {
    for (const lang of ALL_LOCALES) {
      withLocale(lang, () => {
        for (const key of CONDITION_ORDER) {
          const label = conditionLabel(key);
          expect(label, `${lang} ${key}`).not.toBe(`cond.${key}`);
          expect(label.length).toBeGreaterThan(2);
        }
      });
    }
    expect(Object.keys(messages).filter((k) => k.startsWith("cond."))).toHaveLength(15);
  });

  it("shows an unknown key as words rather than a blank", () => {
    expect(conditionLabel("volcanic_ash" as ConditionKey)).toBe("volcanic ash");
  });
});

describe("temperatureText", () => {
  it("says feels-like only when it differs by 3 °F or more", () => {
    expect(temperatureText(28, 19)).toBe("28°F (feels 19°F)");
    expect(temperatureText(28, 26)).toBe("28°F");
    expect(temperatureText(28, 25)).toBe("28°F (feels 25°F)");
    expect(temperatureText(28, null)).toBe("28°F");
    expect(temperatureText(null, 19)).toBeNull();
    expect(temperatureText(undefined, undefined)).toBeNull();
  });

  it("writes a real minus sign below zero and converts in metric", () => {
    expect(temperatureText(-4, -15)).toBe("\u22124°F (feels \u221215°F)");
    withUnits("metric", () => {
      expect(temperatureText(32, 32)).toBe("0°C");
      expect(temperatureText(28, 19)).toBe("\u22122°C (feels \u22127°C)");
    });
  });
});

describe("weatherLine", () => {
  it("joins temperature, sky and visibility", () => {
    expect(plain(weatherLine({ temp_f: 28, feels_like_f: 19, condition: "snow_heavy", visibility_mi: 0.3 }) ?? "")).toBe("28°F (feels 19°F) · Heavy snow · Vis 0.3 mi");
  });
  it("leaves out what the provider did not send, and is null when nothing arrived", () => {
    expect(weatherLine({ temp_f: 40, feels_like_f: 40, condition: null, visibility_mi: null })).toBe("40°F");
    expect(weatherLine({ temp_f: null, feels_like_f: null, condition: "fog", visibility_mi: null })).toBe("Fog");
    expect(weatherLine({})).toBeNull();
  });
  it("splits into the two lines of the table", () => {
    const l = weatherLines({ temp_f: 24, feels_like_f: 17, condition: "snow", visibility_mi: 2.5 });
    expect(l.temperature).toBe("24°F (feels 17°F)");
    expect(plain(l.sky ?? "")).toBe("Snow · Vis 2.5 mi");
  });
  it("converts the visibility to kilometers in metric", () => {
    withUnits("metric", () => expect(plain(visibilityText(1) ?? "")).toBe("Vis 1.6 km"));
    expect(visibilityText(null)).toBeNull();
  });
});

describe("precipitation labels carry their rate", () => {
  it("the checkpoint line says the measured rate next to the sky", () => {
    expect(plain(weatherLine({ temp_f: 28, feels_like_f: 28, condition: "snow_heavy", visibility_mi: null, snow_in_hr: 1.4, rain_in_hr: 0 }) ?? "")).toBe("28°F · Heavy snow (1.40 in/hr)");
  });
  it("softens 'Heavy snow' when the rate is under the Moderate edge, so it does not sit next to a Low level", () => {
    const l = weatherLines({ temp_f: 30, feels_like_f: 30, condition: "snow_heavy", visibility_mi: null, snow_in_hr: 0.1, rain_in_hr: 0 });
    expect(plain(l.sky ?? "")).toBe("Light snow (0.10 in/hr)");
  });
  it("the card glance shows the softened worst sky with its rate, and keeps the highest rate of the same sky", () => {
    const cp = (snow: number, cond: ConditionKey = "snow_heavy") => ({ weather: { temp_f: 30, condition: cond, snow_in_hr: snow, rain_in_hr: 0 } }) as never;
    const route = { checkpoints: [cp(0.1), cp(0.3), cp(0.2)] };
    expect(plain(glanceText(route) ?? "")).toBe("Coldest 30°F · Light snow (0.30 in/hr)");
    expect(plain(glanceText({ checkpoints: [cp(0.1), cp(1.2), cp(0.2, "fog")] }) ?? "")).toBe("Coldest 30°F · Heavy snow (1.20 in/hr)");
  });
  it("uses mm/h in metric", () => {
    withUnits("metric", () => expect(plain(weatherLine({ temp_f: null, feels_like_f: null, condition: "rain_heavy", visibility_mi: null, rain_in_hr: 0.5 }) ?? "")).toBe("Heavy rain (12.7 mm/h)"));
  });
});

describe("route glance", () => {
  const plan = samplePlan();
  it("is the coldest temperature and the worst sky over the checkpoints", () => {
    const route = plan.routes[0]!;
    const g = routeWeatherGlance(route);
    const temps = route.checkpoints.map((c) => c.weather.temp_f).filter((x): x is number => typeof x === "number");
    expect(g.coldestF).toBe(Math.min(...temps));
    expect(g.worst).not.toBeNull();
    expect(glanceText(route)).toContain("Coldest");
  });
  it("is null without any of it", () => {
    expect(glanceText({ checkpoints: [] })).toBeNull();
  });
});

describe("now text and lead tags", () => {
  it("writes the end of the trip in a few words", () => {
    expect(nowText({ temp_f: 23, feels_like_f: 21, condition: "snow_heavy", visibility_mi: 7 })).toBe("23°F heavy snow");
    expect(nowText({ temp_f: null, feels_like_f: null, condition: null, visibility_mi: null })).toBeNull();
  });
  it("tags only the forecasts that are not firm", () => {
    expect(leadTagText("normal")).toBeNull();
    expect(leadTagText(undefined)).toBeNull();
    expect(leadTagText("trend")).toBe("Trend");
    expect(leadTagText("outlook")).toBe("Outlook");
  });
});
