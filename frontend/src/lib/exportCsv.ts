import type { PlanRequestEcho, PlanResponse } from "../api/types";
import { type MessageKey, t } from "../i18n";
import { advisoryCsvCell, routeChips } from "./advisories";
import { decidingVariables, explainCheckpoint } from "./explain";
import { checkpointReasonLines } from "./reasonText";
import { parseIso, utcToLocalString } from "./time";
import { isValidZone } from "./zoneMath";

/**
 * CSV and file names for the export menu. Pure.
 *
 * CSV-injection defence (OWASP "CSV Injection"): a TEXT cell whose first non-blank character is = + - @ (blanks: spaces,
 * no-break and zero-width spaces, line breaks; or whose first character is a tab, carriage return or line feed) gets a leading apostrophe, which spreadsheets show as plain text.
 * Numbers are written as numbers (a negative longitude is data, not a formula). Everything the API sends as text
 * (route names, reasons) is treated as hostile.
 */

export type CsvValue = string | number | boolean | null;

const FORMULA_START = /^[\s\u200b\u200c\u200d\ufeff]*[=+\-@]|^[\t\r\n]/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvCell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvRow(values: readonly CsvValue[]): string {
  return values.map(csvCell).join(",");
}

/** Column keys: the English names, which are also the catalog keys of the header (`csv.col.<name>`). */
export const CSV_COLUMNS = [
  "route",
  "recommended",
  "rank",
  "checkpoint",
  "mile",
  "latitude",
  "longitude",
  "eta_local",
  "time_zone",
  "eta_utc",
  "level",
  "deciding_variable",
  "wind_mph",
  "gust_mph",
  "rain_in_hr",
  "snow_in_hr",
  "load_rule",
  "forecast_hour_utc",
  "forecast_hour_filled",
  "reasons",
  "temp_f",
  "feels_like_f",
  "condition",
  "visibility_mi",
  "precip_probability",
  "elevation_ft",
  "high_point",
  "forecast_lead",
  "advisories",
] as const;

/** The header row in the active language. The values below it stay data (codes, ISO times, plain numbers). */
export function csvHeader(): string[] {
  return CSV_COLUMNS.map((c) => t(`csv.col.${c}` as MessageKey));
}

/** Every checkpoint of every route, one row each, CRLF separated, with a final CRLF. */
export function checkpointsCsv(plan: PlanResponse): string {
  const tz = plan.request.tz;
  const lines: string[] = [csvRow(csvHeader())];
  for (const route of [...plan.routes].sort((a, b) => a.rank - b.rank)) {
    const chips = routeChips(route, tz);
    for (const cp of route.checkpoints) {
      // Each checkpoint's time is on its own zone's clock (the column says which); `tz` of the plan is the origin's.
      const zone = cp.tz && isValidZone(cp.tz) ? cp.tz : tz;
      const why = explainCheckpoint(cp, plan.request.weight_lb);
      lines.push(
        csvRow([
          route.id,
          route.recommended,
          route.rank,
          cp.index + 1,
          cp.mile,
          cp.lat,
          cp.lon,
          utcToLocalString(parseIso(cp.eta_utc), zone),
          zone,
          cp.eta_utc,
          cp.level,
          why ? decidingVariables(why).join("+") : "",
          cp.weather.wind_mph,
          cp.weather.gust_mph,
          cp.weather.rain_in_hr,
          cp.weather.snow_in_hr,
          cp.load_rule,
          cp.weather.forecast_time_utc,
          cp.weather.filled,
          checkpointReasonLines(cp).join("; "),
          // Values as the API gives them (°F, miles, feet), whatever unit system the page shows.
          cp.weather.temp_f ?? null,
          cp.weather.feels_like_f ?? null,
          cp.weather.condition ?? null,
          cp.weather.visibility_mi ?? null,
          cp.weather.precip_probability ?? null,
          cp.elevation_ft ?? null,
          cp.high_point ? (cp.high_point.name ?? "high point") : "",
          cp.lead ?? null,
          advisoryCsvCell(chips, cp.mile),
        ]),
      );
    }
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Lowercase ASCII words joined by dashes, at most 24 characters; never empty. */
export function slug(text: string): string {
  const s = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return s || "place";
}

/** `route-plan_denver-co_salt-lake-city-ut_2026-12-10.csv`. */
export function csvFilename(request: Pick<PlanRequestEcho, "origin" | "destination" | "departure_local">, ext: "csv" | "json"): string {
  const date = /^\d{4}-\d{2}-\d{2}/.exec(request.departure_local)?.[0] ?? slug(request.departure_local);
  return `route-plan_${slug(request.origin.query)}_${slug(request.destination.query)}_${date}.${ext}`;
}
