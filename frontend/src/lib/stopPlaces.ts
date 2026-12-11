import { distanceUnit } from "./units";
import type { StopKind, StopPlace } from "../api/types";
import { t } from "../i18n";
import { NBSP, formatMilesNumber } from "./format";

/** The name OSM gives the place, else its brand, else a description of what it is. Plain text, never markup. */
export function placeName(place: StopPlace): string {
  const name = place.name?.trim();
  if (name) return name;
  const brand = place.brand?.trim();
  if (brand) return brand;
  return t(`stops.unnamed.${place.kind}`);
}

export function kindLabel(kind: StopKind): string {
  return t(`stops.kind.${kind}`);
}

/** `Fuel · Truck diesel · 6 truck spaces`: what the place is and what is known about it, at most four facts. */
export function placeTags(place: StopPlace): string[] {
  const tags = [kindLabel(place.kind)];
  if (place.hgv_diesel === true && place.kind === "fuel") tags.push(t("stops.tag.diesel"));
  if (place.hgv_spaces !== null && place.hgv_spaces > 0) tags.push(t("stops.tag.spaces", { count: place.hgv_spaces }));
  if (place.shower === true) tags.push(t("stops.tag.showers"));
  if (place.toilets === true) tags.push(t("stops.tag.toilets"));
  if (place.open_24_7 === true) tags.push(t("stops.tag.open247"));
  return tags.slice(0, 4);
}

export function placeDistance(place: StopPlace): string {
  return `${formatMilesNumber(place.distance_mi)}${NBSP}${distanceUnit()}`;
}

/** `Pilot Travel Center · Fuel · Truck diesel · 3.2 mi` (one line, for the table and the pin's tooltip). */
export function placeLine(place: StopPlace): string {
  return [placeName(place), ...placeTags(place), placeDistance(place)].join(" · ");
}

/** The places of several searches as one list: each OSM object once, nearest to its own search first. */
export function mergePlaces(lists: readonly (readonly StopPlace[])[]): StopPlace[] {
  const seen = new Set<string>();
  const out: StopPlace[] = [];
  for (const list of lists) {
    for (const place of list) {
      if (seen.has(place.id)) continue;
      seen.add(place.id);
      out.push(place);
    }
  }
  return out;
}

/** Only OpenStreetMap links to openstreetmap.org are followed. */
export function safeOsmUrl(place: StopPlace): string | null {
  try {
    const u = new URL(place.osm_url);
    return u.protocol === "https:" && u.hostname === "www.openstreetmap.org" ? u.href : null;
  } catch {
    return null;
  }
}
