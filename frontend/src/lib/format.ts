import type { RouteId, Stop } from "../api/types";

/** No-break space: keeps a number and its unit on one line. */
export const NBSP = "\u00A0";

const group = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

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
  return oneDecimal.format(miles);
}

/** `1,234.5 mi` */
export function formatMiles(miles: number): string {
  return `${formatMilesNumber(miles)}${NBSP}mi`;
}

/** Whole miles for map labels: `498 mi`. */
export function formatMilesWhole(miles: number): string {
  return `${group.format(Math.round(miles))}${NBSP}mi`;
}

/** Checkpoint mile: up to 1 decimal, trailing `.0` dropped. */
export function formatMileMarker(mile: number): string {
  const r = Math.round(mile * 10) / 10;
  return Number.isInteger(r) ? group.format(r) : oneDecimal.format(r);
}

/** `35,000 lb` */
export function formatWeight(lb: number): string {
  return `${group.format(lb)}${NBSP}lb`;
}

export function formatInteger(n: number): string {
  return group.format(n);
}

export function formatAvgRisk(x: number): string {
  return x.toFixed(2);
}

/** Rain or snow rate: 2 decimals, up to 4 when the API sent more (strict No Travel bound). */
export function formatRate(inHr: number): string {
  const four = inHr.toFixed(4);
  const [whole = "0", frac = ""] = four.split(".");
  let f = frac;
  while (f.length > 2 && f.endsWith("0")) f = f.slice(0, -1);
  return `${whole}.${f}`;
}

export function isZero(n: number): boolean {
  return n === 0;
}

export function formatWind(mph: number, gust: number | null): string {
  return `${Math.trunc(mph)}${NBSP}mph (gusts ${gust === null ? "n/a" : Math.trunc(gust)})`;
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** `Includes 1 break of 30 min` / `Includes 2 rests of 10 h and 3 breaks of 30 min`; null without stops. */
export function formatStops(stops: readonly Stop[]): string | null {
  const breaks = stops.filter((s) => s.kind === "break_30min").length;
  const rests = stops.filter((s) => s.kind === "rest_10h").length;
  const b = `${breaks} ${plural(breaks, "break", "breaks")} of 30${NBSP}min`;
  const r = `${rests} ${plural(rests, "rest", "rests")} of 10${NBSP}h`;
  if (breaks && rests) return `Includes ${r} and ${b}`;
  if (rests) return `Includes ${r}`;
  if (breaks) return `Includes ${b}`;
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
  return { main: `${id}${recommended ? " ★" : ""} · ${formatMilesWhole(miles)} · ${formatDuration(durationS)}`, worst: `worst ${worstLabel}` };
}
