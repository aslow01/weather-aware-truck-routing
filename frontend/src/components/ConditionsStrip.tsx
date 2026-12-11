import type { ConditionsNow, Place, PlanResponse, RouteOption } from "../api/types";
import { t, tp } from "../i18n";
import { freshnessText, isStale } from "../lib/freshness";
import { shortPlace } from "../lib/snapshot";
import { formatClockTime, parseIso } from "../lib/time";
import { nowText } from "../lib/weatherText";
import { warningText } from "../lib/reasonText";
import { AdvisoryChips } from "./AdvisoryChips";
import { RotateCwIcon, SpinnerIcon } from "./icons";

interface Props {
  plan: PlanResponse;
  /** The route on the map: its advisories are the chips at the foot of the strip. */
  route: RouteOption | null;
  /** The app's clock (server time running on), so the age is the same in the demo and live. */
  nowMs: number;
  refreshing: boolean;
  onRefresh(): void;
  /** A checkpoint popup is open: on a wide screen the strip steps aside so the popup is not under it. */
  tucked?: boolean;
}

function endText(place: Place, now: ConditionsNow | null | undefined, zone: string): string | null {
  if (!now) return null;
  const text = nowText(now);
  if (!text) return null;
  const name = shortPlace(place.query, place.label, place.lat, place.lon);
  if (now.source === "observed" && now.station) {
    // A thermometer reading says who read it and when: "Flagstaff now 25°F clear (KFLG 4:55 AM MST)".
    const at = parseIso(now.time_utc);
    const when = Number.isFinite(at) ? formatClockTime(at, zone) : "";
    return t("now.observed", { place: name, text, station: now.station, when });
  }
  return t("now.place", { place: name, text });
}

/** When the last route shown arrives, in ms (null when no route has an arrival). */
function lastArrivalMs(plan: PlanResponse): number | null {
  const times = plan.routes.map((r) => parseIso(r.arrival_utc)).filter((n) => Number.isFinite(n));
  return times.length ? Math.max(...times) : null;
}

/** The NWS part of the line: how many alerts, none, or why we cannot say. */
function nwsStatusText(plan: PlanResponse): string | null {
  const nws = plan.meta.nws;
  if (!nws) return null;
  switch (nws.status) {
    case "unavailable":
      return t("nws.status.unavailable");
    case "partial":
      return t("nws.status.partial");
    case "not_covered":
      return t("nws.status.notCovered");
    case "ok":
      return nws.alert_count === 0 ? t("nws.status.none") : tp("nws.status.ok", nws.alert_count);
  }
}

/**
 * Two quiet lines for the trip: the weather right now at both ends, and how old the forecast is with a Refresh. On a wide
 * screen it floats at the top of the map; on a phone it is the line between the verdict and the map.
 */
export function ConditionsStrip({ plan, route, nowMs, refreshing, onRefresh, tucked = false }: Props) {
  const origin = endText(plan.request.origin, plan.conditions_now?.origin, plan.request.tz);
  const destination = endText(plan.request.destination, plan.conditions_now?.destination, plan.routes[0]?.arrival_tz ?? plan.request.tz);
  const stale = isStale(plan.meta, nowMs);
  const nws = nwsStatusText(plan);
  const problem = plan.meta.nws?.status === "unavailable" || plan.meta.nws?.status === "partial";
  // What the forecast could not look at, and a pass that no route avoids: said where the driver looks, not in the footer.
  const elevationMissing = plan.warnings.some((w) => w.code === "elevation_unavailable");
  const sharedPass = plan.warnings.find((w) => w.code === "all_routes_cross_pass");
  return (
    <section className="cstrip" aria-label={t("fresh.region")} data-stale={stale || undefined} data-tucked={tucked || undefined}>
      {origin || destination ? (
        <p className="cstrip__now num">
          {origin ? <span>{origin}</span> : null}
          {destination ? <span>{destination}</span> : null}
        </p>
      ) : null}
      <p className="cstrip__fresh">
        <span>{freshnessText(plan.meta, nowMs, { lastArrivalMs: lastArrivalMs(plan), zone: plan.request.tz })}</span>
        {stale ? <span className="cstrip__stale">{t("fresh.stale")}</span> : null}
        {nws ? <span className={problem ? "cstrip__nws cstrip__nws--problem" : "cstrip__nws"}>{nws}</span> : null}
        <button type="button" className="cstrip__refresh" aria-label={t("fresh.refreshName")} aria-disabled={refreshing || undefined} onClick={() => !refreshing && onRefresh()}>
          {refreshing ? <SpinnerIcon size={12} /> : <RotateCwIcon size={12} />}
          {refreshing ? t("fresh.refreshing") : t("fresh.refresh")}
        </button>
      </p>
      {elevationMissing ? <p className="cstrip__warn">{t("strip.elevationMissing")}</p> : null}
      {sharedPass ? <p className="cstrip__warn cstrip__warn--info">{warningText(sharedPass)}</p> : null}
      {route ? <AdvisoryChips route={route} zone={plan.request.tz} max={2} /> : null}
    </section>
  );
}
