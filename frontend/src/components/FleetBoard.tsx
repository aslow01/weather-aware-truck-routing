import { type ReactNode, useEffect, useMemo, useState } from "react";
import { t, tp } from "../i18n";
import { chipBadge } from "../lib/advisories";
import { type FleetTrip, type SortDir, type SortKey, fleetAdvisories, fleetGlance, fleetInsight, fleetSummary, severeMiles, sortTrips } from "../lib/fleet";
import { distanceUnit } from "../lib/units";
import { formatMiles, formatUsd } from "../lib/format";
import { levelLabel } from "../lib/risk";
import { type PlanSnapshot, recommendedRoute, tripTitle, worstLevel } from "../lib/snapshot";
import { formatClockTime, formatTableEta, parseIso } from "../lib/time";
import { useMedia } from "../state/useMedia";
import { ActionMenu, type MenuAction } from "./ActionMenu";
import { SpinnerIcon } from "./icons";
import { TruckIcon } from "./icons2";
import { LevelBadge } from "./LevelDot";

const UNDO_MS = 6000;
const COLUMNS: ReadonlyArray<{ key: SortKey; label: () => string }> = [
  { key: "truck", label: () => t("fleet.col.truck") },
  { key: "departs", label: () => t("fleet.col.departs") },
  { key: "eta", label: () => t("fleet.col.eta") },
  { key: "worst", label: () => t("fleet.col.worst") },
  { key: "miles", label: () => t("fleet.col.miles", { unit: distanceUnit() }) },
  { key: "cost", label: () => t("fleet.col.cost") },
];

interface Props {
  trips: readonly FleetTrip[];
  writable: boolean;
  busy: ReadonlySet<string>;
  failed: ReadonlySet<string>;
  sampleStatus: "idle" | "loading" | "partial";
  refreshingAll: boolean;
  /** The planner has a plan that can be added. */
  canAddCurrent: boolean;
  /** The settings (example trips, clock) have arrived, so the sample fleet can be built. */
  canLoadSample: boolean;
  /** Estimated cost of a trip's recommended route, USD; absent hides the cost column. */
  costOf?: (snapshot: PlanSnapshot) => number | null;
  onLoadSample(): void;
  onAddCurrent(): void;
  onRefreshAll(): void;
  onRefreshOne(id: string): void;
  onOpen(trip: FleetTrip): void;
  onDriver(trip: FleetTrip): void;
  onToggleWatch(id: string, on: boolean): void;
  onAccept(id: string): void;
  onDetails(id: string): void;
  onRemove(id: string): { trip: FleetTrip; index: number } | null;
  onRestore(trip: FleetTrip, index: number): void;
  onAnnounce(message: string): void;
}

/** Severe and No Travel miles of the recommended route, as the table shows them. */
const severeText = (s: PlanSnapshot) => formatMiles(severeMiles(s));
const dep = (s: PlanSnapshot) => formatTableEta(parseIso(s.departure_utc), s.tz, "");
const eta = (s: PlanSnapshot) => {
  const r = recommendedRoute(s);
  return r ? formatTableEta(parseIso(r.arrival_utc), s.tz, "") : "—";
};

/** A trip that runs on the made-up storm, not on a forecast: said on its row, because "Severe" there is invented. */
function StormBadge({ trip }: { trip: FleetTrip }) {
  return trip.snapshot.scenario === "demo" ? <span className="pill pill--demo">{t("fleet.demoStorm")}</span> : null;
}

/** The advisories of a trip's recommended route as small badges (`NWS`, `Ice`, `Gusts`), or a dash. */
function AlertsCell({ snapshot }: { snapshot: PlanSnapshot }) {
  const { kinds, count } = fleetAdvisories(snapshot);
  if (kinds.length === 0) {
    return (
      <span className="fleet__none">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{t("fleet.alerts.none")}</span>
      </span>
    );
  }
  return (
    <span className="fleet__alerts">
      {kinds.map((k) => (
        <span key={k} className={`adv-badge adv-badge--${k}`}>
          {chipBadge(k)}
        </span>
      ))}
      <span className="sr-only">{tp("adv.count", count)}</span>
    </span>
  );
}

export function FleetBoard(props: Props) {
  const { trips, writable, busy, failed, sampleStatus, refreshingAll, canAddCurrent, canLoadSample, costOf } = props;
  const wide = useMedia("(min-width: 900px)");
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "worst", dir: "desc" });
  const [undo, setUndo] = useState<{ trip: FleetTrip; index: number } | null>(null);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const sorted = useMemo(() => sortTrips(trips, sort.key, sort.dir, costOf), [trips, sort, costOf]);
  const summary = fleetSummary(trips);
  const showCost = costOf !== undefined && wide;
  const loading = sampleStatus === "loading";
  const empty = trips.length === 0 && !loading;
  const sortable = COLUMNS.filter((c) => c.key !== "cost" || costOf !== undefined);
  const activeLabel = sortable.find((c) => c.key === sort.key)?.label() ?? t("fleet.col.worst");

  const setSortKey = (key: SortKey) =>
    setSort((cur) => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "worst" ? "desc" : "asc" }));

  const remove = (id: string) => {
    const removed = props.onRemove(id);
    if (removed) {
      setUndo(removed);
      props.onAnnounce(t("fleet.removed"));
    }
  };

  const watchCell = (trip: FleetTrip): ReactNode => {
    if (failed.has(trip.id))
      return (
        <button type="button" className="text-btn" onClick={() => props.onRefreshOne(trip.id)}>
          {t("fleet.refreshErr")}
        </button>
      );
    const pending = trip.watch?.pending;
    if (pending)
      return (
        <button type="button" className="fleet__changed" onClick={() => props.onDetails(trip.id)}>
          <span className="fleet__changed-dot" aria-hidden="true" />
          {t("fleet.watch.changed", { time: formatClockTime(pending.at, trip.snapshot.tz) })}
          {trip.sampleChange ? <span className="fleet__sample-change">{t("fleet.sampleChange")}</span> : null}
        </button>
      );
    if (trip.watch) return <span className="fleet__watching">{t("fleet.watch.on")}</span>;
    return (
      <span className="fleet__none">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{t("fleet.watch.noneName")}</span>
      </span>
    );
  };

  const actions = (trip: FleetTrip): MenuAction[] => [
    { key: "driver", label: t("fleet.driver"), onSelect: () => props.onDriver(trip) },
    ...(trip.watch?.pending ? [{ key: "accept", label: t("fleet.accept"), onSelect: () => props.onAccept(trip.id) }] : []),
    trip.watch
      ? { key: "unwatch", label: t("fleet.watchOff"), onSelect: () => props.onToggleWatch(trip.id, false) }
      : { key: "watch", label: t("fleet.watchOn"), onSelect: () => props.onToggleWatch(trip.id, true) },
    { key: "remove", label: t("fleet.remove"), onSelect: () => remove(trip.id) },
  ];

  const hasSample = trips.some((x) => x.sample);
  const insight = useMemo(() => fleetInsight(trips), [trips]);
  const insightBlock = insight ? (
    <p className="fleet__insight">
      <strong>{t("fleet.insight.title")}</strong>{" "}
      {t("fleet.insight.body", {
        trip: tripTitle(insight.early.snapshot),
        early: insight.early.truck,
        earlyTime: formatTableEta(parseIso(insight.early.snapshot.departure_utc), insight.early.snapshot.tz, ""),
        earlyLevel: levelLabel(worstLevel(insight.early.snapshot)),
        late: insight.late.truck,
        lateTime: formatTableEta(parseIso(insight.late.snapshot.departure_utc), insight.late.snapshot.tz, ""),
        lateLevel: levelLabel(worstLevel(insight.late.snapshot)),
      })}
    </p>
  ) : null;

  const head = (
    <header className="fleet__head">
      <div className="fleet__titles">
        <h2 id="fleet-title" tabIndex={-1} className="fleet__title">
          {t("fleet.title")}
        </h2>
        <span className="demo-pill">{t("fleet.pill")}</span>
        {hasSample ? <span className="demo-pill">{t("fleet.sampleBoard")}</span> : null}
      </div>
      <div className="fleet__buttons">
        <button
          type="button"
          className={empty ? "btn btn--primary btn--sm" : "quiet-btn"}
          aria-disabled={loading || !canLoadSample || undefined}
          onClick={() => !loading && canLoadSample && props.onLoadSample()}
        >
          {loading ? <SpinnerIcon size={12} /> : null}
          {t("fleet.sample")}
        </button>
        <button
          type="button"
          className="quiet-btn"
          aria-disabled={!canAddCurrent || undefined}
          aria-describedby={canAddCurrent ? undefined : "fleet-add-hint"}
          title={canAddCurrent ? undefined : t("fleet.addHint")}
          onClick={() => canAddCurrent && props.onAddCurrent()}
        >
          {t("fleet.add")}
        </button>
        {!canAddCurrent ? (
          <span id="fleet-add-hint" className="sr-only">
            {t("fleet.addHint")}
          </span>
        ) : null}
      </div>
      <p className="fleet__note">{t("fleet.note")}</p>
    </header>
  );

  if (!writable && trips.length === 0) {
    return (
      <section className="fleet" aria-labelledby="fleet-title">
        {head}
        <p className="empty empty--error">{t("fleet.unavailable")}</p>
      </section>
    );
  }

  const summaryBlock = (
    <dl className="fleet__summary" aria-label={t("fleet.summaryLabel")}>
      {loading ? (
        <>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="fleet__fig">
              <span className="skeleton__fig fleet__fig-skeleton" />
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="fleet__fig">
            <dt>{t("fleet.sum.trips")}</dt>
            <dd className="num">{summary.trips}</dd>
          </div>
          <div className="fleet__fig">
            <dt>{t("fleet.sum.noTravel")}</dt>
            <dd className="num">
              <span className="lvl__dot" data-level="no_travel" aria-hidden="true" /> {summary.noTravel}
            </dd>
          </div>
          <div className="fleet__fig">
            <dt>{t("fleet.sum.severe")}</dt>
            <dd className="num">
              <span className="lvl__dot" data-level="severe" aria-hidden="true" /> {summary.severe}
            </dd>
          </div>
          <div className="fleet__fig">
            <dt>{t("fleet.sum.changed")}</dt>
            <dd className="num">{summary.changed}</dd>
          </div>
        </>
      )}
    </dl>
  );

  if (empty) {
    return (
      <section className="fleet" aria-labelledby="fleet-title">
        {head}
        {summaryBlock}
        <div className="empty empty--center">
          <TruckIcon size={40} className="empty__icon" />
          <p className="empty__title">{t("fleet.empty.title")}</p>
          <p className="empty__body">{t("fleet.empty.body")}</p>
          {sampleStatus === "partial" ? <p className="empty__body">{t("fleet.samplePartial")}</p> : null}
        </div>
      </section>
    );
  }

  const toolbar = (
    <div className="fleet__toolbar">
      {wide ? <span /> : (
        <label className="fleet__sort">
          <span>{t("fleet.sortLabel")}</span>
          <select value={sort.key} onChange={(e) => setSort({ key: e.target.value as SortKey, dir: e.target.value === "worst" ? "desc" : "asc" })}>
            {sortable.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label()}
              </option>
            ))}
          </select>
        </label>
      )}
      {undo ? (
        <p className="fleet__undo">
          <span>{t("fleet.removed")}</span>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              props.onRestore(undo.trip, undo.index);
              setUndo(null);
            }}
          >
            {t("fleet.undo")}
          </button>
        </p>
      ) : null}
      <button type="button" className="text-btn" aria-disabled={refreshingAll || loading || undefined} onClick={() => !refreshingAll && !loading && props.onRefreshAll()}>
        {refreshingAll ? t("fleet.refreshing") : t("fleet.refresh")}
      </button>
    </div>
  );

  if (!wide) {
    return (
      <section className="fleet" aria-labelledby="fleet-title">
        {head}
        {summaryBlock}
        {insightBlock}
        {toolbar}
        {sampleStatus === "partial" ? <p className="fleet__hint">{t("fleet.samplePartial")}</p> : null}
        <ul className="fleet__cards">
          {loading
            ? [0, 1, 2].map((i) => <li key={i} className="fleet__card fleet__card--skeleton skeleton" aria-hidden="true" />)
            : sorted.map((trip) => {
                const s = trip.snapshot;
                const cost = costOf?.(s) ?? null;
                return (
                  <li key={trip.id} className={busy.has(trip.id) ? "fleet__card is-busy" : "fleet__card"} data-truck={trip.truck}>
                    <article aria-label={`${t("fleet.col.truck")} ${trip.truck}`}>
                      <p className="fleet__card-top">
                        <span className="mono">{trip.truck}</span> · <span>{trip.driver}</span>
                        <LevelBadge level={worstLevel(s)} />
                      </p>
                      <p className="fleet__card-trip">
                        {tripTitle(s)}
                        <StormBadge trip={trip} />
                      </p>
                      {fleetGlance(s) ? <p className="fleet__glance">{fleetGlance(s)}</p> : null}
                      <p className="fleet__card-alerts">
                        <AlertsCell snapshot={s} />
                      </p>
                      <p className="fleet__card-line num">
                        {dep(s)} → {eta(s)} · {t("fleet.routeLine", { id: s.recommended })}
                        {cost !== null ? ` · ${formatUsd(cost)}` : ""}
                      </p>
                      {trip.watch || failed.has(trip.id) ? <p className="fleet__card-watch">{watchCell(trip)}</p> : null}
                      <div className="fleet__card-actions">
                        <button type="button" className="quiet-btn" aria-label={t("fleet.openName", { truck: trip.truck })} onClick={() => props.onOpen(trip)}>
                          {t("fleet.open")}
                        </button>
                        <button type="button" className="quiet-btn" onClick={() => props.onDriver(trip)}>
                          {t("fleet.driver")}
                        </button>
                        <ActionMenu label={t("fleet.more", { truck: trip.truck })} actions={actions(trip)} />
                      </div>
                    </article>
                  </li>
                );
              })}
        </ul>
      </section>
    );
  }

  return (
    <section className="fleet" aria-labelledby="fleet-title">
      {head}
      {summaryBlock}
      {insightBlock}
      {toolbar}
      {sampleStatus === "partial" ? <p className="fleet__hint">{t("fleet.samplePartial")}</p> : null}
      <div className="fleet__scroll">
        <table className="fleet__table">
          <caption className="sr-only">{t("fleet.tableCaption", { column: activeLabel })}</caption>
          <thead>
            <tr>
              {(
                [
                  ["truck", true],
                  ["driver", false],
                  ["trip", false],
                  ["departs", true],
                  ["eta", true],
                  ["route", false],
                  ["worst", true],
                  ["miles", true],
                  ["alerts", false],
                  ["cost", true],
                  ["watch", false],
                  ["actions", false],
                ] as const
              ).map(([key, sortableCol]) => {
                if (key === "cost" && !showCost) return null;
                const label = t(`fleet.col.${key}`, { unit: distanceUnit() });
                if (!sortableCol)
                  return (
                    <th key={key} scope="col" className={key === "actions" ? "sr-only-col" : undefined}>
                      {key === "actions" ? <span className="sr-only">{label}</span> : label}
                    </th>
                  );
                const active = sort.key === key;
                return (
                  <th key={key} scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={key === "truck" ? "" : "fleet__th-num"}>
                    <button type="button" className="fleet__sort-btn" title={key === "miles" ? t("fleet.col.milesName") : undefined} onClick={() => setSortKey(key)}>
                      {label}
                      <span className="fleet__sort-mark" aria-hidden="true">
                        {active ? (sort.dir === "asc" ? "↑" : "↓") : ""}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading
              ? [0, 1, 2, 3, 4, 5].map((i) => (
                  <tr key={i} className="fleet__row--skeleton" aria-hidden="true">
                    <td colSpan={showCost ? 12 : 11}>
                      <span className="skeleton__line" />
                    </td>
                  </tr>
                ))
              : sorted.map((trip) => {
                  const s = trip.snapshot;
                  const cost = costOf?.(s) ?? null;
                  return (
                    <tr key={trip.id} className={busy.has(trip.id) ? "is-busy" : undefined} data-truck={trip.truck}>
                      <th scope="row" className="fleet__truck mono">
                        {trip.truck}
                      </th>
                      <td>{trip.driver}</td>
                      <td className="fleet__trip">
                        {tripTitle(s)}
                        <StormBadge trip={trip} />
                        {fleetGlance(s) ? <span className="fleet__glance">{fleetGlance(s)}</span> : null}
                      </td>
                      <td className="num fleet__th-num">{dep(s)}</td>
                      <td className="num fleet__th-num">{eta(s)}</td>
                      <td>
                        <span className="letter-tile" aria-label={t("common.route", { id: s.recommended })}>
                          {s.recommended}
                        </span>
                      </td>
                      <td>
                        <LevelBadge level={worstLevel(s)} />
                      </td>
                      <td className="num fleet__th-num">{severeText(s)}</td>
                      <td>
                        <AlertsCell snapshot={s} />
                      </td>
                      {showCost ? <td className="num fleet__th-num">{cost === null ? "—" : formatUsd(cost)}</td> : null}
                      <td>{watchCell(trip)}</td>
                      <td className="fleet__actions">
                        <button type="button" className="quiet-btn" aria-label={t("fleet.openName", { truck: trip.truck })} onClick={() => props.onOpen(trip)}>
                          {t("fleet.open")}
                        </button>
                        <ActionMenu label={t("fleet.more", { truck: trip.truck })} actions={actions(trip)} />
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
