import { describe, expect, it } from "vitest";
import type { NwsAlert, RouteAdvisory } from "../api/types";
import { withLocale } from "../i18n/testLocales";
import { withUnits } from "./units";
import { advisoryChipText, advisoryCsvCell, advisoryDetail, chipsAtMile, chipsInSpan, nwsChipText, nwsGloss, routeChips, untilText, visibleChips } from "./advisories";
import { samplePlan } from "./testPlan";

const plain = (s: string) => s.replaceAll("\u00A0", " ");

const ice: RouteAdvisory = { code: "ice_possible", from_mi: 337.5, to_mi: 518.7, eta_from_utc: "2026-12-10T22:07:00Z", eta_to_utc: "2026-12-11T01:29:00Z", params: { temp_f: 22 } };
const gusts = (light: boolean): RouteAdvisory => ({ code: "high_gusts", from_mi: 104.5, to_mi: 262.5, eta_from_utc: "2026-12-10T18:06:00Z", eta_to_utc: "2026-12-10T20:30:00Z", params: { gust_mph: 76, weight_lb: light ? 20000 : 35000, light_load: light } });

const nws = (patch: Partial<NwsAlert> = {}): NwsAlert => ({
  id: "a1",
  event: "High Wind Warning",
  category: "wind",
  severity: "Severe",
  headline: "High Wind Warning issued December 10 at 1:34PM MST until December 11 at 8:00AM MST by NWS Cheyenne WY",
  area: "Central Laramie Range",
  sender: "NWS Cheyenne WY",
  from_mi: 95,
  to_mi: 130,
  eta_from_utc: "2026-12-10T18:41:00Z",
  eta_to_utc: "2026-12-10T21:02:00Z",
  starts_utc: "2026-12-10T20:34:00Z",
  ends_utc: "2026-12-11T15:00:00Z",
  tz: "America/Denver",
  url: "https://forecast.weather.gov/wwamap/wwatxtget.php?cwa=CYS&wwa=High%20Wind%20Warning",
  ...patch,
});

describe("the app's own advisories", () => {
  it("writes the chips with the stretch they cover", () => {
    expect(advisoryChipText(ice)).toBe("Ice possible · mile 338–519");
    expect(plain(advisoryChipText(gusts(false)))).toBe("Gusts 76 mph · mile 105–263");
  });
  it("writes the three newer advisories: visibility, snow on a pass and a road that is not an Interstate", () => {
    const at = { from_mi: 50, to_mi: 56, eta_from_utc: "2026-12-10T22:07:00Z", eta_to_utc: "2026-12-10T22:30:00Z" };
    const vis: RouteAdvisory = { code: "low_visibility", ...at, params: { visibility_mi: 0.4 } };
    const snow: RouteAdvisory = { code: "snow_on_pass", ...at, params: { name: "Snoqualmie Pass", elevation_ft: 3022 } };
    const road: RouteAdvisory = { code: "non_interstate", ...at, params: { road: "US 287", miles: 46 } };
    expect(advisoryChipText(vis)).toBe("Low visibility · mile 50–56");
    expect(plain(advisoryDetail(vis))).toContain("0.4 mi");
    expect(advisoryChipText(snow)).toBe("Snow at Snoqualmie Pass · mile 50–56");
    expect(plain(advisoryDetail(snow))).toContain("3,022 ft");
    expect(advisoryChipText({ ...snow, params: { name: null, elevation_ft: null } })).toBe("Snow at a high point · mile 50–56");
    expect(advisoryChipText(road)).toBe("US 287 · mile 50–56 · not an Interstate");
    expect(plain(advisoryDetail(road))).toContain("46.0 mi");
    expect(routeChips({ advisories: [vis, snow, road] }, "America/Denver").map((c) => c.kind)).toEqual(["snow", "road", "visibility"]);
  });
  it("the made-up alerts of the demo storm do not say NWS", () => {
    const demo = { ...nws(), sender: "Demo" };
    expect(nwsChipText(demo, "America/Denver")).toMatch(/^Demo High Wind Warning · mile 95–130/);
    expect(nwsGloss("wind")).toContain("National Weather Service");
    expect(routeChips({ nws_alerts: [demo] }, "America/Denver")[0]?.detail).toContain("Made-up alert");
    expect(nwsChipText(nws(), "America/Denver")).toMatch(/^NWS High Wind Warning/);
  });
  it("words the gusts by the trailer: light or empty is pushed first", () => {
    expect(plain(advisoryDetail(gusts(true)))).toContain("light or empty trailer");
    expect(plain(advisoryDetail(gusts(false)))).toContain("crosswinds");
    expect(plain(advisoryDetail(gusts(false)))).not.toContain("light or empty");
  });
  it("converts the gust speed in metric", () => {
    withUnits("metric", () => expect(plain(advisoryChipText(gusts(false)))).toContain("122 km/h"));
  });
  it("says the coldest temperature of an ice advisory, or nothing when it is not known", () => {
    expect(advisoryDetail(ice)).toContain("22°F");
    expect(advisoryDetail({ ...ice, params: { temp_f: null } })).not.toContain("°");
  });
});

describe("NWS chips", () => {
  it("keeps the official English event name and writes the end on the alert's own clock", () => {
    expect(nwsChipText(nws(), "America/Chicago")).toBe("NWS High Wind Warning · mile 95–130 · until Fri 8:00 AM MST");
  });
  it("names the weekday when the alert ends on another day than the departure, and says when it starts if later", () => {
    const winter = nws({ event: "Winter Weather Advisory", tz: "America/Los_Angeles", from_mi: 39, to_mi: 73, eta_from_utc: "2026-12-11T09:00:00Z", starts_utc: "2026-12-11T08:00:00Z", ends_utc: "2026-12-12T06:00:00Z" });
    expect(nwsChipText(winter, "America/Los_Angeles", "2026-12-11T07:15:00Z")).toBe("NWS Winter Weather Advisory · mile 39–73 · from Fri 12:00 AM until Fri 10:00 PM PST");
    const chip = routeChips({ nws_alerts: [{ ...winter, starts_utc: null }], departure_utc: "2026-12-11T07:15:00Z" }, "America/Los_Angeles")[0];
    expect(chip?.text).toBe("NWS Winter Weather Advisory · mile 39–73 · until Fri 10:00 PM PST");
  });
  it("drops the clock part of an alert with no end", () => {
    expect(nwsChipText(nws({ ends_utc: null }), "America/Denver")).toBe("NWS High Wind Warning · mile 95–130");
  });
  it("writes only the time when the alert ends the day the truck meets it", () => {
    expect(untilText(nws({ ends_utc: "2026-12-10T23:00:00Z" }), "America/Denver")).toBe("until 4:00 PM MST");
  });
  it("falls back to the plan's zone when the alert names none, or a bad one", () => {
    expect(untilText(nws({ tz: null, ends_utc: "2026-12-10T23:00:00Z" }), "America/Chicago")).toBe("until 5:00 PM CST");
    expect(untilText(nws({ tz: "Not/AZone", ends_utc: "2026-12-10T23:00:00Z" }), "America/Chicago")).toBe("until 5:00 PM CST");
  });
  it("translates the words around the event, never the event", () => {
    withLocale("es", () => {
      expect(nwsChipText(nws({ ends_utc: null }), "America/Denver")).toBe("NWS High Wind Warning · milla 95–130");
      expect(nwsGloss("wind")).toContain("viento");
    });
  });
  it("labels the official English text of an alert when the page is not in English, and only then", () => {
    const headline = nws().headline;
    const detail = () => routeChips({ nws_alerts: [nws()] }, "America/Denver")[0]?.detail ?? "";
    expect(detail()).toBe(`${nwsGloss("wind")}. ${headline}`);
    expect(detail()).not.toContain("Original NWS text");
    withLocale("es", () => expect(detail()).toBe(`${nwsGloss("wind")}. Texto original del NWS (en inglés): ${headline}`));
    withLocale("fr", () => expect(detail()).toContain("Texte original du NWS (en anglais)\u00A0: "));
    withLocale("pt", () => expect(detail()).toContain("Texto original do NWS (em inglês): "));
  });
  it("falls back to a general gloss for a category the page does not know", () => {
    expect(nwsGloss("tsunami" as NwsAlert["category"])).toContain("storm");
  });
});

describe("routeChips", () => {
  const route = { advisories: [gusts(false), ice], nws_alerts: [nws({ severity: "Minor", id: "m" }), nws({ severity: "Extreme", id: "x", from_mi: 200, to_mi: 210 })] };
  const chips = routeChips(route, "America/Denver");

  it("puts the NWS first (most severe first), then the app's own by position", () => {
    expect(chips.map((c) => c.id.split("-")[0])).toEqual(["nws", "nws", "high_gusts", "ice_possible"]);
    expect(chips[0]?.id).toContain("x");
  });
  it("finds the chips that reach a mile and a stretch", () => {
    expect(chipsAtMile(chips, 120).map((c) => c.kind).sort()).toEqual(["gusts", "nws"]);
    expect(chipsAtMile(chips, 400).map((c) => c.kind)).toEqual(["ice"]);
    expect(chipsInSpan(chips, 500, 550).map((c) => c.kind)).toEqual(["ice"]);
    expect(chipsInSpan(chips, 0, 10)).toEqual([]);
  });
  it("is empty for a route with nothing, and for one saved before alerts existed", () => {
    expect(routeChips({ advisories: [], nws_alerts: [] }, "UTC")).toEqual([]);
    expect(routeChips({}, "UTC")).toEqual([]);
  });
  it("makes the CSV cell of a mile: every advisory that covers it, `;` separated", () => {
    const cell = advisoryCsvCell(chips, 120);
    expect(cell.split("; ")).toHaveLength(2);
    expect(cell).toContain("NWS High Wind Warning");
    expect(advisoryCsvCell(chips, 700)).toBe("");
  });
  it("reads the fixture plan's advisories", () => {
    const plan = samplePlan();
    const all = plan.routes.flatMap((r) => routeChips(r, plan.request.tz));
    expect(all.some((c) => c.kind === "nws")).toBe(true);
    expect(all.some((c) => c.kind === "ice" || c.kind === "gusts")).toBe(true);
  });
});

describe("visibleChips", () => {
  const snow: RouteAdvisory = { code: "snow_on_pass", from_mi: 300, to_mi: 310, eta_from_utc: "2026-12-10T22:07:00Z", eta_to_utc: "2026-12-10T23:00:00Z", params: { name: "Snoqualmie Pass", elevation_ft: 3022 } };
  const alerts = ["a", "b", "c", "d", "e"].map((id, i) => nws({ id, from_mi: 10 + i * 20, to_mi: 20 + i * 20 }));
  const chips = routeChips({ nws_alerts: alerts, advisories: [ice, gusts(false), snow] }, "America/Denver");

  it("keeps the first ones in order when the pass advisory is among them or there is none", () => {
    expect(visibleChips(chips, 8)).toHaveLength(8);
    const noSnow = routeChips({ nws_alerts: alerts, advisories: [ice] }, "America/Denver");
    expect(visibleChips(noSnow, 4)).toEqual(noSnow.slice(0, 4));
    expect(visibleChips(noSnow, 10)).toEqual(noSnow);
  });
  it("brings the snow-on-pass chip into a short list instead of hiding it behind +N", () => {
    const shown = visibleChips(chips, 4);
    expect(shown).toHaveLength(4);
    expect(shown.some((c) => c.kind === "snow")).toBe(true);
    expect(shown.map((c) => c.id)).toEqual(chips.filter((c) => shown.includes(c)).map((c) => c.id)); // still in the original order
    expect(visibleChips(chips, 2).filter((c) => c.kind === "snow")).toHaveLength(1);
  });
  it("shows everything when there is no limit", () => {
    expect(visibleChips(chips)).toEqual(chips);
  });
});
