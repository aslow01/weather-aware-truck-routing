import { useEffect, useRef, useState } from "react";
import type { RouteId, RouteOption } from "../api/types";
import { NBSP, formatAvgRisk, formatDuration, formatMiles, formatStops } from "../lib/format";
import { levelLabel } from "../lib/risk";
import { formatDateTime, parseIso } from "../lib/time";
import { CheckpointTable } from "./CheckpointTable";
import { ChevronIcon, CoffeeIcon } from "./icons";
import { MilesByLevel } from "./MilesByLevel";
import { RiskStrip } from "./RiskStrip";

export interface FocusRequest {
  routeId: RouteId;
  nonce: number;
}

interface Props {
  route: RouteOption;
  tz: string;
  selected: boolean;
  openIndex: number | null;
  focusRequest: FocusRequest | null;
  onSelect(id: RouteId): void;
  onPreview(id: RouteId | null): void;
  onCheckpoint(routeId: RouteId, index: number, button: HTMLButtonElement): void;
}

const SOURCE_TEXT: Record<RouteOption["source"], string> = {
  osrm_primary: "Fastest road route",
  osrm_alternative: "Alternative road route",
  via_waypoint: "Detour route",
};

/** Road names when the router gave them, then how the route was found; never a repeat of the title. */
function routeSubtitle(route: RouteOption): string {
  const named = route.name !== `Route ${route.id}`;
  return named ? `${route.name} · ${SOURCE_TEXT[route.source]}` : SOURCE_TEXT[route.source];
}

export function RouteCard({ route, tz, selected, openIndex, focusRequest, onSelect, onPreview, onCheckpoint }: Props) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const handled = useRef(0);
  const stops = formatStops(route.stops);
  const worst = route.summary.max_level;

  // "View checkpoints": open this card's disclosure, scroll it into view, focus the first non-Low row.
  useEffect(() => {
    if (!focusRequest || focusRequest.routeId !== route.id || handled.current === focusRequest.nonce) return;
    handled.current = focusRequest.nonce;
    const d = detailsRef.current;
    if (d && !d.open) d.open = true;
    setOpen(true);
    const frame = requestAnimationFrame(() => {
      const target =
        cardRef.current?.querySelector<HTMLElement>('tr:not([data-level="low"]) .link-btn') ??
        cardRef.current?.querySelector<HTMLElement>(".table-scroll");
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      cardRef.current?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, route.id]);

  const hoverPreview = (id: RouteId | null) => {
    if (window.matchMedia("(hover: hover)").matches) onPreview(id);
  };

  return (
    <article
      ref={cardRef}
      className={selected ? "card card--selected" : "card"}
      data-route-id={route.id}
      onPointerEnter={() => hoverPreview(route.id)}
      onPointerLeave={() => hoverPreview(null)}
    >
      <button type="button" className="card__select" aria-pressed={selected} aria-label={`Show Route ${route.id} on the map`} onClick={() => onSelect(route.id)}>
        <span className="card__head">
          <span className="card__letter" aria-hidden="true">
            {route.id}
          </span>
          <span className="card__title">Route {route.id}</span>
          {route.recommended ? (
            <span className="tag tag--recommended">
              <span aria-hidden="true">★ </span>Recommended
            </span>
          ) : (
            <span className="tag">Rank {route.rank}</span>
          )}
          {selected ? <span className="card__onmap">On map</span> : null}
        </span>
        <span className="card__name">{routeSubtitle(route)}</span>
        <span className="card__facts num">
          {formatDuration(route.duration_s)} · {formatMiles(route.distance_mi)}
        </span>
        <span className="card__arrives num">Arrives {formatDateTime(parseIso(route.arrival_utc), tz)}</span>
        {stops ? (
          <span className="card__stops">
            <CoffeeIcon size={14} />
            {stops}
          </span>
        ) : null}
      </button>

      <div className="card__body">
        <RiskStrip route={route} />
        <MilesByLevel miles={route.summary.miles_by_level} />
        <p className="card__avg num">
          Average risk {formatAvgRisk(route.summary.avg_risk)}
          {NBSP}/{NBSP}4 · Worst <span className={`badge badge--${worst}`}>{levelLabel(worst)}</span>
        </p>
        <details
          ref={detailsRef}
          className="disclosure"
          onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            <ChevronIcon size={16} className="disclosure__chevron" />
            <span>Checkpoints ({route.checkpoints.length})</span>
          </summary>
          {open ? <CheckpointTable route={route} tz={tz} openIndex={openIndex} onMile={(i, el) => onCheckpoint(route.id, i, el)} /> : null}
        </details>
      </div>
    </article>
  );
}

export function CardSkeleton() {
  return (
    <div className="card card--skeleton skeleton" aria-hidden="true">
      <span className="skeleton__line skeleton__line--wide" />
      <span className="skeleton__line" />
      <span className="skeleton__line skeleton__line--short" />
      <span className="skeleton__bar" />
      <span className="skeleton__line" />
    </div>
  );
}
