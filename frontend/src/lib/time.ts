import { type MessageKey, t } from "../i18n";
import { cached, getLocale } from "../i18n/locale";
import { HOUR_MS, isValidZone, roundToMinute } from "./zoneMath";

/**
 * Time helpers. Every time shown to the user is in the trip zone. English: 12-hour clock, en-US, built from Intl
 * parts (never from toLocaleString, whose spacing varies by ICU version). Other languages: their own names and a
 * 24-hour clock from Intl; the zone abbreviation (MST, CDT) is the US one in every language.
 */

export { DAY_MS, HOUR_MS, isLocalDateTimeFormat, isValidZone, localToUtcMs, nextFullHour, parseLocal, roundToMinute, utcToLocalString, zoneOffsetMin } from "./zoneMath";

export function parseIso(iso: string): number {
  return Date.parse(iso);
}

/** English keeps the US 12-hour clock; the other languages use their own 24-hour clock and word order. */
const isEnglish = (): boolean => getLocale() === "en";

function formatter(zone: string): Intl.DateTimeFormat {
  const options = {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
    timeZoneName: "short",
  } as const;
  return cached("zoned", options, () => new Intl.DateTimeFormat("en-US", options));
}

/** The zone abbreviations are the US ones (MST, CDT) in every language: that is how the trade names them. */
const dateOptions = (zone: string) => ({ timeZone: zone, weekday: "short", month: "short", day: "numeric" }) as const;
const clockOptions = (zone: string) => ({ timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) as const;

const localFormat = (options: Intl.DateTimeFormatOptions, ms: number): string =>
  cached("local", options, (tag) => new Intl.DateTimeFormat(tag, options)).format(new Date(ms));

export interface ZonedParts {
  weekday: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  period: string;
  abbr: string;
}

export function zonedParts(ms: number, zone: string): ZonedParts {
  const out: ZonedParts = { weekday: "", month: "", day: "", hour: "", minute: "", period: "", abbr: "" };
  for (const p of formatter(zone).formatToParts(new Date(ms))) {
    switch (p.type) {
      case "weekday": out.weekday = p.value; break;
      case "month": out.month = p.value; break;
      case "day": out.day = p.value; break;
      case "hour": out.hour = p.value; break;
      case "minute": out.minute = p.value; break;
      case "dayPeriod": out.period = p.value.toUpperCase(); break;
      case "timeZoneName": out.abbr = p.value; break;
      default: break;
    }
  }
  if (!isEnglish()) {
    // Same instant, written in the active language (weekday and month names); the abbreviation stays the US one.
    const options = dateOptions(zone);
    const own = cached("local", options, (tag) => new Intl.DateTimeFormat(tag, options));
    for (const p of own.formatToParts(new Date(ms))) {
      if (p.type === "weekday") out.weekday = p.value;
      else if (p.type === "month") out.month = p.value;
      else if (p.type === "day") out.day = p.value;
    }
  }
  return out;
}

export function zoneAbbr(ms: number, zone: string): string {
  return zonedParts(ms, zone).abbr;
}

/** `6:42 PM` in English, `18:42` in the other languages. */
function clockOf(ms: number, zone: string, p: ZonedParts): string {
  return isEnglish() ? `${p.hour}:${p.minute} ${p.period}` : localFormat(clockOptions(zone), ms);
}

/** `Thu, Dec 10` in English; `jue, 10 dic` and so on elsewhere. */
function dateOf(ms: number, zone: string, p: ZonedParts): string {
  return isEnglish() ? `${p.weekday}, ${p.month} ${p.day}` : localFormat(dateOptions(zone), ms);
}

/** `Thu, Dec 10, 6:42 PM MST` (the instant is rounded half-up to the minute first). */
export function formatDateTime(ms: number, zone: string): string {
  const r = roundToMinute(ms);
  const p = zonedParts(r, zone);
  return `${dateOf(r, zone, p)}, ${clockOf(r, zone, p)} ${p.abbr}`;
}

/** `6:42 PM` in English, `18:42` elsewhere: the clock without the zone (the zone is said once, after a range). */
export function formatClockOnly(ms: number, zone: string): string {
  const r = roundToMinute(ms);
  return clockOf(r, zone, zonedParts(r, zone));
}

/** `6:42 PM MST` */
export function formatClockTime(ms: number, zone: string): string {
  const r = roundToMinute(ms);
  const p = zonedParts(r, zone);
  return `${clockOf(r, zone, p)} ${p.abbr}`;
}

/** Table cell: `Thu 6:42 PM`, with the abbreviation only when it differs from the column header's. */
export function formatTableEta(ms: number, zone: string, headerAbbr: string): string {
  const r = roundToMinute(ms);
  const p = zonedParts(r, zone);
  const base = `${p.weekday} ${clockOf(r, zone, p)}`;
  return p.abbr === headerAbbr ? base : `${base} ${p.abbr}`;
}

/**
 * Forecast hour range, `6:00–7:00 PM MST`. The date is added when the slot starts on a different
 * calendar day than the ETA; the period of the first time is kept when it differs from the second.
 */
export function formatSlotRange(slotStartMs: number, etaMs: number, zone: string): string {
  const a = zonedParts(slotStartMs, zone);
  const b = zonedParts(slotStartMs + HOUR_MS, zone);
  const e = zonedParts(roundToMinute(etaMs), zone);
  let range: string;
  if (isEnglish()) {
    const first = a.period === b.period ? `${a.hour}:${a.minute}` : `${a.hour}:${a.minute} ${a.period}`;
    range = `${first}–${b.hour}:${b.minute} ${b.period} ${b.abbr}`;
  } else {
    range = `${clockOf(slotStartMs, zone, a)}–${clockOf(slotStartMs + HOUR_MS, zone, b)} ${b.abbr}`;
  }
  const sameDay = a.month === e.month && a.day === e.day;
  return sameDay ? range : `${dateOf(slotStartMs, zone, a)}, ${range}`;
}

/** `+12 h after departure · Fri, Dec 11, 4:00 AM MST` (also at h = 0). */
export function formatSliderLabel(startUtcMs: number, hour: number, zone: string): string {
  return t("time.sliderLabel", { hour, when: formatDateTime(startUtcMs + hour * HOUR_MS, zone) });
}

/** Time zones offered in the form, with the catalog key of each name. */
const ZONES: ReadonlyArray<{ value: string; key: MessageKey }> = [
  { value: "America/New_York", key: "zone.eastern" },
  { value: "America/Chicago", key: "zone.central" },
  { value: "America/Regina", key: "zone.centralNoDst" },
  { value: "America/Denver", key: "zone.mountain" },
  { value: "America/Phoenix", key: "zone.mountainNoDst" },
  { value: "America/Los_Angeles", key: "zone.pacific" },
  { value: "America/Anchorage", key: "zone.alaska" },
  { value: "Pacific/Honolulu", key: "zone.hawaii" },
  { value: "America/Halifax", key: "zone.atlantic" },
  { value: "America/St_Johns", key: "zone.newfoundland" },
  { value: "UTC", key: "zone.utc" },
];

/** The list in the active language, with the browser zone first when it is not already listed. */
export function zoneOptions(browserZone: string | null): Array<{ value: string; label: string }> {
  const list = ZONES.map((z) => ({ value: z.value, label: t(z.key) }));
  if (browserZone && !list.some((z) => z.value === browserZone) && isValidZone(browserZone)) {
    list.unshift({ value: browserZone, label: t("zone.yours", { zone: browserZone }) });
  }
  return list;
}

export function browserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** The client clock: never the browser's wall clock. */
export interface ClientClock {
  now(): number;
}

/**
 * The server's time running on from the moment it was read, kept as an offset from the browser's own clock, so it
 * follows the system clock through sleep and tab suspension. In the demo that is the recorded day, moving forward.
 */
export function makeOffsetClock(nowUtc: string, dateNow: () => number = () => Date.now()): ClientClock {
  const offset = Date.parse(nowUtc) - dateNow();
  return { now: () => dateNow() + offset };
}

export function makeClock(nowUtc: string, mode: "live" | "fixture", perfNow: () => number = () => performance.now()): ClientClock {
  const base = Date.parse(nowUtc);
  if (mode === "fixture") return { now: () => base };
  const t0 = perfNow();
  return { now: () => base + (perfNow() - t0) };
}
