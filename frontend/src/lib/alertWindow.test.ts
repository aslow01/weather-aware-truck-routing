import { describe, expect, it } from "vitest";
import { withLocale } from "../i18n/testLocales";
import { alertWindowText } from "./alertWindow";

interface Alert { starts_utc: string | null; ends_utc: string | null; eta_from_utc: string; tz: string | null }
const base: Alert = { starts_utc: null, ends_utc: null, eta_from_utc: "2026-12-11T08:00:00Z", tz: "America/Los_Angeles" };
const text = (patch: Partial<Alert>, departure: string | undefined, zone = "America/Los_Angeles") => alertWindowText({ ...base, ...patch }, zone, departure);

describe("alertWindowText", () => {
  it("writes only the clock when the alert ends the day the truck leaves", () => {
    // Departure Thu 5:00 PM PST, ends Thu 10:00 PM PST.
    expect(text({ ends_utc: "2026-12-11T06:00:00Z" }, "2026-12-11T01:00:00Z")).toBe("until 10:00 PM PST");
  });

  it("adds the weekday when it ends on another day than the departure (the case that read as expired)", () => {
    // Departure Thu 11:15 PM PST; the alert ends Fri 10:00 PM PST.
    expect(text({ ends_utc: "2026-12-12T06:00:00Z" }, "2026-12-11T07:15:00Z")).toBe("until Fri 10:00 PM PST");
  });

  it("compares days on the alert's own clock, not in UTC", () => {
    // Same UTC day (Dec 11), but Thu 11:30 PM and Fri 1:00 AM in Pacific time.
    expect(text({ ends_utc: "2026-12-11T09:00:00Z" }, "2026-12-11T07:30:00Z")).toBe("until Fri 1:00 AM PST");
    // Different UTC days, same Pacific day: Thu 3:30 PM and Thu 10:30 PM.
    expect(text({ ends_utc: "2026-12-11T06:30:00Z" }, "2026-12-10T23:30:00Z")).toBe("until 10:30 PM PST");
  });

  it("uses the alert's zone, then the fallback when it is missing or invalid", () => {
    const eastern = { ends_utc: "2026-12-12T03:00:00Z", tz: "America/New_York" }; // Fri 10:00 PM EST
    expect(text(eastern, "2026-12-11T05:00:00Z", "America/Denver")).toBe("until 10:00 PM EST"); // departure Fri 12:00 AM EST: same day
    expect(text({ ends_utc: "2026-12-12T03:00:00Z", tz: null }, "2026-12-11T05:00:00Z", "America/Chicago")).toBe("until Fri 9:00 PM CST");
    expect(text({ ends_utc: "2026-12-12T03:00:00Z", tz: "Not/AZone" }, "2026-12-11T05:00:00Z", "America/Chicago")).toBe("until Fri 9:00 PM CST");
  });

  it("reads right across the clocks going forward (March)", () => {
    // Departure Sat 11:00 PM MST; ends Sun 6:00 AM MDT (the clocks jumped at 2 AM).
    expect(text({ ends_utc: "2026-03-08T12:00:00Z", tz: "America/Denver" }, "2026-03-08T06:00:00Z")).toBe("until Sun 6:00 AM MDT");
  });

  it("reads right across the clocks going back (November): same calendar day, other abbreviation", () => {
    // Departure Sun 12:30 AM MDT; the alert ends Sun 1:30 AM MST (the hour repeated).
    expect(text({ ends_utc: "2026-11-01T08:30:00Z", tz: "America/Denver" }, "2026-11-01T06:30:00Z")).toBe("until 1:30 AM MST");
  });

  it("says when it starts if that is after the departure, with the zone said once", () => {
    // Departure Thu 5:00 PM; starts Fri 4:00 AM, ends Fri 10:00 PM.
    expect(text({ starts_utc: "2026-12-11T12:00:00Z", ends_utc: "2026-12-12T06:00:00Z" }, "2026-12-11T01:00:00Z")).toBe("from Fri 4:00 AM until Fri 10:00 PM PST");
    // Starts the same evening: only the clock.
    expect(text({ starts_utc: "2026-12-11T04:00:00Z", ends_utc: "2026-12-11T07:30:00Z" }, "2026-12-11T01:00:00Z")).toBe("from 8:00 PM until 11:30 PM PST");
  });

  it("says only the start when there is no end", () => {
    expect(text({ starts_utc: "2026-12-11T12:00:00Z" }, "2026-12-11T01:00:00Z")).toBe("from Fri 4:00 AM PST");
  });

  it("says nothing about the start when the alert is already in force at the departure", () => {
    expect(text({ starts_utc: "2026-12-10T12:00:00Z", ends_utc: "2026-12-11T06:00:00Z" }, "2026-12-11T01:00:00Z")).toBe("until 10:00 PM PST");
  });

  it("with no departure it compares with the time the truck meets the alert", () => {
    expect(text({ ends_utc: "2026-12-11T20:00:00Z" }, undefined)).toBe("until 12:00 PM PST");
    expect(text({ ends_utc: "2026-12-12T20:00:00Z" }, undefined)).toBe("until Sat 12:00 PM PST");
  });

  it("gives a date, not a weekday, when it is a week away (a weekday would be ambiguous)", () => {
    expect(text({ ends_utc: "2026-12-19T20:00:00Z" }, "2026-12-11T01:00:00Z")).toBe("until Sat, Dec 19, 12:00 PM PST");
  });

  it("is null without a usable end or start", () => {
    expect(text({}, "2026-12-11T01:00:00Z")).toBeNull();
    expect(text({ ends_utc: "nonsense" }, "2026-12-11T01:00:00Z")).toBeNull();
  });

  it("is written in the other languages", () => {
    const alert = { ends_utc: "2026-12-12T06:00:00Z", starts_utc: "2026-12-11T12:00:00Z" };
    withLocale("es", () => expect(text(alert, "2026-12-11T01:00:00Z")).toMatch(/^desde .+ hasta .+ PST$/));
    withLocale("fr", () => expect(text(alert, "2026-12-11T01:00:00Z")).toMatch(/^de .+ à .+ PST$/));
    withLocale("pt", () => expect(text(alert, "2026-12-11T01:00:00Z")).toMatch(/^de .+ até .+ PST$/));
    withLocale("es", () => expect(text({ ends_utc: alert.ends_utc }, "2026-12-11T07:15:00Z")).toMatch(/^hasta vie.* 22:00 PST$/));
  });
});
