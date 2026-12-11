import type { Scenario } from "../api/types";
import type { PlacePick } from "./places";
import { t } from "../i18n";
import { formatInteger } from "./format";
import { DAY_MS, HOUR_MS, formatDateTime, isLocalDateTimeFormat, isValidZone, localToUtcMs, parseLocal } from "./time";
import { weightForApi } from "./weightInput";

/** What the form holds, as typed. */
export interface TripValues {
  origin: string;
  destination: string;
  /** `YYYY-MM-DDTHH:MM` */
  departure: string;
  tz: string;
  /** Text as typed, with or without commas. */
  weight: string;
  /** `"10" | "25" | "50"` */
  interval: string;
  scenario: Scenario;
  /** A place picked from the suggestions, valid while the text still is its label: the plan is asked for its coordinates. */
  originPick?: PlacePick | undefined;
  destinationPick?: PlacePick | undefined;
}

export type FieldKey = "origin" | "destination" | "departure" | "tz" | "weight_lb" | "interval_mi";
export type FieldErrors = Partial<Record<FieldKey, string>>;

/** The form's messages in the active language. Getters, so they follow a language change. */
export const MSG = {
  get originRequired() { return t("validation.originRequired"); },
  get destinationRequired() { return t("validation.destinationRequired"); },
  get tooShort() { return t("validation.tooShort"); },
  get tooLong() { return t("validation.tooLong"); },
  get latRange() { return t("validation.latRange"); },
  get lonRange() { return t("validation.lonRange"); },
  get tzRequired() { return t("validation.tzRequired"); },
  get tzInvalid() { return t("validation.tzInvalid"); },
  get departureRequired() { return t("validation.departureRequired"); },
  get departureFormat() { return t("validation.departureFormat"); },
  get departureInvalid() { return t("validation.departureInvalid"); },
  get weightRequired() { return t("validation.weightRequired"); },
  get weight() { return t("validation.weight", { max: formatInteger(150000) }); },
  get interval() { return t("validation.interval"); },
};

/** Mirror of the server's cleaning for places. */
export function cleanPlace(raw: string): string {
  let s = raw.normalize("NFC").replaceAll("\u2212", "-");
  s = s.replace(/[\p{Cc}\p{Cf}]/gu, "");
  return s.replace(/\s+/gu, " ").trim();
}

const COORD_RE = /^([+-]?[0-9]{1,3}(?:\.[0-9]{1,10})?)\s*,\s*([+-]?[0-9]{1,3}(?:\.[0-9]{1,10})?)$/;

export function isCoordinates(cleaned: string): boolean {
  return COORD_RE.test(cleaned);
}

function validatePlace(raw: string, required: string): string | undefined {
  if (raw.length > 1000) return MSG.tooLong;
  const s = cleanPlace(raw);
  if (s.length === 0) return required;
  if ([...s].length > 200) return MSG.tooLong;
  const m = COORD_RE.exec(s);
  if (m) {
    if (Math.abs(Number(m[1])) > 90) return MSG.latRange;
    if (Math.abs(Number(m[2])) > 180) return MSG.lonRange;
    return undefined;
  }
  if ([...s].length < 2) return MSG.tooShort;
  return undefined;
}

export interface DepartureWindow {
  minMs: number;
  maxMs: number;
}

/** `now - 1 h` rounded up to the minute, `now + 5 days` rounded down. */
export function departureWindow(nowMs: number): DepartureWindow {
  return {
    minMs: Math.ceil((nowMs - HOUR_MS) / 60000) * 60000,
    maxMs: Math.floor((nowMs + 5 * DAY_MS) / 60000) * 60000,
  };
}

function validateDeparture(departure: string, tz: string, nowMs: number): string | undefined {
  const text = departure.trim();
  if (!text) return MSG.departureRequired;
  if (!isLocalDateTimeFormat(text)) return MSG.departureFormat;
  if (!parseLocal(text)) return MSG.departureInvalid;
  if (!isValidZone(tz)) return undefined;
  const utc = localToUtcMs(text, tz);
  if (utc === null) return MSG.departureInvalid;
  const w = departureWindow(nowMs);
  if (utc < w.minMs - 1) return t("validation.departurePast", { when: formatDateTime(w.minMs, tz) });
  if (utc > w.maxMs) return t("validation.departureFar", { when: formatDateTime(w.maxMs, tz) });
  return undefined;
}

function validateWeight(text: string): string | undefined {
  const t = weightForApi(text);
  if (t === "") return MSG.weightRequired;
  if (!/^[0-9]{1,6}$/.test(t)) return MSG.weight;
  if (Number(t) > 150000) return MSG.weight;
  return undefined;
}

/** Client checks that mirror the server (V-O1 ... V-I2); all errors are returned together. */
export function validateTrip(values: TripValues, nowMs: number): FieldErrors {
  const errors: FieldErrors = {};
  const o = validatePlace(values.origin, MSG.originRequired);
  if (o) errors.origin = o;
  const d = validatePlace(values.destination, MSG.destinationRequired);
  if (d) errors.destination = d;
  const dep = validateDeparture(values.departure, values.tz, nowMs);
  if (dep) errors.departure = dep;
  const w = validateWeight(values.weight);
  if (w) errors.weight_lb = w;
  if (!["10", "25", "50"].includes(values.interval)) errors.interval_mi = MSG.interval;
  return errors;
}

export function hasErrors(e: FieldErrors): boolean {
  return Object.keys(e).length > 0;
}

/** Ordered keys for "focus the first invalid field". */
export const FIELD_ORDER: readonly FieldKey[] = ["origin", "destination", "departure", "tz", "weight_lb", "interval_mi"];

export function firstInvalid(e: FieldErrors): FieldKey | null {
  return FIELD_ORDER.find((k) => e[k]) ?? null;
}
