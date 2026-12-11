import { type ReactNode, useId, useMemo, useState } from "react";
import type { RouteOption } from "../api/types";
import { t } from "../i18n";
import { formatAvgRisk, formatMilesNumber } from "../lib/format";
import { distanceUnit } from "../lib/units";
import { LEVEL_INFO, levelLabel } from "../lib/risk";
import { compositionSegments, scoreBreakdown } from "../lib/scoreBreakdown";
import { ChevronDownIcon } from "./icons";
import { track } from "../lib/track";

interface Props {
  route: RouteOption;
  /** The existing `Average risk 1.88 / 4 · Worst [Severe]` line; the button joins it on the same row. */
  children: ReactNode;
}

/**
 * "Why this score?" on a route card: a disclosure with miles x weight = points per level, the composition bar
 * and the division. Without numbers that add up to `avg_risk` (see lib/scoreBreakdown.ts) the card is left as it was.
 */
export function ScoreWhy({ route, children }: Props) {
  const breakdown = useMemo(() => scoreBreakdown(route), [route]);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (!breakdown) return <>{children}</>;
  const segments = compositionSegments(breakdown);
  return (
    <>
      <div className="card__avgrow">
        {children}
        <button type="button" className="why-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => { if (!open) track("why_opened"); setOpen((o) => !o); }}>
          {t("score.why")}
          <ChevronDownIcon size={14} className="why-toggle__chevron" />
        </button>
      </div>
      <div id={panelId} className="score-why" hidden={!open}>
        <div className="comp-bar" role="img" aria-label={segments.map((s) => s.label).join(", ")}>
          {segments.map((s) => (
            <span
              key={s.level}
              className={s.level === "moderate" ? "comp-bar__seg comp-bar__seg--moderate" : "comp-bar__seg"}
              style={{ flexGrow: s.share, backgroundColor: LEVEL_INFO[s.level].fill }}
            />
          ))}
        </div>
        <table className="score-table num">
          <caption className="sr-only">{t("score.caption", { id: route.id })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("score.col.level")}</th>
              <th scope="col">{t("score.col.miles")}</th>
              <th scope="col">{t("score.col.weight")}</th>
              <th scope="col">{t("score.col.points")}</th>
            </tr>
          </thead>
          <tbody>
            {breakdown.rows.map((r) => (
              <tr key={r.level} className={r.miles === 0 ? "is-zero" : r.weight >= 3 ? "is-strong" : undefined}>
                <th scope="row">
                  <span className="lvl">
                    <span className="lvl__dot" data-level={r.level} aria-hidden="true" />
                    {levelLabel(r.level)}
                  </span>
                </th>
                <td>{formatMilesNumber(r.miles)}</td>
                <td>{r.weight}</td>
                <td>{formatMilesNumber(r.points)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t("score.total")}</th>
              <td>{formatMilesNumber(breakdown.totalMiles)}</td>
              <td />
              <td>{formatMilesNumber(breakdown.totalPoints)}</td>
            </tr>
          </tfoot>
        </table>
        <p className="score-why__formula num">
          {t("score.formula", {
            points: formatMilesNumber(breakdown.totalPoints),
            miles: formatMilesNumber(breakdown.totalMiles),
            avg: formatAvgRisk(breakdown.avg),
            unit: distanceUnit(),
          })}
        </p>
        <p className="score-why__ranking">{t("score.ranking")}</p>
      </div>
    </>
  );
}
