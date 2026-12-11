/**
 * Words for the weather a checkpoint reads besides the three scored variables: temperature, sky, visibility,
 * forecast age. Pure; every sentence is built from catalog keys. None of this changes a level or a score.
 */
import type { CheckpointWeather, ConditionKey, ConditionsNow, LeadTag, RouteOption } from "../api/types";
import { hasKey, t, tk } from "../i18n";
import { formatRateWithUnit, formatTemp, formatVisibility } from "./format";
import { type Rates, precipKind, precipRate, softenedCondition } from "./precip";

/** Increasing hazard for a truck, the same order the server uses to pick the worse of two hours. */
export const CONDITION_ORDER: readonly ConditionKey[] = [
  "clear",
  "partly_cloudy",
  "overcast",
  "drizzle",
  "rain_light",
  "fog",
  "rain",
  "snow_light",
  "freezing_fog",
  "rain_heavy",
  "freezing_drizzle",
  "snow",
  "freezing_rain",
  "snow_heavy",
  "thunderstorm",
];

export function conditionRank(key: ConditionKey | null | undefined): number {
  return key ? CONDITION_ORDER.indexOf(key) : -1;
}

/** An unknown key (the API grew) is shown as its words, never as an empty cell. */
export function conditionLabel(key: ConditionKey): string {
  const catalogKey = tk("cond", key);
  return hasKey(catalogKey) ? t(catalogKey) : key.replaceAll("_", " ");
}

/** `Heavy snow (1.25 in/hr)`; the label softened when the measured rate says less (or more); just the label for a dry sky or an unknown rate. */
export function precipLabel(key: ConditionKey, rates: Rates): string {
  const shown = softenedCondition(key, rates);
  const kind = precipKind(shown);
  const rate = kind ? precipRate(kind, rates) : null;
  return rate === null ? conditionLabel(shown) : `${conditionLabel(shown)} (${formatRateWithUnit(rate)})`;
}

/** Feels-like is worth saying only when it differs enough to matter (wind chill, damp cold). */
const FEELS_MIN_GAP_F = 3;

/** `28°F (feels 19°F)`; the feels-like part only when it differs by 3 °F or more. Null without a temperature. */
export function temperatureText(tempF: number | null | undefined, feelsF: number | null | undefined): string | null {
  if (tempF === null || tempF === undefined) return null;
  const base = formatTemp(tempF);
  if (feelsF === null || feelsF === undefined || Math.abs(feelsF - tempF) < FEELS_MIN_GAP_F) return base;
  return `${base} (${t("weather.feels", { temp: formatTemp(feelsF) })})`;
}

/** `Vis 0.3 mi`; null when the visibility is not reduced (the server sends null at 10 mi or more). */
export function visibilityText(mi: number | null | undefined): string | null {
  return mi === null || mi === undefined ? null : t("weather.vis", { dist: formatVisibility(mi) });
}

/** The two short pieces the table shows on separate lines: temperature, then sky and visibility. */
export interface WeatherLine {
  temperature: string | null;
  sky: string | null;
}

type LineInput = Pick<CheckpointWeather, "temp_f" | "feels_like_f" | "condition" | "visibility_mi"> & Rates;

export function weatherLines(w: LineInput): WeatherLine {
  const sky = [w.condition ? precipLabel(w.condition, w) : null, visibilityText(w.visibility_mi)].filter(Boolean).join(" · ");
  return { temperature: temperatureText(w.temp_f, w.feels_like_f), sky: sky || null };
}

/** One line: `28°F (feels 19°F) · Heavy snow · Vis 0.3 mi`; null when the provider sent nothing of it. */
export function weatherLine(w: LineInput): string | null {
  const l = weatherLines(w);
  const text = [l.temperature, l.sky].filter(Boolean).join(" · ");
  return text || null;
}

/**
 * The worst sky over a route's checkpoints (by the label the page will show, so a softened one ranks as what it now
 * says; the highest rate breaks a tie) and the coldest temperature: the first screen shows only those two.
 */
export function routeWeatherGlance(route: Pick<RouteOption, "checkpoints">): { coldestF: number | null; worst: ConditionKey | null; worstRates: Rates } {
  let coldest: number | null = null;
  let worst: ConditionKey | null = null;
  let worstRates: Rates = {};
  const rateOf = (key: ConditionKey, r: Rates): number => {
    const kind = precipKind(key);
    return kind ? (precipRate(kind, r) ?? 0) : 0;
  };
  for (const c of route.checkpoints) {
    const temp = c.weather.temp_f;
    if (typeof temp === "number" && (coldest === null || temp < coldest)) coldest = temp;
    const raw = c.weather.condition;
    if (!raw) continue;
    const cond = softenedCondition(raw, c.weather);
    const higher = conditionRank(cond) > conditionRank(worst);
    if (higher || (cond === worst && worst !== null && rateOf(cond, c.weather) > rateOf(worst, worstRates))) {
      worst = cond;
      worstRates = { rain_in_hr: c.weather.rain_in_hr, snow_in_hr: c.weather.snow_in_hr };
    }
  }
  return { coldestF: coldest, worst, worstRates };
}

/** `Coldest 22°F · Heavy snow (0.10 in/hr)` for the card; null when no checkpoint has either. */
export function glanceText(route: Pick<RouteOption, "checkpoints">): string | null {
  const g = routeWeatherGlance(route);
  const parts = [g.coldestF === null ? null : t("weather.coldest", { temp: formatTemp(g.coldestF) }), g.worst ? precipLabel(g.worst, g.worstRates) : null];
  const text = parts.filter(Boolean).join(" · ");
  return text || null;
}

/** `23°F snow` style line for one end of the trip. */
export function nowText(now: Pick<ConditionsNow, "temp_f" | "feels_like_f" | "condition" | "visibility_mi">): string | null {
  const parts = [now.temp_f === null ? null : formatTemp(now.temp_f), now.condition ? conditionLabel(now.condition).toLowerCase() : null];
  const text = parts.filter(Boolean).join(" ");
  return text || null;
}

/** Forecast age tag: nothing for `normal`, `Trend` from 24 to 72 h, `Outlook` beyond. */
export function leadTagText(lead: LeadTag | undefined): string | null {
  return lead === "trend" ? t("lead.trend") : lead === "outlook" ? t("lead.outlook") : null;
}

export function leadTagTip(lead: LeadTag | undefined): string | null {
  return lead === "trend" ? t("lead.trendTip") : lead === "outlook" ? t("lead.outlookTip") : null;
}
