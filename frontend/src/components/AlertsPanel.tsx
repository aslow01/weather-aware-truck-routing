import type { RouteId } from "../api/types";
import { t } from "../i18n";
import { formatMileMarker } from "../lib/format";
import { formatClockTime } from "../lib/time";
import { type CheckpointChange, type LogEntry, type WatchState, nextCheckAt } from "../lib/watch";
import { changeDetail, recommendationText } from "../lib/watchText";
import { DialogShell } from "./DialogShell";
import { SpinnerIcon } from "./icons";
import { RotateCwIcon } from "./icons";
import { LevelDot } from "./LevelDot";

interface Props {
  /** `Denver → Salt Lake City` */
  trip: string;
  state: WatchState;
  tz: string;
  checking: boolean;
  /** The change on show was made up for the sample fleet. */
  sampleChange?: boolean;
  onCheckNow(): void;
  onStop(): void;
  onClose(): void;
}

function groupByRoute(changes: readonly CheckpointChange[]): Array<{ routeId: RouteId; changes: CheckpointChange[] }> {
  const groups: Array<{ routeId: RouteId; changes: CheckpointChange[] }> = [];
  for (const c of changes) {
    const g = groups.find((x) => x.routeId === c.routeId);
    if (g) g.changes.push(c);
    else groups.push({ routeId: c.routeId, changes: [c] });
  }
  return groups;
}

function Entry({ entry, tz }: { entry: LogEntry; tz: string }) {
  return (
    <li className="alerts__entry">
      <div className="alerts__entry-head">
        <time className="alerts__time">{formatClockTime(entry.at, tz)}</time>
        <span className="alerts__rec">{recommendationText(entry.diff)}</span>
      </div>
      {groupByRoute(entry.diff.changes).map((g) => (
        <div key={g.routeId} className="alerts__route">
          <p className="alerts__route-name">{t("common.route", { id: g.routeId })}</p>
          <ul>
            {g.changes.map((c) => (
              <li key={`${c.routeId}-${c.mile}`} className="alerts__change">
                <span className="alerts__mile num">{t("alerts.mileShort", { mile: formatMileMarker(c.mile) })}</span>
                <span className="alerts__levels">
                  <LevelDot level={c.from} /> <span aria-hidden="true">→</span> <LevelDot level={c.to} />
                </span>
                <span className="alerts__values num">
                  {changeDetail(c)}
                  {c.direction === "better" ? <span className="alerts__better"> {t("alerts.better")}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </li>
  );
}

/** The changes found while watching, newest first, with the next check and the controls. */
export function AlertsPanel({ trip, state, tz, checking, sampleChange, onCheckNow, onStop, onClose }: Props) {
  const next = formatClockTime(nextCheckAt(state), tz);
  const last = formatClockTime(state.lastCheckAt, tz);
  return (
    <DialogShell
      kind="drawer"
      title={t("alerts.title")}
      closeLabel={t("alerts.close")}
      subtitle={t("alerts.since", { trip, time: formatClockTime(state.startedAt, tz) })}
      onClose={onClose}
      footer={
        <div className="alerts__foot">
          <p className="alerts__next">{checking ? t("alerts.checking") : t("alerts.next", { time: next })}</p>
          <div className="alerts__foot-actions">
            <button type="button" className="quiet-btn" aria-disabled={checking || undefined} onClick={() => !checking && onCheckNow()}>
              {checking ? <SpinnerIcon size={12} /> : <RotateCwIcon size={14} />}
              {t("alerts.checkNow")}
            </button>
            <button type="button" className="text-btn" onClick={onStop}>
              {t("alerts.stop")}
            </button>
          </div>
        </div>
      }
    >
      {sampleChange ? <p className="alerts__sample">{t("alerts.sampleNote")}</p> : null}
      {state.lastError ? <p className="alerts__error">{t("alerts.error", { time: formatClockTime(state.lastError.at, tz), next })}</p> : null}
      {state.log.length === 0 ? (
        <p className="alerts__empty">{t("alerts.empty", { time: last, next })}</p>
      ) : (
        <ol className="alerts__list">
          {state.log.map((e) => (
            <Entry key={e.at} entry={e} tz={tz} />
          ))}
        </ol>
      )}
      <p className="alerts__started">
        <time className="alerts__time">{formatClockTime(state.startedAt, tz)}</time> {t("alerts.started")}
      </p>
    </DialogShell>
  );
}
