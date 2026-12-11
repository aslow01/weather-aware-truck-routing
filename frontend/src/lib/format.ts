import type { RouteId, Stop } from "../api/types";
import { t, tp } from "../i18n";
import { cached } from "../i18n/locale";
import { distanceUnit, distanceValue, elevationUnit, elevationValue, isMetric, rateUnit, rateValue, speedUnit, speedValue, tempUnit, tempValue } from "./units";

const nf = (options: Intl.NumberFormatOptions): Intl.NumberFormat =>
  cached("number", options, (tag) => new Intl.NumberFormat(tag, options));

export const whole = (n: number): string => nf({ maximumFractionDigits: 0 }).format(n);
const oneDecimalText = (n: number): string => nf({ minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);

/** No-break space: keeps a number and its unit on one line. */
export const NBSP = "\u00A0";


/** Duration rounded half-up to whole minutes: `8 h 05 min`, `45 min`, `27 h 10 min`. */
export function formatDuration(seconds: number): string {
  const total = Math.floor(seconds / 60 + 0.5);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}${NBSP}min`;
  return `${h}${NBSP}h${NBSP}${String(m).padStart(2, "0")}${NBSP}min`;
}

/** A distance from the API (miles): 1 decimal with thousands separator, in the active system, no unit. */
export function formatMilesNumber(miles: number): string {
  return oneDecimalText(distanceValue(miles));
}

/** `1,234.5 mi`, or `1,986.6 km` in metric. */
export function formatMiles(miles: number): string {
  return `${formatMilesNumber(miles)}${NBSP}${distanceUnit()}`;
}

/** Whole distance for map labels: `498 mi` or `801 km`. */
export function formatMilesWhole(miles: number): string {
  return `${whole(Math.round(distanceValue(miles)))}${NBSP}${distanceUnit()}`;
}

/** Checkpoint mile: up to 1 decimal, trailing `.0` dropped. */
export function formatMileMarker(mile: number): string {
  const r = Math.round(mile * 10) / 10;
  return Number.isInteger(r) ? whole(r) : oneDecimalText(r);
}

/** `35,000 lb`: the load stays in pounds in both systems (the form and the rules are written in pounds). */
export function formatWeight(lb: number): string {
  return `${whole(lb)}${NBSP}lb`;
}

export function formatInteger(n: number): string {
  return whole(n);
}

export function formatAvgRisk(x: number): string {
  return nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(x);
}

/**
 * Rain or snow rate in inches per hour: 2 decimals, up to 4 when the API sent more (strict No Travel bound).
 * Always imperial: the rules and their explanations are written in in/hr. A reading shown to the user goes
 * through `formatReading` instead.
 */
export function formatRate(inHr: number): string {
  return nf({ minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false }).format(inHr);
}

/** A rain or snow reading in the active system, no unit text: `0.12` (in/hr) or `3.0` (mm/h). */
export function formatRateNumber(inHr: number): string {
  if (isMetric()) return nf({ minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }).format(rateValue(inHr));
  return formatRate(inHr);
}

/** `0.12 in/hr` or `3.0 mm/h`. */
export function formatRateWithUnit(inHr: number): string {
  return `${formatRateNumber(inHr)}${NBSP}${rateUnit()}`;
}

/** A wind speed in whole units of the active system, no unit text: `45` (mph) or `72` (km/h). */
export function formatSpeedNumber(mph: number): string {
  return whole(isMetric() ? Math.round(speedValue(mph)) : Math.trunc(mph));
}

/** `45 mph` or `72 km/h`. */
export function formatSpeed(mph: number): string {
  return `${formatSpeedNumber(mph)}${NBSP}${speedUnit()}`;
}

/** `28°F` or `-2°C`; the minus sign is the real one (U+2212) so it reads as a sign, not a dash. */
export function formatTemp(f: number): string {
  const v = Math.round(tempValue(f));
  const text = whole(Math.abs(v));
  return `${v < 0 ? "\u2212" : ""}${text}${tempUnit()}`;
}

/** `3,022 ft` or `921 m`. */
export function formatElevation(ft: number): string {
  return `${whole(Math.round(elevationValue(ft)))}${NBSP}${elevationUnit()}`;
}

/** `0.4 mi` or `0.6 km` (visibility, 1 decimal). */
export function formatVisibility(mi: number): string {
  return `${oneDecimalText(distanceValue(mi))}${NBSP}${distanceUnit()}`;
}

/** Whole US dollars, as the language writes them (`$681`, `681 $US`, `US$ 681`). */
export function formatUsd(amount: number): string {
  return nf({ style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(amount);
}

/** A decimal with a fixed number of digits (or a range of them), in the language's separators. */
export function formatDecimal(n: number, digits = 2, maxDigits = digits): string {
  return nf({ minimumFractionDigits: digits, maximumFractionDigits: maxDigits, useGrouping: false }).format(n);
}

export function isZero(n: number): boolean {
  return n === 0;
}

export function formatWind(mph: number, gust: number | null): string {
  return t("format.windGusts", {
    wind: formatSpeed(mph),
    gust: gust === null ? t("format.na") : formatSpeedNumber(gust),
  });
}

/** `Includes 1 break of 30 min` / `Includes 2 rests of 10 h and 3 breaks of 30 min`; null without stops. */
export function formatStops(stops: readonly Stop[]): string | null {
  const breaks = stops.filter((s) => s.kind === "break_30min").length;
  const rests = stops.filter((s) => s.kind === "rest_10h").length;
  const b = tp("format.breaks", breaks);
  const r = tp("format.rests", rests);
  if (breaks && rests) return t("format.includes", { list: t("format.and", { a: r, b }) });
  if (rests) return t("format.includes", { list: r });
  if (breaks) return t("format.includes", { list: b });
  return null;
}

/** Route label drawn on the map: `B ★ · 520 mi · 7 h 49 min · worst High`. */
export function formatRouteLabel(id: RouteId, recommended: boolean, miles: number, durationS: number, worstLabel: string): string {
  const { main, worst } = formatRouteLabelParts(id, recommended, miles, durationS, worstLabel);
  return `${main} · ${worst}`;
}

/** The same label in two parts: the map may break it between them on a narrow screen. */
export function formatRouteLabelParts(
  id: RouteId,
  recommended: boolean,
  miles: number,
  durationS: number,
  worstLabel: string,
): { main: string; worst: string } {
  return {
    main: `${id}${recommended ? " ★" : ""} · ${formatMilesWhole(miles)} · ${formatDuration(durationS)}`,
    worst: t("format.worst", { level: worstLabel }),
  };
}
