import type { ApiWarning, Checkpoint, CheckpointReason, Recommendation, RecommendationMetric, RouteId } from "../api/types";
import { type MessageKey, t } from "../i18n";
import { NBSP, formatAvgRisk, formatDecimal, formatDuration, formatElevation, formatInteger, formatMiles, formatMilesNumber, formatRate } from "./format";
import { distanceUnit } from "./units";
import { levelLabel } from "./risk";

/**
 * The sentences the API used to write, built here from their data (`reason_data`, `reasons_data`, warning `code`
 * and `params`) in the active language. In English they read like the server's text. When a code is not one this
 * file knows (the API grew), the caller falls back to the API's own English text, shown as plain text.
 */

/* ---------------- checkpoint reasons ("Wind 28 mph (25–34 mph) → Moderate.") ---------------- */

const mph = (n: number): string => `${n}${NBSP}mph`;
const inHr = (n: number): string => `${formatRate(n)}${NBSP}in/hr`;

/** A band edge as the server prints it: wind whole mph, rain with two decimals, snow with one. */
const edge = (variable: "wind" | "rain" | "snow", n: number): string =>
  variable === "wind" ? String(n) : formatDecimal(n, variable === "rain" ? 2 : 1);

const rangeText = (variable: "wind" | "rain" | "snow", from: number, to: number): string => {
  const unit = variable === "wind" ? "mph" : "in/hr";
  return `${edge(variable, from)}\u2013${edge(variable, to)}${NBSP}${unit}`;
};

/** One reason as a sentence, or null for a code this version does not know. */
export function checkpointReasonLine(r: CheckpointReason): string | null {
  switch (r.code) {
    case "all_clear":
      return t("reason.cp.allClear");
    case "wind_band":
      return t("reason.cp.windBand", { value: mph(r.params.value), range: rangeText("wind", r.params.from, r.params.to), level: levelLabel(r.params.level) });
    case "wind_load_rule":
      return t("reason.cp.windLoad", {
        value: mph(r.params.value),
        range: rangeText("wind", r.params.from, r.params.to),
        weight: `${formatInteger(r.params.weight_lb)}${NBSP}lb`,
        over: `${formatInteger(r.params.over_lb)}${NBSP}lb`,
        level: levelLabel(r.params.level),
      });
    case "wind_no_travel_any_load":
      return t("reason.cp.windNoTravel", { value: mph(r.params.value) });
    case "precip_band":
      return t(r.params.variable === "rain" ? "reason.cp.rainBand" : "reason.cp.snowBand", {
        value: inHr(r.params.value),
        range: rangeText(r.params.variable, r.params.from, r.params.to),
        level: levelLabel(r.params.level),
      });
    case "precip_no_travel":
      return t(r.params.variable === "rain" ? "reason.cp.rainNoTravel" : "reason.cp.snowNoTravel", {
        value: inHr(r.params.value),
        over: `${edge(r.params.variable, r.params.over)}${NBSP}in/hr`,
      });
    default:
      return null;
  }
}

/** Every reason of a checkpoint, in the active language; the API's English line stands in for an unknown code. */
export function checkpointReasonLines(cp: Pick<Checkpoint, "reasons" | "reasons_data">): string[] {
  const data = cp.reasons_data ?? [];
  return cp.reasons.map((english, i) => {
    const d = data[i];
    return (d ? checkpointReasonLine(d) : null) ?? english;
  });
}

/* ---------------- the recommendation's reason ---------------- */

type Rec = Pick<Recommendation, "reason" | "reason_data">;

const METRIC_UNIT: Record<RecommendationMetric, "mi" | "score" | "min"> = {
  no_travel_mi: "mi",
  severe_mi: "mi",
  high_mi: "mi",
  avg_risk: "score",
  duration: "min",
  distance_mi: "mi",
};

/** A metric value as it is shown: miles with one decimal, risk with two, minutes as `8 h 05 min`. */
function metricValue(metric: RecommendationMetric, value: number): string {
  switch (METRIC_UNIT[metric]) {
    case "mi":
      return metric === "distance_mi" ? `${formatMilesNumber(value)}${NBSP}${distanceUnit()}` : formatMilesNumber(value);
    case "score":
      return formatAvgRisk(value);
    case "min":
      return formatDuration(value * 60);
  }
}

const and = (items: readonly string[]): string => {
  if (items.length <= 1) return items[0] ?? "";
  const head = items.slice(0, -1).join(", ");
  return t("format.and", { a: head, b: items[items.length - 1] as string });
};

const routePhrase = (ids: readonly RouteId[]): string =>
  ids.length === 1 ? t("reason.routeOne", { a: ids[0] as RouteId }) : t("reason.routeTwo", { a: ids[0] as RouteId, b: ids[1] as RouteId });

function comparison(metric: RecommendationMetric, winner: number, others: readonly { route_id: RouteId; value: number }[]): string {
  const [first, second] = others;
  if (!first) return "";
  if (!second) {
    return t("reason.cmpOne", { w: metricValue(metric, winner), a: metricValue(metric, first.value), x: first.route_id });
  }
  return t("reason.cmpTwo", {
    w: metricValue(metric, winner),
    a: metricValue(metric, first.value),
    x: first.route_id,
    b: metricValue(metric, second.value),
    y: second.route_id,
  });
}

/** The recommendation's reason as a sentence; the API's English text when the code or its data is not understood. */
export function recommendationReason(rec: Rec): string {
  const d = rec.reason_data;
  if (!d) return rec.reason;
  const p = d.params;
  let text: string | null = null;
  switch (d.code) {
    case "only_route":
      text = t("reason.only");
      break;
    case "tie":
      text = t("reason.tie", { routes: and([...p.tie_routes]), winner: p.winner });
      break;
    case "fewest_no_travel_miles":
      if (p.winner_value === 0) {
        const list = p.others.map((o) => t("reason.noTravelItem", { id: o.route_id, miles: `${formatMilesNumber(o.value)}${NBSP}${distanceUnit()}` })).join(", ");
        text = t("reason.noTravelAvoids", { winner: p.winner, list });
      } else if (p.winner_value !== null) {
        text = t("reason.noTravelEvery", { winner: p.winner, cmp: comparison("no_travel_mi", p.winner_value, p.others) });
      }
      break;
    case "fewest_severe_miles":
    case "fewest_high_miles":
    case "lowest_avg_risk":
    case "shortest_time":
    case "shortest_distance":
      if (p.metric !== null && p.winner_value !== null && p.others.length > 0) {
        text = t("reason.same", {
          equal: t(`reason.equal.${p.metric}` as MessageKey),
          routes: routePhrase(p.others.map((o) => o.route_id)),
          winner: p.winner,
          verdict: t(`reason.verdict.${p.metric}` as MessageKey),
          cmp: comparison(p.metric, p.winner_value, p.others),
        });
      }
      break;
    default:
      break;
  }
  if (text === null) return rec.reason;
  if (p.slower_min !== null && p.slower_min > 0) text += ` ${t("reason.slower", { duration: formatDuration(p.slower_min * 60) })}`;
  return text;
}

/* ---------------- warnings ---------------- */

/** A warning as a sentence; its English message when the code is not one this version knows. */
export function warningText(w: Pick<ApiWarning, "code" | "message" | "params">): string {
  switch (w.code) {
    case "fewer_than_three_routes":
      return w.params.count === 1 ? t("warning.fewer.one") : w.params.count === 2 ? t("warning.fewer.two") : w.message;
    case "no_safe_route":
      return t("warning.noSafeRoute");
    case "severe_on_recommended":
      return typeof w.params.severe_mi === "number" ? t("warning.severeOnRecommended", { distance: formatMiles(w.params.severe_mi) }) : w.message;
    case "weather_gap_filled":
      return t("warning.gapFilled");
    case "outside_us":
      return t("warning.outsideUs");
    case "elevation_unavailable":
      return t("warning.elevationUnavailable");
    case "all_routes_cross_pass":
      return typeof w.params.name === "string" && typeof w.params.elevation_ft === "number"
        ? t("warning.allRoutesCrossPass", { name: w.params.name, height: formatElevation(w.params.elevation_ft) })
        : w.message;
    default:
      return w.message;
  }
}
