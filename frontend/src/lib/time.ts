/**
 * Time helpers. Every time shown to the user is in the trip zone, 12-hour clock, en-US,
 * built from Intl parts (never from toLocaleString, whose spacing varies by ICU version).
 */

const MINUTE = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** Round an instant half-up to the minute. */
export function roundToMinute(ms: number): number {
  return Math.floor(ms / MINUTE + 0.5) * MINUTE;
}

export function parseIso(iso: string): number {
  return Date.parse(iso);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h12",
      timeZoneName: "short",
    });
    formatters.set(zone, f);
  }
  return f;
}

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
  return out;
}

export function zoneAbbr(ms: number, zone: string): string {
  return zonedParts(ms, zone).abbr;
}

const clock = (p: ZonedParts) => `${p.hour}:${p.minute} ${p.period}`;

/** `Thu, Dec 10, 6:42 PM MST` (the instant is rounded half-up to the minute first). */
export function formatDateTime(ms: number, zone: string): string {
  const p = zonedParts(roundToMinute(ms), zone);
  return `${p.weekday}, ${p.month} ${p.day}, ${clock(p)} ${p.abbr}`;
}

/** `6:42 PM MST` */
export function formatClockTime(ms: number, zone: string): string {
  const p = zonedParts(roundToMinute(ms), zone);
  return `${clock(p)} ${p.abbr}`;
}

/** Table cell: `Thu 6:42 PM`, with the abbreviation only when it differs from the column header's. */
export function formatTableEta(ms: number, zone: string, headerAbbr: string): string {
  const p = zonedParts(roundToMinute(ms), zone);
  const base = `${p.weekday} ${clock(p)}`;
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
  const first = a.period === b.period ? `${a.hour}:${a.minute}` : `${a.hour}:${a.minute} ${a.period}`;
  const range = `${first}–${b.hour}:${b.minute} ${b.period} ${b.abbr}`;
  const sameDay = a.month === e.month && a.day === e.day;
  return sameDay ? range : `${a.weekday}, ${a.month} ${a.day}, ${range}`;
}

/** `+12 h after departure · Fri, Dec 11, 4:00 AM MST` (also at h = 0). */
export function formatSliderLabel(startUtcMs: number, hour: number, zone: string): string {
  return `+${hour} h after departure · ${formatDateTime(startUtcMs + hour * HOUR_MS, zone)}`;
}

/* ---- Zone arithmetic (wall clock <-> instant) ---- */

/** Offset of `zone` from UTC at `ms`, in minutes east of UTC. */
export function zoneOffsetMin(ms: number, zone: string): number {
  const f = offsetFormatter(zone);
  const v: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) {
    if (p.type !== "literal") v[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(v["year"] ?? 0, (v["month"] ?? 1) - 1, v["day"] ?? 1, (v["hour"] ?? 0) % 24, v["minute"] ?? 0, v["second"] ?? 0);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MINUTE);
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
function offsetFormatter(zone: string): Intl.DateTimeFormat {
  let f = offsetFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    offsetFormatters.set(zone, f);
  }
  return f;
}

export function isValidZone(zone: string): boolean {
  if (!zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const LOCAL_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})$/;

export function isLocalDateTimeFormat(text: string): boolean {
  return LOCAL_RE.test(text);
}

/** Wall-clock fields of `YYYY-MM-DDTHH:MM`, or null when the date or time does not exist. */
export function parseLocal(text: string): { y: number; mo: number; d: number; h: number; mi: number } | null {
  const m = LOCAL_RE.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi));
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear keeps the real year.
  t.setUTCFullYear(y);
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  if (h > 23 || mi > 59) return null;
  return { y, mo, d, h, mi };
}

/**
 * Local wall time in `zone` to a UTC instant, with the server's DST rules:
 * a gap moves forward by the gap length; an overlap takes the first occurrence.
 */
export function localToUtcMs(text: string, zone: string): number | null {
  const f = parseLocal(text);
  if (!f) return null;
  const guess = Date.UTC(f.y, f.mo - 1, f.d, f.h, f.mi);
  const before = zoneOffsetMin(guess - DAY_MS, zone);
  const after = zoneOffsetMin(guess + DAY_MS, zone);
  const candidates = [guess - before * MINUTE, guess - after * MINUTE];
  const valid = candidates.filter((c) => zoneOffsetMin(c, zone) === (c === candidates[0] ? before : after));
  if (valid.length > 0) return Math.min(...valid);
  return guess - before * MINUTE; // gap: use the offset before the transition
}

/** Wall clock of an instant in `zone` as `YYYY-MM-DDTHH:MM` (seconds dropped). */
export function utcToLocalString(ms: number, zone: string): string {
  const shifted = new Date(ms + zoneOffsetMin(ms, zone) * MINUTE);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(shifted.getUTCFullYear(), 4)}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}`;
}

/** Next full local hour strictly after `nowMs`, as `YYYY-MM-DDTHH:MM` in `zone`. */
export function nextFullHour(nowMs: number, zone: string): string {
  const local = new Date(nowMs + zoneOffsetMin(nowMs, zone) * MINUTE);
  local.setUTCMinutes(0, 0, 0);
  local.setUTCHours(local.getUTCHours() + 1);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(local.getUTCFullYear(), 4)}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())}T${p(local.getUTCHours())}:00`;
}

/** Time zones offered in the form. */
export const ZONE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "America/New_York", label: "Eastern Time (New York)" },
  { value: "America/Chicago", label: "Central Time (Chicago)" },
  { value: "America/Regina", label: "Central Time, no DST (Regina)" },
  { value: "America/Denver", label: "Mountain Time (Denver)" },
  { value: "America/Phoenix", label: "Mountain Time, no DST (Phoenix)" },
  { value: "America/Los_Angeles", label: "Pacific Time (Los Angeles)" },
  { value: "America/Anchorage", label: "Alaska Time (Anchorage)" },
  { value: "Pacific/Honolulu", label: "Hawaii Time (Honolulu)" },
  { value: "America/Halifax", label: "Atlantic Time (Halifax)" },
  { value: "America/St_Johns", label: "Newfoundland Time (St. John's)" },
  { value: "UTC", label: "UTC" },
];

/** The list, with the browser zone first when it is not already listed. */
export function zoneOptions(browserZone: string | null): Array<{ value: string; label: string }> {
  const list = [...ZONE_OPTIONS];
  if (browserZone && !list.some((z) => z.value === browserZone) && isValidZone(browserZone)) {
    list.unshift({ value: browserZone, label: `Your time zone (${browserZone})` });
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

export function makeClock(nowUtc: string, mode: "live" | "fixture", perfNow: () => number = () => performance.now()): ClientClock {
  const base = Date.parse(nowUtc);
  if (mode === "fixture") return { now: () => base };
  const t0 = perfNow();
  return { now: () => base + (perfNow() - t0) };
}
