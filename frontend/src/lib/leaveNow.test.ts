import { describe, expect, it } from "vitest";
import { canShift, leaveNowValue, onUtcClock, roundUpFiveMin, shiftedDeparture } from "./leaveNow";

const ms = (iso: string) => Date.parse(iso);

describe("roundUpFiveMin", () => {
  it("rounds up to the next 5 minutes and keeps an exact multiple", () => {
    expect(roundUpFiveMin(ms("2026-12-10T15:01:00Z"))).toBe(ms("2026-12-10T15:05:00Z"));
    expect(roundUpFiveMin(ms("2026-12-10T15:05:00Z"))).toBe(ms("2026-12-10T15:05:00Z"));
    expect(roundUpFiveMin(ms("2026-12-10T15:05:01Z"))).toBe(ms("2026-12-10T15:10:00Z"));
    expect(roundUpFiveMin(ms("2026-12-10T15:59:59Z"))).toBe(ms("2026-12-10T16:00:00Z"));
  });
});

describe("leaveNowValue", () => {
  const now = ms("2026-12-10T15:01:30Z");
  it("writes the rounded instant on the chosen zone's clock", () => {
    expect(leaveNowValue(now, "America/Denver")).toEqual({ departure: "2026-12-10T08:05", zone: "America/Denver" });
    expect(leaveNowValue(now, "America/New_York")).toEqual({ departure: "2026-12-10T10:05", zone: "America/New_York" });
  });
  it("uses UTC while the zone is automatic: the instant is the same, the page then reads it on the origin's clock", () => {
    expect(leaveNowValue(now, "")).toEqual({ departure: "2026-12-10T15:05", zone: "UTC" });
    expect(leaveNowValue(now, null)).toEqual({ departure: "2026-12-10T15:05", zone: "UTC" });
  });
  it("rolls the date over at midnight", () => {
    expect(leaveNowValue(ms("2026-12-11T06:58:00Z"), "America/Denver")).toEqual({ departure: "2026-12-10T23:59".replace("23:59", "00:00").replace("12-10", "12-11"), zone: "America/Denver" });
  });
});

describe("onUtcClock", () => {
  it("writes a departure that was read on the browser's clock as the same instant in UTC", () => {
    expect(onUtcClock("2026-12-10T12:00", "America/Buenos_Aires")).toEqual({ departure: "2026-12-10T15:00", zone: "UTC" });
    expect(onUtcClock("2026-12-10T12:00", "America/Denver")).toEqual({ departure: "2026-12-10T19:00", zone: "UTC" });
  });
  it("takes the departure as UTC when the browser's zone is unknown", () => {
    expect(onUtcClock("2026-12-10T12:00", null)).toEqual({ departure: "2026-12-10T12:00", zone: "UTC" });
  });
  it("gives nothing for a time that does not exist", () => {
    expect(onUtcClock("2026-02-30T12:00", "America/Denver")).toBeNull();
  });
});

describe("shiftedDeparture", () => {
  it("moves the instant and writes it again, so a daylight-saving change cannot skew it", () => {
    // US clocks spring forward on 2027-03-14 at 2:00 local: 01:00 MST + 2 h is 04:00 MDT in wall time.
    expect(shiftedDeparture(ms("2027-03-14T08:00:00Z"), 2, "America/Denver")).toBe("2027-03-14T04:00");
    expect(shiftedDeparture(ms("2026-12-10T15:00:00Z"), 6, "America/Denver")).toBe("2026-12-10T14:00");
  });
});

describe("canShift", () => {
  it("allows a shift that stays inside the server's 5-day window, and no more", () => {
    const now = ms("2026-12-10T15:00:00Z");
    expect(canShift(now + 4 * 86_400_000, 6, now)).toBe(true);
    expect(canShift(now + 5 * 86_400_000 - 3 * 3_600_000, 2, now)).toBe(true);
    expect(canShift(now + 5 * 86_400_000 - 3_600_000, 2, now)).toBe(false);
    expect(canShift(now + 5 * 86_400_000, 6, now)).toBe(false);
  });
});
