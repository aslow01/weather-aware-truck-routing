import { useEffect, useState } from "react";
import { t } from "../i18n";
import { checkpointAtMile, driverStatus, nextHighPoint, nextStop, nextWindow, restOfTrip } from "../lib/driver";
import { chipsInSpan, routeChips } from "../lib/advisories";
import { zoneAtMile } from "../lib/planZone";
import { passTitle } from "../lib/roads";
import { weatherLines } from "../lib/weatherText";
import type { FleetTrip } from "../lib/fleet";
import { formatDuration, formatMileMarker, formatMiles } from "../lib/format";
import { levelLabel } from "../lib/risk";
import { recommendedRoute, tripTitle, worstLevel } from "../lib/snapshot";
import { formatClockOnly, formatClockTime, formatDateTime, zonedParts } from "../lib/time";
import { formatValue, unitText, variableText } from "../lib/watchText";
import { CoffeeIcon, BedIcon, SpinnerIcon } from "./icons";
import { ChipView } from "./AdvisoryChips";
import { MountainIcon } from "./icons2";
import { ArrowLeftIcon, TruckIcon } from "./icons2";
import { LevelBadge } from "./LevelDot";

interface Props {
  /** The trip to show; null when none is selected (or the id is unknown). */
  trip: FleetTrip | null;
  /** The trips on the board, offered when none is selected. */
  trips: readonly FleetTrip[];
  /** The planner has a plan that can go on the board and be opened here. */
  canUseCurrent: boolean;
  onPick(trip: FleetTrip): void;
  onUseCurrent(): void;
  /** The app's clock (server time running on; frozen day in the demo), not the browser's. */
  now(): number;
  /** The user came from the fleet board: show the way back. */
  fromFleet: boolean;
  refreshing: boolean;
  failed: boolean;
  onRefresh(): void;
  onApply(): void;
  onBack(): void;
  onPlan(): void;
}

function useNow(read: () => number, everyMs: number): number {
  const [now, setNow] = useState(read);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(read()), everyMs);
    return () => window.clearInterval(timer);
  }, [read, everyMs]);
  return now;
}


const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The Chofer view: one big next-thing card, then a vertical list. Position comes from the schedule, not GPS. */
export function DriverView({ trip, trips, canUseCurrent, onPick, onUseCurrent, now: readNow, fromFleet, refreshing, failed, onRefresh, onApply, onBack, onPlan }: Props) {
  const now = useNow(readNow, 60_000);

  if (!trip) {
    return (
      <section className="driver" aria-labelledby="driver-title">
        <div className="empty empty--center">
          <TruckIcon size={40} className="empty__icon" />
          <h2 id="driver-title" tabIndex={-1} className="empty__title empty__title--lg">
            {t("driver.empty.title")}
          </h2>
          <p className="empty__body">{t("driver.empty.body")}</p>
          {trips.length > 0 ? (
            <ul className="driver__pick" aria-label={t("driver.pick.label")}>
              {trips.map((x) => (
                <li key={x.id}>
                  <button type="button" className="driver__pick-btn" onClick={() => onPick(x)}>
                    <span className="mono">{x.truck}</span>
                    <span>
                      {x.driver} · {tripTitle(x.snapshot)}
                    </span>
                    <LevelBadge level={worstLevel(x.snapshot)} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="driver__empty-actions">
            {canUseCurrent ? (
              <button type="button" className="btn btn--primary" onClick={onUseCurrent}>
                {t("driver.empty.current")}
              </button>
            ) : null}
            <button type="button" className={canUseCurrent ? "quiet-btn quiet-btn--lg" : "btn btn--primary"} onClick={onBack}>
              {t("driver.empty.fleet")}
            </button>
            {!canUseCurrent ? (
              <button type="button" className="quiet-btn quiet-btn--lg" onClick={onPlan}>
                {t("driver.empty.plan")}
              </button>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  const s = trip.snapshot;
  const route = recommendedRoute(s);
  if (!route) return null;
  const tz = s.tz;
  const status = driverStatus(route, now);
  const window = nextWindow(route, status.mile, 50);
  const stop = status.phase === "arrived" ? null : nextStop(route, status.mile);
  const rest = window ? restOfTrip(route, window.toMile) : [];
  const arrival = Date.parse(route.arrival_utc);
  const pending = trip.watch?.pending ?? null;
  const first = pending?.diff.changes[0] ?? null;
  const arrivalTz = route.arrival_tz ?? tz;
  const abbr = zonedParts(arrival, arrivalTz).abbr;
  const startTz = window ? zoneAtMile(route, window.fromMile, tz) : tz;
  const endTz = window ? zoneAtMile(route, window.toMile, tz) : tz;
  const skyAt = window ? checkpointAtMile(route, window.worst.fromMile) : null;
  const sky = window ? weatherLines(skyAt ? { ...skyAt, rain_in_hr: skyAt.rain, snow_in_hr: skyAt.snow } : { temp_f: null, feels_like_f: null, condition: null, visibility_mi: null }) : null;
  const chips = window ? chipsInSpan(routeChips(route, tz), window.fromMile, window.toMile) : [];
  const pass = status.phase === "arrived" ? null : nextHighPoint(route, status.mile);

  const statusLine =
    status.phase === "before"
      ? t("driver.departsIn", { duration: formatDuration(status.departsInMs / 1000) })
      : status.phase === "arrived"
        ? t("driver.arrived", { time: formatClockTime(arrival, arrivalTz) })
        : t("driver.onRoad", { mile: Math.round(status.mile), total: Math.round(status.total) });

  return (
    <section className="driver" aria-labelledby="driver-title" aria-busy={refreshing || undefined}>
      {fromFleet ? (
        <button type="button" className="driver__back" onClick={onBack}>
          <ArrowLeftIcon size={16} />
          {t("driver.back")}
        </button>
      ) : null}
      <p className="driver__truck">
        {t("driver.truck", { truck: trip.truck, driver: trip.driver })}
      </p>
      <h2 id="driver-title" tabIndex={-1} className="driver__title">
        {tripTitle(s)}
      </h2>
      <p className="driver__status">{statusLine}</p>
      <p className="driver__note">{t("driver.noGps")}</p>

      {failed ? (
        <div className="driver__error" role="alert">
          <p>{t("driver.error")}</p>
          <button type="button" className="quiet-btn quiet-btn--lg" onClick={onRefresh}>
            {refreshing ? <SpinnerIcon size={14} /> : null}
            {t("driver.retry")}
          </button>
          <p className="driver__note">{t("driver.lastSaved")}</p>
        </div>
      ) : null}

      {pending && first ? (
        <div className="driver__change" role="status">
          <p>{t("driver.changed", { time: formatClockTime(pending.at, tz), mile: formatMileMarker(first.mile), level: levelLabel(first.to) })}</p>
          <button type="button" className="quiet-btn quiet-btn--lg" onClick={onApply}>
            {t("driver.apply")}
          </button>
        </div>
      ) : null}

      {window ? (
        <article className="driver__card" data-level={window.worst.level}>
          <p className="driver__overline">{status.phase === "before" ? t("driver.first50") : t("driver.next50")}</p>
          <p className="driver__level">
            <LevelBadge level={window.worst.level} />
            <span className="driver__value num">
              {capitalize(variableText(window.worst.variable))} {formatValue(window.worst.variable, window.worst.value)} {unitText(window.worst.variable)}
            </span>
          </p>
          <p className="driver__when num">
            {t("driver.miles", {
              from: formatMileMarker(window.fromMile),
              to: formatMileMarker(window.toMile),
              start: formatClockOnly(window.etaFrom, startTz),
              end: `${formatClockOnly(window.etaTo, endTz)} ${zonedParts(window.etaTo, endTz).abbr}`,
            })}
          </p>
          {sky && (sky.temperature || sky.sky) ? (
            <p className="driver__sky num">{[sky.temperature, sky.sky].filter(Boolean).join(" · ")}</p>
          ) : null}
          {chips.length > 0 ? (
            <ul className="adv-chips driver__chips" aria-label={t("driver.ahead")}>
              {chips.map((c) => (
                <li key={c.id}>
                  <ChipView chip={c} />
                </li>
              ))}
            </ul>
          ) : null}
        </article>
      ) : null}

      {pass ? (
        <article className="driver__card driver__card--plain driver__card--pass">
          <p className="driver__overline">{t("driver.passTitle")}</p>
          <p className="driver__stop">
            <MountainIcon size={20} />
            {t("driver.passAhead", { pass: passTitle(pass.point), distance: formatMiles(pass.inMi) })}
          </p>
        </article>
      ) : null}

      {status.phase !== "arrived" ? (
        <article className="driver__card driver__card--plain">
          <p className="driver__overline">{t("driver.nextStop")}</p>
          {stop ? (
            <>
              <p className="driver__stop">
                {stop.kind === "break_30min" ? <CoffeeIcon size={20} /> : <BedIcon size={20} />}
                {stop.kind === "break_30min" ? t("driver.stop.break") : t("driver.stop.rest")}
              </p>
              <p className="driver__when num">{t("driver.stopAt", { mile: formatMileMarker(stop.mile), time: formatClockOnly(Date.parse(stop.start_utc), zoneAtMile(route, stop.mile, tz)) })}</p>
            </>
          ) : (
            <p className="driver__when">{t("driver.noStop")}</p>
          )}
        </article>
      ) : null}

      <div className="driver__arrive">
        <p className="driver__overline">{t("driver.arrive")}</p>
        <p className="driver__arrive-time num">
          {formatClockOnly(arrival, arrivalTz)} {abbr} <span className="driver__arrive-date">{formatDateTime(arrival, arrivalTz).split(",").slice(0, 2).join(",")}</span>
        </p>
      </div>

      {rest.length > 0 ? (
        <>
          <h3 className="driver__rest-title">{t("driver.rest")}</h3>
          <ul className="driver__rest">
            {rest.map((seg) => (
              <li key={`${seg.fromMile}-${seg.level}`}>
                <span className="lvl__dot lvl__dot--lg" data-level={seg.level} aria-hidden="true" />
                <span className="driver__rest-level">{levelLabel(seg.level)}</span>
                <span className="driver__rest-miles num">{t("driver.restRow", { from: formatMileMarker(seg.fromMile), to: formatMileMarker(seg.toMile) })}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <p className="driver__foot">{trip.watch ? t("driver.footer", { time: formatClockTime(s.savedAt, tz) }) : t("driver.footerNoWatch", { time: formatClockTime(s.savedAt, tz) })}</p>
      {!failed ? (
        <button type="button" className="quiet-btn quiet-btn--lg" aria-disabled={refreshing || undefined} onClick={() => !refreshing && onRefresh()}>
          {refreshing ? <SpinnerIcon size={14} /> : null}
          {t("driver.refresh")}
        </button>
      ) : null}
    </section>
  );
}
