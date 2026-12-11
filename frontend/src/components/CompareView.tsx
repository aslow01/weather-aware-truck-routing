import { useMemo, useState } from "react";
import type { RouteId } from "../api/types";
import { t, tp } from "../i18n";
import { useLocale } from "../i18n/useLocale";
import { type RouteMetrics, defaultRoutePair, metricDeltas, routeMetrics, topLevels } from "../lib/compare";
import { NBSP, formatAvgRisk, formatDuration, formatMiles, formatMilesNumber, formatUsd, formatWeight } from "../lib/format";
import { distanceUnit } from "../lib/units";
import { LEVELS, levelLabel } from "../lib/risk";
import { type PlanSnapshot, type SnapRoute, recommendedRoute, tripTitle } from "../lib/snapshot";
import { formatClockTime, formatDateTime, parseIso } from "../lib/time";
import { DialogShell } from "./DialogShell";
import { LevelBadge } from "./LevelDot";

export type CompareSource =
  | { mode: "routes"; plan: PlanSnapshot }
  | { mode: "plans"; plans: [PlanSnapshot, PlanSnapshot] };

interface Props {
  source: CompareSource;
  /** Estimated trip cost of a route, USD; null (or absent) hides the cost row. */
  costOf?: (plan: PlanSnapshot, route: SnapRoute) => number | null;
  onClose(): void;
}

const MINUS = "−";

function signed(n: number, text: string): string {
  if (n === 0) return "0";
  return `${n < 0 ? MINUS : "+"}${text}`;
}


function Bar({ metrics }: { metrics: RouteMetrics }) {
  const total = LEVELS.reduce((sum, l) => sum + metrics.milesByLevel[l], 0) || 1;
  return (
    <span className="cbar" aria-hidden="true">
      {LEVELS.map((l) =>
        metrics.milesByLevel[l] > 0 ? <span key={l} className="cbar__seg" data-level={l} style={{ flexGrow: metrics.milesByLevel[l] / total }} /> : null,
      )}
    </span>
  );
}

function topText(metrics: RouteMetrics): string {
  const top = topLevels(metrics.milesByLevel, 2);
  if (top.length === 0) return t("compare.allLow");
  return top.map((x) => `${levelLabel(x.level)} ${formatMilesNumber(x.miles)}${NBSP}${distanceUnit()}`).join(" · ");
}

function stopsText(m: RouteMetrics): string {
  const parts: string[] = [];
  if (m.breaks > 0) parts.push(tp("compare.breaks", m.breaks));
  if (m.rests > 0) parts.push(tp("compare.rests", m.rests));
  return parts.length > 0 ? parts.join(", ") : t("compare.noStops");
}

interface Column {
  title: string;
  plan: PlanSnapshot;
  route: SnapRoute;
  metrics: RouteMetrics;
}

/** Two routes of the plan on screen, or the recommended route of two saved plans, side by side. */
export function CompareView({ source, costOf, onClose }: Props) {
  const plan0 = source.mode === "routes" ? source.plan : source.plans[0];
  const pair = useMemo(() => (source.mode === "routes" ? defaultRoutePair(source.plan) : null), [source]);
  const [ids, setIds] = useState<[RouteId, RouteId]>(pair ?? ["A", "B"]);

  const locale = useLocale();
  const columns: Column[] = useMemo(() => {
    const cost = (p: PlanSnapshot, r: SnapRoute) => costOf?.(p, r) ?? null;
    if (source.mode === "routes") {
      return ids.flatMap((id) => {
        const route = source.plan.routes.find((r) => r.id === id);
        if (!route) return [];
        const title = t("common.route", { id });
        return [
          {
            title: id === source.plan.recommended ? t("compare.recommended", { route: title }) : title,
            plan: source.plan,
            route,
            metrics: routeMetrics(route, cost(source.plan, route)),
          },
        ];
      });
    }
    return source.plans.flatMap((p) => {
      const route = recommendedRoute(p);
      return route ? [{ title: tripTitle(p), plan: p, route, metrics: routeMetrics(route, cost(p, route)) }] : [];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the titles are written in the active language
  }, [source, ids, costOf, locale]);

  const [a, b] = columns;
  const deltas = a && b ? metricDeltas(a.metrics, b.metrics) : null;
  const showCost = columns.some((c) => c.metrics.estCost !== null);
  const tz = plan0.tz;

  const swap = (index: 0 | 1, id: RouteId) => setIds((cur) => (index === 0 ? [id, cur[1]] : [cur[0], id]));

  const row = (label: string, cell: (c: Column, i: number) => React.ReactNode, key: string) => (
    <tr key={key}>
      <th scope="row">{label}</th>
      {columns.map((c, i) => (
        <td key={i}>{cell(c, i)}</td>
      ))}
    </tr>
  );

  return (
    <DialogShell
      kind="dialog"
      title={source.mode === "routes" ? t("compare.routes") : t("compare.plans")}
      closeLabel={t("compare.close")}
      subtitle={source.mode === "routes" ? `${tripTitle(plan0)} · ${formatDateTime(parseIso(plan0.departure_utc), tz)}` : t("compare.plansNote")}
      onClose={onClose}
    >
      <table className="compare">
        <thead>
          <tr>
            <td />
            {columns.map((c, i) => (
              <th key={i} scope="col" className="compare__head">
                {source.mode === "routes" ? (
                  <>
                    <select
                      className="compare__select"
                      aria-label={t("compare.columnLabel", { n: i + 1 })}
                      value={c.route.id}
                      onChange={(e) => swap(i === 0 ? 0 : 1, e.target.value as RouteId)}
                    >
                      {source.plan.routes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {t("common.route", { id: r.id })}
                          {r.id === source.plan.recommended ? " ★" : ""}
                        </option>
                      ))}
                    </select>
                    {c.route.id === source.plan.recommended ? <span className="compare__tag">{t("card.recommended")}</span> : null}
                  </>
                ) : (
                  <span>{c.title}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {source.mode === "plans"
            ? [
                row(t("compare.row.recommended"), (c) => t("common.route", { id: c.plan.recommended }), "rec"),
                row(t("compare.row.departure"), (c) => formatDateTime(parseIso(c.plan.departure_utc), c.plan.tz), "dep"),
                row(t("compare.row.weight"), (c) => formatWeight(c.plan.weight_lb), "weight"),
              ]
            : null}
          {row(t("compare.row.worst"), (c) => <LevelBadge level={c.metrics.worst} />, "worst")}
          {row(
            t("compare.row.risk"),
            (c) => (
              <>
                <Bar metrics={c.metrics} />
                <span className="compare__sub">{topText(c.metrics)}</span>
              </>
            ),
            "risk",
          )}
          {row(
            t("compare.row.avg"),
            (c, i) => (
              <>
                <span className="num">
                  {formatAvgRisk(c.metrics.avgRisk)}
                  {NBSP}/{NBSP}4
                </span>
                {i === 1 && deltas && deltas.avgRisk !== 0 ? <span className="compare__sub num">{signed(deltas.avgRisk, Math.abs(deltas.avgRisk).toFixed(2))}</span> : null}
              </>
            ),
            "avg",
          )}
          {row(
            t("compare.row.time"),
            (c, i) => (
              <>
                <span className="num">{formatDuration(c.metrics.durationS)}</span>
                {i === 1 && deltas && deltas.durationS !== 0 ? (
                  <span className="compare__sub num">{signed(deltas.durationS, formatDuration(Math.abs(deltas.durationS)))}</span>
                ) : null}
              </>
            ),
            "time",
          )}
          {row(
            t("compare.row.distance"),
            (c, i) => (
              <>
                <span className="num">{formatMiles(c.metrics.distanceMi)}</span>
                {i === 1 && deltas && Math.abs(deltas.distanceMi) >= 0.05 ? (
                  <span className="compare__sub num">{signed(deltas.distanceMi, formatMiles(Math.abs(deltas.distanceMi)))}</span>
                ) : null}
              </>
            ),
            "distance",
          )}
          {row(t("compare.row.arrives"), (c) => <span className="num">{formatClockTime(parseIso(c.metrics.arrivalUtc), c.plan.tz)}</span>, "arrives")}
          {showCost
            ? row(
                t("compare.row.cost"),
                (c, i) =>
                  c.metrics.estCost === null ? (
                    "—"
                  ) : (
                    <>
                      <span className="num">{formatUsd(c.metrics.estCost)}</span>
                      {i === 1 && deltas?.estCost != null && deltas.estCost !== 0 ? (
                        <span className="compare__sub num">{signed(deltas.estCost, formatUsd(Math.abs(deltas.estCost)))}</span>
                      ) : null}
                    </>
                  ),
                "cost",
              )
            : null}
          {row(t("compare.row.stops"), (c) => stopsText(c.metrics), "stops")}
        </tbody>
      </table>
      <p className="compare__rule">{t("compare.rule")}</p>
    </DialogShell>
  );
}
