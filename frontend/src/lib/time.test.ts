import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatSlotRange,
  formatSliderLabel,
  formatTableEta,
  formatClockTime,
  localToUtcMs,
  makeClock,
  makeOffsetClock,
  nextFullHour,
  zoneOptions,
} from "./time";

const t = (iso: string) => Date.parse(iso);

describe("formatDateTime", () => {
  it("formats in the trip zone with the right abbreviation", () => {
    expect(formatDateTime(t("2026-12-10T23:00:00Z"), "America/Denver")).toBe("Thu, Dec 10, 4:00 PM MST");
    expect(formatDateTime(t("2026-12-11T01:41:30Z"), "America/Denver")).toBe("Thu, Dec 10, 6:42 PM MST");
    expect(formatDateTime(t("2027-03-14T08:00:00Z"), "America/Denver")).toBe("Sun, Mar 14, 1:00 AM MST");
    expect(formatDateTime(t("2027-03-14T09:00:00Z"), "America/Denver")).toBe("Sun, Mar 14, 3:00 AM MDT");
    expect(formatDateTime(t("2026-11-01T07:30:00Z"), "America/Denver")).toBe("Sun, Nov 1, 1:30 AM MDT");
    expect(formatDateTime(t("2026-11-01T08:30:00Z"), "America/Denver")).toBe("Sun, Nov 1, 1:30 AM MST");
  });
});

describe("other zones", () => {
  const at = t("2026-12-10T23:00:00Z");
  it("uses what Intl gives, never invented abbreviations", () => {
    expect(formatClockTime(at, "America/St_Johns")).toBe("7:30 PM GMT-3:30");
    expect(formatClockTime(at, "America/Halifax")).toBe("7:00 PM AST");
    expect(formatClockTime(at, "America/Regina")).toBe("5:00 PM CST");
    expect(formatClockTime(at, "America/Phoenix")).toBe("4:00 PM MST");
    expect(formatClockTime(at, "UTC")).toBe("11:00 PM UTC");
  });
  it("shows a Chicago ETA in the trip zone, never CST", () => {
    expect(formatDateTime(t("2026-12-11T00:00:00Z"), "America/Denver")).toBe("Thu, Dec 10, 5:00 PM MST");
  });
});

describe("slider label", () => {
  it("counts hours from the start slot", () => {
    expect(formatSliderLabel(t("2026-12-10T23:00:00Z"), 0, "America/Denver")).toBe("+0 h after departure · Thu, Dec 10, 4:00 PM MST");
    expect(formatSliderLabel(t("2026-12-10T23:00:00Z"), 12, "America/Denver")).toBe("+12 h after departure · Fri, Dec 11, 4:00 AM MST");
    expect(formatSliderLabel(t("2027-03-14T07:00:00Z"), 3, "America/Denver")).toBe("+3 h after departure · Sun, Mar 14, 4:00 AM MDT");
  });
});

describe("slot range", () => {
  it("shows the forecast hour as a range", () => {
    expect(formatSlotRange(t("2026-12-11T01:00:00Z"), t("2026-12-11T01:42:00Z"), "America/Denver")).toBe("6:00–7:00 PM MST");
  });
  it("keeps both periods when the range crosses noon and adds the date when the day differs", () => {
    expect(formatSlotRange(t("2026-12-10T18:00:00Z"), t("2026-12-10T18:30:00Z"), "America/Denver")).toBe("11:00 AM–12:00 PM MST");
    expect(formatSlotRange(t("2026-12-11T06:00:00Z"), t("2026-12-11T07:10:00Z"), "America/Denver")).toBe("Thu, Dec 10, 11:00 PM–12:00 AM MST");
  });
});

describe("table ETA", () => {
  it("drops the abbreviation when it equals the header's", () => {
    expect(formatTableEta(t("2026-12-11T01:42:00Z"), "America/Denver", "MST")).toBe("Thu 6:42 PM");
    expect(formatTableEta(t("2027-03-14T09:00:00Z"), "America/Denver", "MST")).toBe("Sun 3:00 AM MDT");
  });
});

describe("nextFullHour", () => {
  it("is strictly after now", () => {
    expect(nextFullHour(t("2026-12-10T15:00:00Z"), "America/Denver")).toBe("2026-12-10T09:00");
    expect(nextFullHour(t("2026-12-10T15:00:01Z"), "America/Denver")).toBe("2026-12-10T09:00");
    expect(nextFullHour(t("2026-12-10T14:59:59Z"), "America/Denver")).toBe("2026-12-10T08:00");
    expect(nextFullHour(t("2026-12-10T15:00:00Z"), "America/St_Johns")).toBe("2026-12-10T12:00");
  });
  it("lists the browser zone first when it is not already offered", () => {
    const list = zoneOptions("Europe/Madrid");
    expect(list[0]).toEqual({ value: "Europe/Madrid", label: "Your time zone (Europe/Madrid)" });
    const values = list.map((z) => z.value);
    expect(values).toEqual(expect.arrayContaining(["America/Halifax", "America/St_Johns", "America/Regina"]));
    expect(zoneOptions("America/Denver")[0]?.value).toBe("America/New_York");
  });
});

describe("localToUtcMs follows the server's DST rules (2.11)", () => {
  it("handles normal times, gaps and overlaps", () => {
    expect(new Date(localToUtcMs("2026-12-10T09:00", "America/Denver") ?? 0).toISOString()).toBe("2026-12-10T16:00:00.000Z");
    expect(new Date(localToUtcMs("2027-03-14T02:30", "America/Denver") ?? 0).toISOString()).toBe("2027-03-14T09:30:00.000Z");
    expect(new Date(localToUtcMs("2026-11-01T01:30", "America/Denver") ?? 0).toISOString()).toBe("2026-11-01T07:30:00.000Z");
    expect(localToUtcMs("2026-02-30T10:00", "America/Denver")).toBeNull();
    expect(localToUtcMs("2026-12-10T24:00", "America/Denver")).toBeNull();
  });
});

describe("client clock", () => {
  it("advances with performance.now in live mode and is frozen in fixture mode", () => {
    let perf = 1000;
    const live = makeClock("2026-12-10T15:00:00Z", "live", () => perf);
    const fixed = makeClock("2026-12-10T15:00:00Z", "fixture", () => perf);
    perf += 90_000;
    expect(live.now()).toBe(t("2026-12-10T15:01:30Z"));
    expect(fixed.now()).toBe(t("2026-12-10T15:00:00Z"));
  });

  it("the running clock is the server's time as an offset from the browser's: it moves with the system clock, also after a long pause", () => {
    let browser = Date.parse("2026-12-10T22:00:00Z"); // the browser says 22:00 while the recorded day says 15:00
    const running = makeOffsetClock("2026-12-10T15:00:00Z", () => browser);
    expect(running.now()).toBe(t("2026-12-10T15:00:00Z"));
    browser += 20 * 60_000; // a laptop asleep for 20 minutes
    expect(running.now()).toBe(t("2026-12-10T15:20:00Z"));
  });
});
