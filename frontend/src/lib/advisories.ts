/**
 * Advisories: things worth a driver's attention that never change a level, a score or the ranking. Two kinds:
 * the app's own (ice possible, high gusts) and the National Weather Service's alerts. One module builds their words,
 * so the card, the popup, the table, the driver view, the print sheet and the exports say the same thing.
 */
import type { AdvisoryCode, NwsAlert, NwsCategory, RouteAdvisory } from "../api/types";
import { getLocale, hasKey, t, tk } from "../i18n";
import { formatElevation, formatMiles, formatSpeed, formatTemp, formatVisibility, whole } from "./format";
import { alertWindowText } from "./alertWindow";

export type ChipKind = "nws" | "ice" | "gusts" | "visibility" | "snow" | "road";

/** Which chip a route advisory (or the code a checkpoint carries) becomes. */
export function kindOfCode(code: RouteAdvisory["code"] | AdvisoryCode): ChipKind {
  switch (code) {
    case "ice_possible":
      return "ice";
    case "high_gusts":
      return "gusts";
    case "low_visibility":
      return "visibility";
    case "snow_on_pass":
      return "snow";
    case "non_interstate":
      return "road";
  }
}

/** The part of an NWS alert the chips need: a saved snapshot keeps only this. */
export type NwsLike = Pick<NwsAlert, "id" | "event" | "category" | "severity" | "headline" | "from_mi" | "to_mi" | "eta_from_utc" | "ends_utc" | "tz" | "url"> & { sender?: string; starts_utc?: string | null };

export interface Chip {
  kind: ChipKind;
  /** Stable id for React keys and tests. */
  id: string;
  /** What the chip says. */
  text: string;
  /** The longer sentence (tooltip, popup, print). */
  detail: string;
  fromMi: number;
  toMi: number;
  /** NWS severity, for ordering; the app's own advisories rank below. */
  weight: number;
  url: string | null;
}

/** Which of the app's own advisories a short list (the card shows three) keeps first: what moves a truck off the road. */
const OWN_PRIORITY: Record<ChipKind, number> = { nws: 0, ice: 1, gusts: 1, snow: 2, road: 3, visibility: 4 };

const SEVERITY_WEIGHT: Record<string, number> = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 1 };

/** Mile markers of a stretch are whole numbers: the NWS and the road signs speak in whole miles. */
const mileSpan = (from: number, to: number): string => t("adv.mileSpan", { from: whole(Math.round(from)), to: whole(Math.round(to)) });

/** `Ice possible · mile 337–519` */
export function advisoryChipText(a: RouteAdvisory): string {
  const span = mileSpan(a.from_mi, a.to_mi);
  switch (a.code) {
    case "ice_possible":
      return t("adv.ice.chip", { span });
    case "high_gusts":
      return t("adv.gusts.chip", { span, gust: formatSpeed(a.params.gust_mph) });
    case "low_visibility":
      return t("adv.vis.chip", { span });
    case "snow_on_pass":
      return t("adv.snow.chip", { place: passPlace(a.params.name), span });
    case "non_interstate":
      return t("adv.road.chip", { road: a.params.road, span });
  }
}

const passPlace = (name: string | null): string => name ?? t("adv.snow.unnamed");

/** The sentence behind the chip. Gusts are worded by the trailer: a light or empty one is pushed around first. */
export function advisoryDetail(a: RouteAdvisory): string {
  switch (a.code) {
    case "ice_possible":
      return a.params.temp_f === null ? t("adv.ice.detailNoTemp") : t("adv.ice.detail", { temp: formatTemp(a.params.temp_f) });
    case "high_gusts":
      return a.params.light_load ? t("adv.gusts.light", { gust: formatSpeed(a.params.gust_mph) }) : t("adv.gusts.heavy", { gust: formatSpeed(a.params.gust_mph) });
    case "low_visibility":
      return a.params.visibility_mi === null ? t("adv.vis.detailNoValue") : t("adv.vis.detail", { dist: formatVisibility(a.params.visibility_mi) });
    case "snow_on_pass": {
      const place = passPlace(a.params.name);
      return a.params.elevation_ft === null
        ? t("adv.snow.detailNoHeight", { place })
        : t("adv.snow.detail", { place, height: formatElevation(a.params.elevation_ft) });
    }
    case "non_interstate":
      return t("adv.road.detail", { road: a.params.road, distance: formatMiles(a.params.miles) });
  }
}

/** Kind word for the screen reader and the popup's small label. */
export function advisoryTitle(a: RouteAdvisory): string {
  switch (a.code) {
    case "ice_possible":
      return t("adv.ice.title");
    case "high_gusts":
      return t("adv.gusts.title");
    case "low_visibility":
      return t("adv.vis.title");
    case "snow_on_pass":
      return t("adv.snow.title");
    case "non_interstate":
      return t("adv.road.title");
  }
}

/** `until 8:00 AM MST`, with the weekday when it is not the departure's day, and `from …` when it starts later (see `alertWindowText`). */
export function untilText(alert: Pick<NwsAlert, "ends_utc" | "eta_from_utc" | "tz"> & { starts_utc?: string | null }, fallbackZone: string, departureUtc?: string): string | null {
  return alertWindowText(alert, fallbackZone, departureUtc);
}

/** `NWS High Wind Warning · mile 95–130 · until 8:00 AM MST` */
export function nwsChipText(a: NwsLike, fallbackZone: string, departureUtc?: string): string {
  const until = untilText(a, fallbackZone, departureUtc);
  const span = mileSpan(a.from_mi, a.to_mi);
  // The made-up alerts of the demo storm must not read as the Weather Service's: they start with "Demo".
  const demo = a.sender === "Demo";
  if (until) return t(demo ? "nws.chipDemo" : "nws.chip", { event: a.event, span, until });
  return t(demo ? "nws.chipDemoNoEnd" : "nws.chipNoEnd", { event: a.event, span });
}

/** The official English event name stays; this is the same alert in the page's language. */
export function nwsGloss(category: NwsCategory): string {
  const key = tk("nws.cat", category);
  return hasKey(key) ? t(key) : t("nws.cat.storm");
}

export function nwsDetail(a: NwsLike): string {
  if (a.sender === "Demo") return `${t("nws.demoGloss")} ${a.headline}`;
  // The alert's own words are the Weather Service's, in English: kept as they are, and said so when the page is not in English.
  const label = getLocale() === "en" ? "" : `${t("nws.originalText")} `;
  return `${nwsGloss(a.category)}. ${label}${a.headline}`;
}

/** Every chip of a route: NWS first (most severe first), then the app's own: ice and gusts, snow on a pass, the road, visibility; each by position. */
export function routeChips(route: { advisories?: readonly RouteAdvisory[]; nws_alerts?: readonly NwsLike[]; departure_utc?: string }, fallbackZone: string): Chip[] {
  const nws = (route.nws_alerts ?? []).map<Chip>((a, i) => ({
    kind: "nws",
    id: `nws-${a.id}-${i}`,
    text: nwsChipText(a, fallbackZone, route.departure_utc),
    detail: nwsDetail(a),
    fromMi: a.from_mi,
    toMi: a.to_mi,
    weight: SEVERITY_WEIGHT[a.severity] ?? 1,
    url: a.url,
  }));
  nws.sort((a, b) => b.weight - a.weight || a.fromMi - b.fromMi);
  const own = (route.advisories ?? []).map<Chip>((a, i) => ({
    kind: kindOfCode(a.code),
    id: `${a.code}-${i}`,
    text: advisoryChipText(a),
    detail: advisoryDetail(a),
    fromMi: a.from_mi,
    toMi: a.to_mi,
    weight: 0,
    url: null,
  }));
  own.sort((a, b) => OWN_PRIORITY[a.kind] - OWN_PRIORITY[b.kind] || a.fromMi - b.fromMi);
  return [...nws, ...own];
}

/**
 * The chips a short list shows: the first `max`, except that snow on a pass is never left behind "+N". It takes the
 * place of the last chip shown (the least severe or last along the road) and the list keeps its order. No limit: all.
 */
export function visibleChips(chips: readonly Chip[], max?: number): Chip[] {
  if (!max || chips.length <= max) return [...chips];
  const head = chips.slice(0, max);
  if (head.some((c) => c.kind === "snow")) return head;
  const snow = chips.find((c) => c.kind === "snow");
  if (!snow) return head;
  head[max - 1] = snow;
  return head.sort((a, b) => chips.indexOf(a) - chips.indexOf(b));
}

/** Chips that reach a mile (a checkpoint): the popup and the driver view show only those. */
export function chipsAtMile(chips: readonly Chip[], mile: number): Chip[] {
  return chips.filter((c) => c.fromMi <= mile + 1e-6 && mile <= c.toMi + 1e-6);
}

/** Chips that touch a stretch of road (the driver's next 50 miles). */
export function chipsInSpan(chips: readonly Chip[], fromMi: number, toMi: number): Chip[] {
  return chips.filter((c) => c.toMi >= fromMi - 1e-6 && c.fromMi <= toMi + 1e-6);
}

/** Short word for a table cell: `NWS`, `Ice`, `Gusts`. */
export function chipBadge(kind: ChipKind): string {
  return t(`adv.badge.${kind}`);
}

/** One plain sentence for a CSV cell: kinds and miles of every advisory that covers the mile, `;` separated. */
export function advisoryCsvCell(chips: readonly Chip[], mile: number): string {
  return chipsAtMile(chips, mile)
    .map((c) => c.text)
    .join("; ");
}
