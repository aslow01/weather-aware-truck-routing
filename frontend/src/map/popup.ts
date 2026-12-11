import type { Checkpoint, RiskLevel, RouteOption } from "../api/types";
import { t } from "../i18n";
import { explainCheckpoint } from "../lib/explain";
import { formatEdge, formatReading, variableWord, whyText } from "../lib/explainText";
import { type Chip, chipsAtMile, routeChips } from "../lib/advisories";
import { NBSP, formatElevation, formatMileMarker, formatRateWithUnit, formatWeight, formatWind } from "../lib/format";
import { passLine } from "../lib/roads";
import { leadTagText, leadTagTip, weatherLines } from "../lib/weatherText";
import { isValidZone } from "../lib/zoneMath";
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

/** The road and sky details of a checkpoint: all optional, none of them scored. */
export interface PopupDetail {
  /** `Snoqualmie Pass · 3,022 ft · freezing level 2,300 ft` when the checkpoint sits on a high point. */
  pass: string | null;
  temperature: string | null;
  sky: string | null;
  elevation: string | null;
  precip: string | null;
  night: boolean;
  lead: { text: string; tip: string | null } | null;
  /** One sentence for each advisory that covers this mile. */
  advisories: Chip[];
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
  detail: PopupDetail;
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

export function dotTooltipText(cp: Pick<Checkpoint, "mile" | "eta_utc" | "level"> & { tz?: string }, tz: string): string {
  const zone = cp.tz && isValidZone(cp.tz) ? cp.tz : tz;
  return t("popup.dotTooltip", { mile: formatMileMarker(cp.mile), time: formatClockTime(parseIso(cp.eta_utc), zone), level: levelLabel(cp.level) });
}

function buildDetail(route: RouteOption, cp: Checkpoint, zone: string): PopupDetail {
  const lines = weatherLines(cp.weather);
  const lead = leadTagText(cp.lead);
  const probability = cp.weather.precip_probability;
  return {
    pass: cp.high_point ? passLine(cp.high_point, cp.weather.freezing_level_ft, cp.weather.temp_f) : null,
    temperature: lines.temperature,
    sky: lines.sky,
    elevation: typeof cp.elevation_ft === "number" ? formatElevation(cp.elevation_ft) : null,
    precip: typeof probability === "number" ? `${probability}%` : null,
    night: cp.weather.is_day === false,
    lead: lead ? { text: lead, tip: leadTagTip(cp.lead) } : null,
    advisories: chipsAtMile(routeChips(route, zone), cp.mile),
  };
}

export function buildPopupModel(route: RouteOption, cp: Checkpoint, tz: string, weightLb: number): PopupModel {
  // The ETA and the forecast hour are on the clock of the place the checkpoint is in.
  const zone = cp.tz && isValidZone(cp.tz) ? cp.tz : tz;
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
    eta: formatDateTime(etaMs, zone),
    forecastHour: formatSlotRange(parseIso(cp.weather.forecast_time_utc), etaMs, zone),
    rows: [
      row(t("popup.wind"), formatWind(cp.weather.wind_mph, cp.weather.gust_mph), cp.levels.wind, windNote),
      row(t("popup.rain"), formatRateWithUnit(cp.weather.rain_in_hr), cp.levels.rain),
      row(t("popup.snow"), formatRateWithUnit(cp.weather.snow_in_hr), cp.levels.snow),
    ],
    load: weightLb === 0 ? `0${NBSP}lb` : formatWeight(weightLb),
    reasons: checkpointReasonLines(cp),
    filled: cp.weather.filled,
    why: buildWhy(cp, weightLb),
    detail: buildDetail(route, cp, zone),
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A small mountain glyph (the pass), built as DOM so no markup is ever parsed from text. */
function glyphMountain(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", "m3 19 6.5-11 3.5 5.5L15 11l6 8z");
  svg.append(path);
  return svg;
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
  if (m.detail.pass) {
    const pass = el("div", "cp-popup__pass");
    pass.append(glyphMountain(), el("span", undefined, m.detail.pass));
    root.append(pass);
  }
  const head = el("div", "cp-popup__head");
  head.append(levelBadge(m.level), el("span", "num mono", m.mileLine));
  root.append(head);

  const dl = el("dl", "cp-popup__facts");
  const fact = (k: string, v: string) => {
    dl.append(el("dt", undefined, k), el("dd", "num", v));
  };
  fact(t("popup.eta"), m.eta);
  fact(t("popup.forecastHour"), m.forecastHour);
  const d = m.detail;
  const sky = [d.temperature, d.sky].filter(Boolean).join(" · ");
  if (sky) fact(t("popup.conditions"), sky);
  if (d.elevation && !d.pass) fact(t("popup.elevation"), d.elevation);
  if (d.precip) fact(t("popup.precipChance"), d.precip);
  root.append(dl);
  if (d.night || d.lead) {
    const tags = el("div", "cp-popup__tags");
    if (d.night) tags.append(el("span", "lead-tag lead-tag--night", t("popup.afterDark")));
    if (d.lead) {
      const lead = el("span", "lead-tag", d.lead.text);
      if (d.lead.tip) lead.title = d.lead.tip;
      tags.append(lead);
    }
    root.append(tags);
  }
  if (d.advisories.length > 0) {
    const box = el("div", "cp-popup__adv");
    box.append(el("div", "cp-popup__adv-title", t("popup.advisories")));
    for (const c of d.advisories) {
      const row = el("p", `cp-popup__adv-row cp-popup__adv-row--${c.kind}`);
      row.append(el("strong", undefined, c.text), el("span", undefined, c.detail));
      box.append(row);
    }
    root.append(box);
  }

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

