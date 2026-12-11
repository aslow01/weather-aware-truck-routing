import type { RouteId, Stop } from "../api/types";
import { t, tp } from "../i18n";
import { cached } from "../i18n/locale";

const nf = (options: Intl.NumberFormatOptions): Intl.NumberFormat =>
  cached("number", options, (tag) => new Intl.NumberFormat(tag, options));

const whole = (n: number): string => nf({ maximumFractionDigits: 0 }).format(n);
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

/** 1 decimal with thousands separator, no unit. */
export function formatMilesNumber(miles: number): string {
  return oneDecimalText(miles);
}

/** `1,234.5 mi` */
export function formatMiles(miles: number): string {
  return `${formatMilesNumber(miles)}${NBSP}mi`;
}

/** Whole miles for map labels: `498 mi`. */
export function formatMilesWhole(miles: number): string {
  return `${whole(Math.round(miles))}${NBSP}mi`;
}

/** Checkpoint mile: up to 1 decimal, trailing `.0` dropped. */
export function formatMileMarker(mile: number): string {
  const r = Math.round(mile * 10) / 10;
  return Number.isInteger(r) ? whole(r) : oneDecimalText(r);
}

/** `35,000 lb` */
export function formatWeight(lb: number): string {
  return `${whole(lb)}${NBSP}lb`;
}

export function formatInteger(n: number): string {
  return whole(n);
}

export function formatAvgRisk(x: number): string {
  return nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(x);
}

/** Rain or snow rate: 2 decimals, up to 4 when the API sent more (strict No Travel bound). */
export function formatRate(inHr: number): string {
  return nf({ minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false }).format(inHr);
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
    wind: `${Math.trunc(mph)}${NBSP}mph`,
    gust: gust === null ? t("format.na") : Math.trunc(gust),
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
