/** Departure helpers: "Leave now", "+2 h / +6 h", the far-departure note. Pure. */
import { DAY_MS, HOUR_MS, localToUtcMs, utcToLocalString } from "./zoneMath";

const FIVE_MIN_MS = 5 * 60_000;

/** `nowMs` rounded UP to the next 5 minutes (an exact multiple stays). */
export function roundUpFiveMin(nowMs: number): number {
  return Math.ceil(nowMs / FIVE_MIN_MS) * FIVE_MIN_MS;
}

/**
 * The departure field's value for "Leave now" in `zone`. Without a zone (automatic: the origin's own, not known until the
 * server answers) it is written in UTC: the instant is the same, and the page then reads the plan on the origin's clock.
 */
export function leaveNowValue(nowMs: number, zone: string | null): { departure: string; zone: string } {
  const z = zone && zone.length > 0 ? zone : "UTC";
  return { departure: utcToLocalString(roundUpFiveMin(nowMs), z), zone: z };
}

/**
 * A departure the person never touched (the default, "the next full hour" on the browser's clock) as the instant it stands for,
 * written in UTC. It is sent with that stand-in zone, never with the browser's: the zone field says "automatic", so a time the
 * person typed is read on the origin's clock, and only this default (an instant, not a wall time) travels with an offset.
 */
export function onUtcClock(departure: string, fromZone: string | null): { departure: string; zone: "UTC" } | null {
  const ms = localToUtcMs(departure, fromZone && fromZone.length > 0 ? fromZone : "UTC");
  return ms === null ? null : { departure: utcToLocalString(ms, "UTC"), zone: "UTC" };
}

/** The departure written in `zone`, `hours` later (DST-safe: it moves the instant, then writes it again). */
export function shiftedDeparture(departureUtcMs: number, hours: number, zone: string): string {
  return utcToLocalString(departureUtcMs + hours * HOUR_MS, zone);
}

/** Furthest departure the server accepts (5 days). A shift past it is not offered. */
export function canShift(departureUtcMs: number, hours: number, nowMs: number): boolean {
  return departureUtcMs + hours * HOUR_MS <= nowMs + 5 * DAY_MS - 60_000;
}
