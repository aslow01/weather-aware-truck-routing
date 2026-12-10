import type { Checkpoint, RiskLevel, RouteOption } from "../api/types";
import { NBSP, formatMileMarker, formatRate, formatWeight, formatWind } from "../lib/format";
import { LEVEL_INFO, levelLabel } from "../lib/risk";
import { formatClockTime, formatDateTime, formatSlotRange, parseIso } from "../lib/time";

/**
 * Checkpoint popup. The model holds plain strings (no HTML anywhere); `renderPopup` turns it into DOM with
 * `textContent` only, so API text such as reasons can never be parsed as markup.
 */

export interface PopupRow {
  label: string;
  value: string;
  level: RiskLevel;
  /** The variable that set the checkpoint's final level: bold, with a level badge. */
  decisive: boolean;
  /** `Severe → No Travel with load` when the load rule raised the wind level. */
  note: string | null;
}

export interface PopupModel {
  title: string;
  mileLine: string;
  level: RiskLevel;
  eta: string;
  forecastHour: string;
  rows: PopupRow[];
  load: string;
  reasons: string[];
  filled: boolean;
}

export function dotTooltipText(cp: Pick<Checkpoint, "mile" | "eta_utc" | "level">, tz: string): string {
  return `Mile ${formatMileMarker(cp.mile)} · ${formatClockTime(parseIso(cp.eta_utc), tz)} · ${levelLabel(cp.level)}`;
}

export function buildPopupModel(route: RouteOption, cp: Checkpoint, tz: string, weightLb: number): PopupModel {
  const etaMs = parseIso(cp.eta_utc);
  const windNote =
    cp.levels.wind_table !== cp.levels.wind ? `${levelLabel(cp.levels.wind_table)} → ${levelLabel(cp.levels.wind)} with load` : null;
  const row = (label: string, value: string, level: RiskLevel, note: string | null = null): PopupRow => ({
    label,
    value,
    level,
    decisive: level === cp.level && cp.level !== "low",
    note,
  });
  return {
    title: `Route ${route.id} · Checkpoint ${cp.index + 1} of ${route.checkpoints.length}`,
    mileLine: `Mile ${formatMileMarker(cp.mile)} of ${formatMileMarker(route.distance_mi)}`,
    level: cp.level,
    eta: formatDateTime(etaMs, tz),
    forecastHour: formatSlotRange(parseIso(cp.weather.forecast_time_utc), etaMs, tz),
    rows: [
      row("Wind", formatWind(cp.weather.wind_mph, cp.weather.gust_mph), cp.levels.wind, windNote),
      row("Rain", `${formatRate(cp.weather.rain_in_hr)}${NBSP}in/hr`, cp.levels.rain),
      row("Snow", `${formatRate(cp.weather.snow_in_hr)}${NBSP}in/hr`, cp.levels.snow),
    ],
    load: weightLb === 0 ? `0${NBSP}lb` : formatWeight(weightLb),
    reasons: [...cp.reasons],
    filled: cp.weather.filled,
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function levelBadge(level: RiskLevel): HTMLSpanElement {
  const b = el("span", `badge badge--${level}`, LEVEL_INFO[level].label);
  return b;
}

export function renderPopup(m: PopupModel): HTMLElement {
  const root = el("div", "cp-popup");
  root.dataset["level"] = m.level;
  root.append(el("div", "cp-popup__title", m.title));
  const head = el("div", "cp-popup__head");
  head.append(levelBadge(m.level), el("span", "num mono", m.mileLine));
  root.append(head);

  const dl = el("dl", "cp-popup__facts");
  const fact = (k: string, v: string) => {
    dl.append(el("dt", undefined, k), el("dd", "num", v));
  };
  fact("ETA", m.eta);
  fact("Forecast hour", m.forecastHour);
  root.append(dl);

  const rows = el("div", "cp-popup__rows");
  for (const r of m.rows) {
    const line = el("div", r.decisive ? "cp-row cp-row--decisive" : "cp-row");
    line.append(el("span", "cp-row__label", r.label), el("span", "cp-row__value num", r.value));
    if (r.decisive) line.append(levelBadge(r.level));
    else line.append(el("span", "cp-row__level", levelLabel(r.level)));
    rows.append(line);
    if (r.note) rows.append(el("div", "cp-row__note", r.note));
  }
  const load = el("div", "cp-row");
  load.append(el("span", "cp-row__label", "Load"), el("span", "cp-row__value num", m.load));
  rows.append(load);
  root.append(rows);

  const why = el("div", "cp-popup__why");
  why.append(el("div", "cp-popup__why-title", "Why"));
  for (const reason of m.reasons) why.append(el("p", undefined, reason));
  root.append(why);
  if (m.filled) root.append(el("p", "cp-popup__filled", "Nearest forecast hour used."));
  return root;
}

