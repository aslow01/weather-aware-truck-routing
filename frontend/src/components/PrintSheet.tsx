import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { PlanResponse, RouteId, RouteOption } from "../api/types";
import { t } from "../i18n";
import { computeCosts, formatUsd } from "../lib/cost";
import { explainCheckpoint } from "../lib/explain";
import { decidingLabel } from "../lib/explainText";
import { advisoryCsvCell, routeChips } from "../lib/advisories";
import { formatAvgRisk, formatDecimal, formatDuration, formatMileMarker, formatMiles, formatMilesNumber, formatRateNumber, formatSpeedNumber, formatWeight } from "../lib/format";
import { freshnessText } from "../lib/freshness";
import { arrivalZone, zoneAtMile } from "../lib/planZone";
import { crossedStates, passLine } from "../lib/roads";
import { rateUnit, speedUnit } from "../lib/units";
import { weatherLine } from "../lib/weatherText";
import { isValidZone } from "../lib/zoneMath";
import { recommendationReason, warningText } from "../lib/reasonText";
import { levelLabel } from "../lib/risk";
import { interleaveStops, stopTitle, stopWhen } from "../lib/stops";
import { formatDateTime, formatTableEta, parseIso, zoneAbbr } from "../lib/time";
import { isCoordinates } from "../lib/validation";
import { AssumptionsNote } from "./AssumptionsNote";
import { bannerVariant } from "./RecommendationBanner";
import { RiskStrip } from "./RiskStrip";
import { useCostAssumptions } from "./useCost";

interface Props {
  plan: PlanResponse;
  /** The route whose stops and checkpoint table are printed (the one on the map); the recommended route if none. */
  routeId: RouteId | null;
  demo: boolean;
}

const place = (p: PlanResponse["request"]["origin"]) => (isCoordinates(p.query.trim()) ? `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}` : p.label);

/** True while the browser prints: Ctrl+P and the Export menu both fire `beforeprint`; the sheet exists only for that moment. */
export function usePrinting(): boolean {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    // flushSync: the browser lays the page out right after the event, so the sheet must already be in the DOM.
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
  return printing;
}

/**
 * The plan as a dispatch sheet for `window.print()` and "Save as PDF". It is rendered only while printing, so the
 * screen (and screen readers, and tests) never see a second copy of the page; on paper everything else is hidden
 * (styles-print.css). The map does not print: the risk strips carry the picture.
 */
export function PrintSheet(props: Props) {
  return usePrinting() ? <PrintSheetBody {...props} /> : null;
}

function PrintSheetBody({ plan, routeId, demo }: Props) {
  const cost = useCostAssumptions();
  const tz = plan.request.tz;
  const ranked = [...plan.routes].sort((a, b) => a.rank - b.rank);
  const costs = computeCosts(ranked, cost);
  const shown: RouteOption | undefined = ranked.find((r) => r.id === (routeId ?? plan.recommendation.route_id)) ?? ranked[0];
  const variant = bannerVariant(plan);
  const warning = plan.warnings.find((w) => w.code === "no_safe_route" || w.code === "severe_on_recommended");
  const recommended = plan.routes.find((r) => r.id === plan.recommendation.route_id);
  const abbr = shown ? zoneAbbr(parseIso(shown.departure_utc), tz) : "";
  const chips = shown ? routeChips(shown, tz) : [];
  const states = crossedStates(shown ? [shown] : []);

  return (
    <div className="print-sheet">
      <header className="print-head">
        <p className="print-head__app">
          <span>
            {t("print.title")} · {t("print.app")}
          </span>
          {demo ? <span className="print-pill">{t("print.demo")}</span> : null}
        </p>
        <h1 className="print-head__trip">
          {place(plan.request.origin)} → {place(plan.request.destination)}
        </h1>
        <p className="print-head__meta">
          {t("print.departs", {
            datetime: formatDateTime(parseIso(plan.request.departure_utc), tz),
            weight: formatWeight(plan.request.weight_lb),
            interval: plan.request.interval_mi,
          })}
        </p>
        <p className="print-head__generated">{t("print.generated", { datetime: formatDateTime(parseIso(plan.meta.generated_at), tz) })}</p>
      </header>

      <section className="print-block print-verdict">
        <p className="print-label">{t("print.recommendation")}</p>
        <h2>{variant === "blocked" ? t("print.headlineBlocked") : t("print.headline", { id: plan.recommendation.route_id })}</h2>
        {recommended ? (
          <p className="print-verdict__facts num">
            {formatDuration(recommended.duration_s)} · {formatMiles(recommended.distance_mi)} · {formatDateTime(parseIso(recommended.arrival_utc), arrivalZone(recommended, tz))}
          </p>
        ) : null}
        <p>{recommendationReason(plan.recommendation)}</p>
        {warning ? <p className="print-callout">{warningText(warning)}</p> : null}
        {chips.length > 0 ? (
          <div className="print-adv">
            <p className="print-label">{t("print.advisories")} · {t("cost.route", { id: shown?.id ?? "" })}</p>
            <ul>
              {chips.map((c) => (
                <li key={c.id}>
                  <strong>{c.text}</strong>. {c.detail}
                </li>
              ))}
            </ul>
            <p className="print-note">{t("adv.note")}</p>
          </div>
        ) : null}
      </section>

      <section className="print-block">
        <h2>{t("print.routes")}</h2>
        <table className="print-table num">
          <thead>
            <tr>
              <th scope="col">{t("print.col.rank")}</th>
              <th scope="col">{t("print.col.route")}</th>
              <th scope="col">{t("print.col.time")}</th>
              <th scope="col">{t("print.col.miles")}</th>
              <th scope="col">{t("print.col.low")}</th>
              <th scope="col">{t("print.col.moderate")}</th>
              <th scope="col">{t("print.col.high")}</th>
              <th scope="col">{t("print.col.severe")}</th>
              <th scope="col">{t("print.col.noTravel")}</th>
              <th scope="col">{t("print.col.avg")}</th>
              <th scope="col">{t("print.col.worst")}</th>
              <th scope="col">{t("print.col.cost")}</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((r) => {
              const m = r.summary.miles_by_level;
              const c = costs.find((x) => x.id === r.id);
              return (
                <tr key={r.id}>
                  <td>{r.rank}</td>
                  <th scope="row">
                    {r.id}
                    {r.recommended ? " ★" : ""}
                  </th>
                  <td>{formatDuration(r.duration_s)}</td>
                  <td>{formatMilesNumber(r.distance_mi)}</td>
                  <td>{formatMilesNumber(m.low)}</td>
                  <td>{formatMilesNumber(m.moderate)}</td>
                  <td>{formatMilesNumber(m.high)}</td>
                  <td>{formatMilesNumber(m.severe)}</td>
                  <td>{formatMilesNumber(m.no_travel)}</td>
                  <td>{formatAvgRisk(r.summary.avg_risk)}</td>
                  <td>
                    <span className={`badge badge--${r.summary.max_level}`}>{levelLabel(r.summary.max_level)}</span>
                  </td>
                  <td>{c ? formatUsd(c.total) : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="print-note">
          {t("print.costNote", { diesel: formatDecimal(cost.diesel, 2), mpg: formatDecimal(cost.mpg, 0, 1), pay: formatDecimal(cost.pay, 0, 2), delay: formatDecimal(cost.delay, 0, 2) })} {t("cost.note")}
        </p>
        <div className="print-strips">
          {ranked.map((r) => (
            <div key={r.id} className="print-strips__row">
              <span className="print-strips__label">{t("cost.route", { id: r.id })}</span>
              <RiskStrip route={r} />
            </div>
          ))}
        </div>
      </section>

      {shown ? (
        <section className="print-block print-stops">
          <h2>
            {t("print.stops")} · {t("cost.route", { id: shown.id })}
          </h2>
          {shown.stops.length === 0 ? (
            <p>{t("print.noStops")}</p>
          ) : (
            <ul>
              {shown.stops.map((s) => (
                <li key={s.start_utc}>
                  <strong>{stopTitle(s)}</strong> · {stopWhen(s, tz, abbr)} · {t("print.col.mile")} {formatMileMarker(s.mile)}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {shown ? (
        <section className="print-block print-checkpoints">
          <h2>{t("print.checkpoints", { id: shown.id })}</h2>
          <table className="print-table num">
            <thead>
              <tr>
                <th scope="col">{t("print.col.mile")}</th>
                <th scope="col">
                  {t("print.col.eta")} ({abbr})
                </th>
                <th scope="col">{t("print.col.level")}</th>
                <th scope="col">{t("cp.col.conditions")}</th>
                <th scope="col">{t("print.col.wind", { unit: speedUnit() })}</th>
                <th scope="col">{t("print.col.rain", { unit: rateUnit() })}</th>
                <th scope="col">{t("print.col.snow", { unit: rateUnit() })}</th>
              </tr>
            </thead>
            <tbody>
              {interleaveStops(shown.checkpoints, shown.stops).map((row) =>
                row.kind === "stop" ? (
                  <tr key={`stop-${row.stop.start_utc}`} className="print-table__stop">
                    <td colSpan={7}>
                      {stopTitle(row.stop)} · {stopWhen(row.stop, zoneAtMile(shown, row.stop.mile, tz), abbr)} · {t("print.col.mile")} {formatMileMarker(row.stop.mile)}
                    </td>
                  </tr>
                ) : (
                  <tr key={row.checkpoint.index}>
                    <th scope="row">{formatMileMarker(row.checkpoint.mile)}</th>
                    <td>{formatTableEta(parseIso(row.checkpoint.eta_utc), row.checkpoint.tz && isValidZone(row.checkpoint.tz) ? row.checkpoint.tz : tz, abbr)}</td>
                    <td>
                      <span className="print-dot" data-level={row.checkpoint.level} />
                      {levelLabel(row.checkpoint.level)}
                      {(() => {
                        const why = decidingLabel(explainCheckpoint(row.checkpoint, plan.request.weight_lb));
                        return why ? ` · ${why}` : "";
                      })()}
                    </td>
                    <td>
                      {[weatherLine(row.checkpoint.weather), row.checkpoint.high_point ? passLine(row.checkpoint.high_point, row.checkpoint.weather.freezing_level_ft, row.checkpoint.weather.temp_f) : null, advisoryCsvCell(chips, row.checkpoint.mile) || null]
                        .filter(Boolean)
                        .join(" · ")}
                    </td>
                    <td>{formatSpeedNumber(row.checkpoint.weather.wind_mph)}</td>
                    <td>{formatRateNumber(row.checkpoint.weather.rain_in_hr)}</td>
                    <td>{formatRateNumber(row.checkpoint.weather.snow_in_hr)}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </section>
      ) : null}

      <footer className="print-foot">
        <p className="print-label">{t("print.sources")}</p>
        <p>{freshnessText(plan.meta, Date.parse(plan.meta.generated_at))}</p>
        {states.length > 0 ? (
          <p>
            {t("print.closures")} {states.map((st) => `${st.name}: ${st.road_info_url.replace(/^https:\/\//, "")}`).join(" · ")}
          </p>
        ) : null}
        <p>
          {plan.meta.sources.routing} · {plan.meta.sources.geocoding} · {plan.meta.sources.weather}
        </p>
        <AssumptionsNote />
        <p className="print-link">
          {t("print.open")} {window.location.href}
        </p>
      </footer>
    </div>
  );
}
