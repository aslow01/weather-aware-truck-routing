/**
 * Zone arithmetic (wall clock <-> instant). No imports: the Vite config uses it in Node for the mock API, and nothing
 * here is shown to the user, so nothing here is translated.
 */

const MINUTE = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** Round an instant half-up to the minute. */
export function roundToMinute(ms: number): number {
  return Math.floor(ms / MINUTE + 0.5) * MINUTE;
}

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

