import type { PlanRequestEcho, Place } from "../api/types";
import { t } from "../i18n";
import { formatWeight } from "../lib/format";
import { isCoordinates } from "../lib/validation";
import { PencilIcon } from "./icons";
import { formatDateTime, parseIso } from "../lib/time";

function placeText(p: Place): string {
  // Coordinates typed by the user: show them with 4 decimals; otherwise the resolved label ("Denver, CO").
  if (isCoordinates(p.query.trim())) return `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
  return p.label;
}

/** The text a place is searched by: what was typed, without the part after a comma ("Springfield, MO" -> "Springfield"). */
const typedName = (p: Place): string => p.query.split(",")[0]?.trim() || p.query;

interface Props {
  request: PlanRequestEcho;
  editing: boolean;
  onToggleEdit(): void;
  /** Hours the departure can still move later (a shift past the 5-day limit is not offered). */
  shifts?: readonly number[];
  onShift?(hours: number): void;
  /** The user picked another place with the same name: the page plans the trip again with it. */
  onPickPlace?(which: "origin" | "destination", query: string): void;
}

function Candidates({ place, which, onPick }: { place: Place; which: "origin" | "destination"; onPick: Props["onPickPlace"] }) {
  const list = place.candidates ?? [];
  if (list.length === 0 || !onPick) return null;
  return (
    <div className="summary__others" role="group" aria-label={t("place.group")} data-place={which}>
      <span className="summary__others-lead">{t("place.others", { query: typedName(place) })}</span>
      {list.map((c) => (
        <button key={c.query} type="button" className="chip-btn" aria-label={t("place.useName", { label: c.label })} onClick={() => onPick(which, c.query)}>
          {t("place.use", { label: c.label })}
        </button>
      ))}
    </div>
  );
}

export function TripSummary({ request, editing, onToggleEdit, shifts = [], onShift, onPickPlace }: Props) {
  return (
    <section className="summary" aria-label={t("summary.label")}>
      <dl className="summary__places">
        <div>
          <dt>{t("summary.from")}</dt>
          <dd title={request.origin.full_label}>{placeText(request.origin)}</dd>
        </div>
        <div>
          <dt>{t("summary.to")}</dt>
          <dd title={request.destination.full_label}>{placeText(request.destination)}</dd>
        </div>
      </dl>
      <Candidates place={request.origin} which="origin" onPick={onPickPlace} />
      <Candidates place={request.destination} which="destination" onPick={onPickPlace} />
      <p className="summary__departs num">
        {t("summary.departs", { when: formatDateTime(parseIso(request.departure_utc), request.tz) })}
        {onShift && shifts.length > 0 ? (
          <span className="summary__shift" role="group" aria-label={t("shift.group")}>
            {shifts.map((h) => (
              <button key={h} type="button" className="chip-btn chip-btn--num" aria-label={t("shift.name", { hours: h })} onClick={() => onShift(h)}>
                {t("shift.plus", { hours: h })}
              </button>
            ))}
          </span>
        ) : null}
      </p>
      <div className="summary__foot">
        <p className="summary__load num">
          {formatWeight(request.weight_lb)} · {t("summary.interval", { mi: request.interval_mi })}
        </p>
        <button type="button" className="btn btn--secondary btn--sm" aria-expanded={editing} aria-controls="trip-form-region" onClick={onToggleEdit}>
          <PencilIcon size={14} />
          {t("summary.edit")}
        </button>
      </div>
    </section>
  );
}
