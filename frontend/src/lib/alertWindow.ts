/**
 * When an NWS alert is in force, in words that cannot be misread: `until Fri 10:00 PM PST`. The weekday appears
 * when the time falls on another calendar day than the departure (on the alert's own clock), so an alert that
 * ends "at 10:00 PM" the day after a late departure does not read as already over. `from …` appears when the
 * alert starts after the truck leaves. Pure: the exports keep the ISO times and never come through here.
 */
import type { NwsAlert } from "../api/types";
import { t } from "../i18n";
import { formatClockOnly, formatClockTime, formatDateTime, formatTableEta, parseIso, zoneAbbr } from "./time";
import { DAY_MS, isValidZone, utcToLocalString } from "./zoneMath";

type Window = Pick<NwsAlert, "ends_utc" | "eta_from_utc" | "tz"> & { starts_utc?: string | null };

/** Past this many calendar days from the departure a weekday name would be ambiguous: say the date. */
const WEEKDAY_LIMIT_DAYS = 5;

const dayOf = (ms: number, zone: string): number => {
  const [y = 0, m = 1, d = 1] = utcToLocalString(ms, zone).slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};

/** `until Fri 10:00 PM PST`, `from Fri 4:00 AM until Fri 10:00 PM PST`, `from …` alone, or null when the alert has no times. */
export function alertWindowText(alert: Window, fallbackZone: string, departureUtc?: string): string | null {
  const ends = alert.ends_utc ? parseIso(alert.ends_utc) : NaN;
  const starts = alert.starts_utc ? parseIso(alert.starts_utc) : NaN;
  const departure = departureUtc ? parseIso(departureUtc) : NaN;
  const meets = parseIso(alert.eta_from_utc);
  const zone = alert.tz && isValidZone(alert.tz) ? alert.tz : fallbackZone;
  // The day the times are compared with: the departure, or (an old saved plan without one) when the truck meets the alert.
  const reference = Number.isFinite(departure) ? departure : meets;
  const away = (ms: number): number => (Number.isFinite(reference) ? dayOf(ms, zone) - dayOf(reference, zone) : 0);
  const showsFrom = Number.isFinite(starts) && Number.isFinite(departure) && starts > departure;
  const abbrOf = (ms: number): string => zoneAbbr(ms, zone);

  const when = (ms: number, withZone: boolean, headerAbbr: string): string => {
    const days = away(ms);
    if (days === 0) return withZone ? formatClockTime(ms, zone) : formatClockOnly(ms, zone);
    if (Math.abs(days) > WEEKDAY_LIMIT_DAYS) return formatDateTime(ms, zone);
    return formatTableEta(ms, zone, withZone ? "" : headerAbbr);
  };

  if (Number.isFinite(ends)) {
    const until = when(ends, true, "");
    if (!showsFrom) return t("nws.until", { when: until });
    return t("nws.fromUntil", { from: when(starts, false, abbrOf(ends)), until });
  }
  return showsFrom ? t("nws.from", { when: when(starts, true, "") }) : null;
}
