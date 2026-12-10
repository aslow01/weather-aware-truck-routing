import type { PlanRequestEcho, Place } from "../api/types";
import { formatWeight } from "../lib/format";
import { isCoordinates } from "../lib/validation";
import { PencilIcon } from "./icons";
import { formatDateTime, parseIso } from "../lib/time";

function placeText(p: Place): string {
  // Coordinates typed by the user: show them with 4 decimals; otherwise the resolved label.
  if (isCoordinates(p.query.trim())) return `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
  return p.label;
}

interface Props {
  request: PlanRequestEcho;
  editing: boolean;
  onToggleEdit(): void;
}

export function TripSummary({ request, editing, onToggleEdit }: Props) {
  return (
    <section className="summary" aria-label="Trip summary">
      <dl className="summary__places">
        <div>
          <dt>From</dt>
          <dd>{placeText(request.origin)}</dd>
        </div>
        <div>
          <dt>To</dt>
          <dd>{placeText(request.destination)}</dd>
        </div>
      </dl>
      <p className="summary__departs num">
        Departs {formatDateTime(parseIso(request.departure_utc), request.tz)} ({request.tz})
      </p>
      <div className="summary__foot">
        <p className="summary__load num">
          {formatWeight(request.weight_lb)} · Checkpoint every {request.interval_mi}&nbsp;mi
        </p>
        <button type="button" className="btn btn--secondary btn--sm" aria-expanded={editing} aria-controls="trip-form-region" onClick={onToggleEdit}>
          <PencilIcon size={14} />
          Edit trip
        </button>
      </div>
    </section>
  );
}
