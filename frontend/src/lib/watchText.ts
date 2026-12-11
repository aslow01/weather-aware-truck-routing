/** Words for a forecast change: one place, so the strip, the panel, the toast and the notification say the same. */
import { t, tp } from "../i18n";
import { formatDecimal, formatMileMarker, formatRateNumber, formatSpeedNumber } from "./format";
import { isMetric, rateUnit, speedUnit } from "./units";
import { levelLabel } from "./risk";
import type { Variable } from "./snapshot";
import { type CheckpointChange, type PlanDiff, summaryFacts } from "./watch";

export function formatValue(variable: Variable, value: number): string {
  if (variable === "wind") return formatSpeedNumber(Math.round(value));
  if (isMetric()) return formatRateNumber(value);
  return formatDecimal(value, 0, 2);
}

export function variableText(variable: Variable): string {
  return t(`watch.var.${variable}`);
}

export const unitText = (variable: Variable): string => (variable === "wind" ? speedUnit() : rateUnit());

/** `Route B · mile 150: High → Severe` */
export function changeTitle(c: CheckpointChange): string {
  return t("alerts.cpChange", { id: c.routeId, mile: formatMileMarker(c.mile), from: levelLabel(c.from), to: levelLabel(c.to) });
}

/** `snow 1.9 → 2.4 in/hr` */
export function changeDetail(c: CheckpointChange): string {
  return t("alerts.valueChange", {
    variable: variableText(c.variable),
    from: formatValue(c.variable, c.fromValue),
    to: formatValue(c.variable, c.toValue),
    unit: unitText(c.variable),
  });
}

export function recommendationText(diff: PlanDiff): string {
  return diff.recommendation.changed
    ? t("alerts.recNow", { new: diff.recommendation.to, old: diff.recommendation.from })
    : t("alerts.recSame");
}

/** `2 checkpoints worse, 1 better on Route B.`; null when no checkpoint changed. */
export function countsText(diff: PlanDiff): string | null {
  const f = summaryFacts(diff);
  if (!f) return null;
  if (f.worse > 0 && f.better > 0) return tp("alerts.mixed", f.worse, { better: f.better, id: f.routeId });
  if (f.worse > 0) return tp("alerts.worseOnly", f.worse, { id: f.routeId });
  return tp("alerts.betterOnly", f.better, { id: f.routeId });
}

export function leadText(kind: PlanDiff["kind"], time: string): string {
  if (kind === "recommendation") return t("alerts.lead.recChanged", { time });
  if (kind === "better") return t("alerts.lead.better", { time });
  return t("alerts.lead.worse", { time });
}

/** The first line of the toast and of the browser notification. */
export function toastLine(diff: PlanDiff): string {
  if (diff.recommendation.changed) return recommendationText(diff);
  const first = diff.changes[0];
  return first ? t("toast.line", { change: changeTitle(first) }) : t("alerts.lead.worse", { time: "" }).trim();
}
