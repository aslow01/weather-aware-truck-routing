import type { Checkpoint, RiskLevel, RouteOption } from "../api/types";
import { t } from "../i18n";
import { explainCheckpoint } from "../lib/explain";
import { formatEdge, formatReading, variableWord, whyText } from "../lib/explainText";
import { NBSP, formatMileMarker, formatRate, formatWeight, formatWind } from "../lib/format";
import { checkpointReasonLines } from "../lib/reasonText";
import { LEVELS, levelLabel } from "../lib/risk";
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

/** A ruler of five equal bands (Low .. No Travel) with the value marked on it. Decorative: the sentences carry the meaning. */
export interface RulerModel {
  variable: "wind" | "rain" | "snow";
  /** `wind`, `rain`, `snow`: only when several rulers are shown, so each one says what it measures. */
  caption: string | null;
  /** `2.74 in/hr`, written above the marker. */
  flag: string;
  /** 0..1 along the ruler. */
  position: number;
  flagAlign: "start" | "center" | "end";
  bands: Array<{ level: RiskLevel; state: "current" | "raised" | "muted" }>;
  /** Band edges as written under the ruler; `at` is 0..1. */
  ticks: Array<{ at: number; label: string }>;
}

/** "Why this level?": built from the front mirror of the rules; null when it disagrees with the server (reasons are shown). */
export interface WhyModel {
  title: string;
  lines: string[];
  rulers: RulerModel[];
  others: string | null;
  rule: string | null;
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
  why: WhyModel | null;
}

function buildWhy(cp: Checkpoint, weightLb: number): WhyModel | null {
  const e = explainCheckpoint(cp, weightLb);
  if (!e) return null;
  const text = whyText(e, weightLb);
  const rulers = e.rulers.map<RulerModel>((r) => ({
    variable: r.variable,
    caption: e.rulers.length > 1 ? variableWord(r.variable) : null,
    flag: formatReading(r.variable, r.value),
    position: r.position,
    flagAlign: r.position < 0.12 ? "start" : r.position > 0.88 ? "end" : "center",
    bands: LEVELS.map((level, i) => ({ level, state: i === r.band ? "current" : i === r.raisedBand ? "raised" : "muted" })),
    ticks: [{ at: 0, label: "0" }, ...r.edges.map((edge, i) => ({ at: (i + 1) / 5, label: formatEdge(r.variable, edge) }))],
  }));
  return { title: t("risk.why.title"), lines: text.lines, rulers, others: text.others, rule: text.rule };
}

export function dotTooltipText(cp: Pick<Checkpoint, "mile" | "eta_utc" | "level">, tz: string): string {
  return t("popup.dotTooltip", { mile: formatMileMarker(cp.mile), time: formatClockTime(parseIso(cp.eta_utc), tz), level: levelLabel(cp.level) });
}

export function buildPopupModel(route: RouteOption, cp: Checkpoint, tz: string, weightLb: number): PopupModel {
  const etaMs = parseIso(cp.eta_utc);
  const windNote =
    cp.levels.wind_table !== cp.levels.wind ? t("popup.windWithLoad", { from: levelLabel(cp.levels.wind_table), to: levelLabel(cp.levels.wind) }) : null;
  const row = (label: string, value: string, level: RiskLevel, note: string | null = null): PopupRow => ({
    label,
    value,
    level,
    decisive: level === cp.level && cp.level !== "low",
    note,
  });
  return {
    title: t("popup.title", { id: route.id, n: cp.index + 1, total: route.checkpoints.length }),
    mileLine: t("popup.mileLine", { mile: formatMileMarker(cp.mile), total: formatMileMarker(route.distance_mi) }),
    level: cp.level,
    eta: formatDateTime(etaMs, tz),
    forecastHour: formatSlotRange(parseIso(cp.weather.forecast_time_utc), etaMs, tz),
    rows: [
      row(t("popup.wind"), formatWind(cp.weather.wind_mph, cp.weather.gust_mph), cp.levels.wind, windNote),
      row(t("popup.rain"), `${formatRate(cp.weather.rain_in_hr)}${NBSP}in/hr`, cp.levels.rain),
      row(t("popup.snow"), `${formatRate(cp.weather.snow_in_hr)}${NBSP}in/hr`, cp.levels.snow),
    ],
    load: weightLb === 0 ? `0${NBSP}lb` : formatWeight(weightLb),
    reasons: checkpointReasonLines(cp),
    filled: cp.weather.filled,
    why: buildWhy(cp, weightLb),
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function levelBadge(level: RiskLevel): HTMLSpanElement {
  const b = el("span", `badge badge--${level}`, levelLabel(level));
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
  fact(t("popup.eta"), m.eta);
  fact(t("popup.forecastHour"), m.forecastHour);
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
  load.append(el("span", "cp-row__label", t("popup.load")), el("span", "cp-row__value num", m.load));
  rows.append(load);
  root.append(rows);

  if (m.why) {
    root.append(renderWhy(m.why, m.filled));
    return root;
  }
  // The explanation is not available (mirror and server disagree): show the server's own sentences.
  const why = el("div", "cp-popup__why");
  why.append(el("div", "cp-popup__why-title", "Why"));
  for (const reason of m.reasons) why.append(el("p", undefined, reason));
  root.append(why);
  if (m.filled) root.append(el("p", "cp-popup__filled", t("popup.filled")));
  return root;
}

function renderRuler(r: RulerModel): HTMLElement {
  const root = el("div", "why-ruler");
  root.dataset["variable"] = r.variable;
  root.setAttribute("aria-hidden", "true");
  if (r.caption) root.append(el("span", "why-ruler__caption", r.caption));
  const body = el("div", "why-ruler__body");
  const flag = el("div", `why-ruler__flag why-ruler__flag--${r.flagAlign}`, r.flag);
  flag.style.left = `${(r.position * 100).toFixed(2)}%`;
  const track = el("div", "why-ruler__track");
  for (const b of r.bands) {
    const band = el("span", `why-ruler__band is-${b.state}`);
    band.dataset["level"] = b.level;
    track.append(band);
  }
  const marker = el("span", "why-ruler__marker");
  marker.style.left = `${(r.position * 100).toFixed(2)}%`;
  track.append(marker);
  const ticks = el("div", "why-ruler__ticks");
  for (const tick of r.ticks) {
    const label = el("span", "why-ruler__tick num mono", tick.label);
    label.style.left = `${tick.at * 100}%`;
    ticks.append(label);
  }
  body.append(flag, track, ticks);
  root.append(body);
  return root;
}

function renderWhy(w: WhyModel, filled: boolean): HTMLElement {
  const box = el("div", "cp-popup__why cp-popup__why--explained");
  box.append(el("div", "cp-popup__why-title", w.title));
  for (const line of w.lines) box.append(el("p", "cp-popup__why-line", line));
  if (filled) box.append(el("p", "cp-popup__filled", t("popup.filled")));
  for (const r of w.rulers) box.append(renderRuler(r));
  if (w.others) box.append(el("p", "cp-popup__why-note num", w.others));
  if (w.rule) box.append(el("p", "cp-popup__why-note", w.rule));
  return box;
}

