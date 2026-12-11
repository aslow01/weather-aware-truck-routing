import { describe, expect, it } from "vitest";
import { withLocale } from "../i18n/testLocales";
import { precipBand, precipKind, precipRate, softenedCondition } from "./precip";
import { precipLabel } from "./weatherText";
import { withUnits } from "./units";

const plain = (s: string) => s.replaceAll("\u00A0", " ");

describe("precipBand: the same cut-offs as the risk rules", () => {
  it("snow: light under the Moderate edge (0.5), moderate up to the High edge (1.0), heavy from there", () => {
    expect(precipBand("snow", 0)).toBe("light");
    expect(precipBand("snow", 0.49)).toBe("light");
    expect(precipBand("snow", 0.5)).toBe("moderate");
    expect(precipBand("snow", 0.99)).toBe("moderate");
    expect(precipBand("snow", 1.0)).toBe("heavy");
    expect(precipBand("snow", 4)).toBe("heavy");
  });
  it("rain: 0.1 and 0.25 are the edges", () => {
    expect(precipBand("rain", 0.09)).toBe("light");
    expect(precipBand("rain", 0.1)).toBe("moderate");
    expect(precipBand("rain", 0.24)).toBe("moderate");
    expect(precipBand("rain", 0.25)).toBe("heavy");
  });
});

describe("precipKind", () => {
  it("knows which rate belongs to which sky", () => {
    expect(precipKind("snow_heavy")).toBe("snow");
    expect(precipKind("snow_light")).toBe("snow");
    expect(precipKind("rain")).toBe("rain");
    expect(precipKind("freezing_rain")).toBe("rain");
    expect(precipKind("drizzle")).toBe("rain");
    expect(precipKind("thunderstorm")).toBe("rain");
    expect(precipKind("fog")).toBeNull();
    expect(precipKind("clear")).toBeNull();
  });
});

describe("softenedCondition", () => {
  it("brings 'Heavy snow' down to the intensity the measured rate has", () => {
    expect(softenedCondition("snow_heavy", { snow_in_hr: 0.1 })).toBe("snow_light");
    expect(softenedCondition("snow_heavy", { snow_in_hr: 0.7 })).toBe("snow");
    expect(softenedCondition("snow_heavy", { snow_in_hr: 1.4 })).toBe("snow_heavy");
  });
  it("also lifts a label that is milder than the rate (a light-snow label at High risk)", () => {
    expect(softenedCondition("snow_light", { snow_in_hr: 1.5 })).toBe("snow_heavy");
    expect(softenedCondition("rain_light", { rain_in_hr: 0.3 })).toBe("rain_heavy");
  });
  it("leaves the sky alone without a rate, or when the label has no intensity", () => {
    expect(softenedCondition("snow_heavy", {})).toBe("snow_heavy");
    expect(softenedCondition("freezing_rain", { rain_in_hr: 0.01 })).toBe("freezing_rain");
    expect(softenedCondition("thunderstorm", { rain_in_hr: 0.01 })).toBe("thunderstorm");
    expect(softenedCondition("fog", { snow_in_hr: 3 })).toBe("fog");
  });
  it("uses the rate of its own kind: rain does not soften snow", () => {
    expect(softenedCondition("snow_heavy", { snow_in_hr: 2, rain_in_hr: 0 })).toBe("snow_heavy");
  });
});

describe("precipRate", () => {
  it("is the rate of the sky's kind, only when it shows as more than 0.00", () => {
    expect(precipRate("snow", { snow_in_hr: 0.12, rain_in_hr: 0.5 })).toBe(0.12);
    expect(precipRate("rain", { rain_in_hr: 0.004 })).toBeNull();
    expect(precipRate("snow", {})).toBeNull();
  });
});

describe("precipLabel", () => {
  it("writes the measured rate after the label", () => {
    expect(plain(precipLabel("snow_heavy", { snow_in_hr: 1.25 }))).toBe("Heavy snow (1.25 in/hr)");
  });
  it("softens the label and keeps the number", () => {
    expect(plain(precipLabel("snow_heavy", { snow_in_hr: 0.1 }))).toBe("Light snow (0.10 in/hr)");
  });
  it("gives the rate in mm/h in metric", () => {
    withUnits("metric", () => expect(plain(precipLabel("snow_heavy", { snow_in_hr: 1.25 }))).toBe("Heavy snow (31.8 mm/h)"));
  });
  it("drops the number when it would read 0.00 and writes nothing for a dry sky", () => {
    expect(precipLabel("snow_heavy", { snow_in_hr: 0.001 })).toBe("Light snow");
    expect(precipLabel("fog", { snow_in_hr: 2 })).toBe("Fog");
    expect(precipLabel("snow_heavy", {})).toBe("Heavy snow");
  });
  it("is written in the other languages", () => {
    withLocale("es", () => expect(plain(precipLabel("snow_heavy", { snow_in_hr: 0.1 }))).toBe("Nieve ligera (0,10 in/hr)"));
    withLocale("fr", () => expect(plain(precipLabel("snow_heavy", { snow_in_hr: 1.25 }))).toContain("Neige forte ("));
  });
});
