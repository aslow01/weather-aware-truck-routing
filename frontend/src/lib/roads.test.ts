import { describe, expect, it } from "vitest";
import { withLocale } from "../i18n/testLocales";
import { withUnits } from "./units";
import { crossedStates, highPointAt, passLine, passTitle } from "./roads";

const state = (code: string, url = `https://${code.toLowerCase()}511.example.gov`) => ({ code, name: code, from_mi: 0, to_mi: 1, road_info_url: url });

describe("crossedStates", () => {
  it("lists each state once, in the order the routes meet them", () => {
    const out = crossedStates([{ states: [state("CO"), state("WY")] }, { states: [state("WY"), state("UT")] }, {}]);
    expect(out.map((s) => s.code)).toEqual(["CO", "WY", "UT"]);
  });
  it("drops a link that is not https (the server's table is trusted, but a link is never built from anything else)", () => {
    expect(crossedStates([{ states: [state("CO", "javascript:alert(1)"), state("WY", "http://x.example"), state("UT")] }]).map((s) => s.code)).toEqual(["UT"]);
  });
});

describe("pass names", () => {
  it("writes name and elevation, or a plain high point", () => {
    expect(passTitle({ name: "Snoqualmie Pass", elevation_ft: 3022 })).toBe("Snoqualmie Pass · 3,022\u00A0ft");
    expect(passTitle({ name: null, elevation_ft: 3022 })).toBe("High point · 3,022\u00A0ft");
  });
  it("adds the freezing level when the forecast gave one", () => {
    expect(passLine({ name: "Snoqualmie Pass", elevation_ft: 3022 }, 2300)).toBe("Snoqualmie Pass · 3,022\u00A0ft · freezing level 2,300\u00A0ft");
    expect(passLine({ name: null, elevation_ft: 3022 }, null)).toBe("High point · 3,022\u00A0ft");
    // A freezing level above the road next to a temperature of 32 °F or less contradicts itself: it is left out.
    expect(passLine({ name: "Soldier Summit", elevation_ft: 7477 }, 7600, 20)).toBe("Soldier Summit · 7,477\u00A0ft");
    expect(passLine({ name: "Soldier Summit", elevation_ft: 7477 }, 7600, 40)).toContain("freezing level 7,600");
    expect(passLine({ name: "Soldier Summit", elevation_ft: 7477 }, 5000, 20)).toContain("freezing level 5,000");
  });
  it("converts the heights in metric and writes the words in the language", () => {
    withUnits("metric", () => expect(passTitle({ name: null, elevation_ft: 3022 })).toBe("High point · 921\u00A0m"));
    withLocale("es", () => expect(passTitle({ name: null, elevation_ft: 3022 })).toBe("Punto alto · 3022\u00A0ft"));
  });
  it("finds the high point of a checkpoint", () => {
    const route = { high_points: [{ name: null, elevation_ft: 1, relief_ft: 1, checkpoint_index: 4, mile: 100, lat: 0, lon: 0 }] };
    expect(highPointAt(route, 4)?.mile).toBe(100);
    expect(highPointAt(route, 5)).toBeNull();
    expect(highPointAt({}, 5)).toBeNull();
  });
});
