/** Road information the plan carries: the states crossed (with their 511 sites) and the high points. Pure. */
import type { RouteHighPoint, RouteOption, RouteState } from "../api/types";
import { t } from "../i18n";
import { formatElevation } from "./format";

/** The states of the routes shown, once each, in the order they are first met; a URL that is not https is dropped. */
export function crossedStates(routes: readonly Pick<RouteOption, "states">[]): RouteState[] {
  const seen = new Set<string>();
  const out: RouteState[] = [];
  for (const r of routes) {
    for (const s of r.states ?? []) {
      if (seen.has(s.code) || !/^https:\/\//.test(s.road_info_url)) continue;
      seen.add(s.code);
      out.push(s);
    }
  }
  return out;
}

/** `Snoqualmie Pass · 3,022 ft`, or `High point · 3,022 ft` when OpenStreetMap had no name for it. */
export function passTitle(p: { name: string | null; elevation_ft: number }): string {
  const elevation = formatElevation(p.elevation_ft);
  return p.name ? t("pass.named", { name: p.name, elevation }) : t("pass.unnamed", { elevation });
}

/** Title plus the freezing level when the forecast gave one: `Snoqualmie Pass · 3,022 ft · freezing level 2,300 ft`. */
export function passLine(
  p: { name: string | null; elevation_ft: number },
  freezingLevelFt: number | null | undefined,
  tempF?: number | null,
): string {
  const base = passTitle(p);
  // A freezing level above the road says the air at the road is above freezing; when the temperature there is
  // at or under 32 °F the two disagree (an inversion, or the model's grid against the road), and the page
  // would contradict itself, so the level is left out.
  const contradicts = typeof tempF === "number" && tempF <= 32 && typeof freezingLevelFt === "number" && freezingLevelFt > p.elevation_ft;
  return typeof freezingLevelFt === "number" && !contradicts ? `${base} · ${t("pass.freezing", { level: formatElevation(freezingLevelFt) })}` : base;
}

export function highPointAt(route: Pick<RouteOption, "high_points">, checkpointIndex: number): RouteHighPoint | null {
  return route.high_points?.find((h) => h.checkpoint_index === checkpointIndex) ?? null;
}
