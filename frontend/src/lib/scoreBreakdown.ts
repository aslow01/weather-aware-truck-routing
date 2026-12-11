import type { RiskLevel, RouteOption, ScoreRow } from "../api/types";
import { t } from "../i18n";
import { formatMilesNumber } from "./format";
import { distanceUnit } from "./units";
import { LEVELS, levelLabel } from "./risk";

/**
 * "Why this score?": average risk = sum(miles at a level x level weight) / total miles.
 * The numbers come from the route's `score_breakdown` (the server's); if it is missing or malformed they are rebuilt from
 * `miles_by_level`, but only when that reproduces `avg_risk` to the cent. Otherwise there is no table,
 * because an explanation that does not add up to the number on the card is worse than none.
 */

export interface ScoreBreakdown {
  rows: ScoreRow[];
  totalMiles: number;
  totalPoints: number;
  /** The route's `avg_risk`, as the server rounded it. */
  avg: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

function validServerRows(rows: unknown): ScoreRow[] | null {
  if (!Array.isArray(rows) || rows.length !== LEVELS.length) return null;
  const out: ScoreRow[] = [];
  for (let i = 0; i < LEVELS.length; i++) {
    const r = rows[i] as Partial<ScoreRow> | null;
    if (!r || r.level !== LEVELS[i] || r.weight !== i) return null;
    if (![r.miles, r.points].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return null;
    out.push({ level: LEVELS[i] as RiskLevel, miles: r.miles as number, weight: i, points: r.points as number });
  }
  return out;
}

export function scoreBreakdown(route: RouteOption): ScoreBreakdown | null {
  const { summary } = route;
  const sb = route.score_breakdown as Partial<RouteOption["score_breakdown"]> | undefined;
  const server = validServerRows(sb?.levels);
  if (server) {
    const totalMiles = round1(server.reduce((s, r) => s + r.miles, 0));
    const sum = round1(server.reduce((s, r) => s + r.points, 0));
    const totalPoints = typeof sb?.points_total === "number" && Number.isFinite(sb.points_total) ? sb.points_total : sum;
    const avg = typeof sb?.avg_risk === "number" && Number.isFinite(sb.avg_risk) ? sb.avg_risk : summary.avg_risk;
    return totalMiles > 0 ? { rows: server, totalMiles, totalPoints, avg } : null;
  }
  const rows: ScoreRow[] = LEVELS.map((level, weight) => {
    const miles = summary.miles_by_level[level];
    return { level, miles, weight: weight as ScoreRow["weight"], points: round1(miles * weight) };
  });
  const totalMiles = round1(rows.reduce((s, r) => s + r.miles, 0));
  const totalPoints = round1(rows.reduce((s, r) => s + r.points, 0));
  if (!(totalMiles > 0)) return null;
  if ((totalPoints / totalMiles).toFixed(2) !== summary.avg_risk.toFixed(2)) return null;
  return { rows, totalMiles, totalPoints, avg: summary.avg_risk };
}

export interface CompositionSegment {
  level: RiskLevel;
  /** 0..1 of the route's miles. */
  share: number;
  /** `Low 370.2 mi`, for the bar's text alternative. */
  label: string;
}

/** One segment per level with miles, ordered Low to No Travel. */
export function compositionSegments(b: ScoreBreakdown): CompositionSegment[] {
  return b.rows
    .filter((r) => r.miles > 0)
    .map((r) => ({
      level: r.level,
      share: r.miles / b.totalMiles,
      label: t("score.barLabel", { level: levelLabel(r.level), miles: formatMilesNumber(r.miles), unit: distanceUnit() }),
    }));
}
