import { useEffect, useRef, useState } from "react";
import type { RouteId, RouteOption } from "../api/types";
import { type MessageKey, t } from "../i18n";
import { type RouteCost, formatUsd } from "../lib/cost";
import { NBSP, formatAvgRisk, formatDuration, formatMiles, formatMilesWhole, formatStops } from "../lib/format";
import { levelLabel } from "../lib/risk";
import { arrivalZone } from "../lib/planZone";
import { formatDateTime, parseIso } from "../lib/time";
import { glanceText } from "../lib/weatherText";
import { AdvisoryChips } from "./AdvisoryChips";
import { CheckpointTable } from "./CheckpointTable";
import { ChevronIcon, CoffeeIcon } from "./icons";
import { MilesByLevel } from "./MilesByLevel";
import { RiskStrip } from "./RiskStrip";
import { ScoreWhy } from "./ScoreWhy";

export interface FocusRequest {
  routeId: RouteId;
  nonce: number;
}

interface Props {
  route: RouteOption;
  tz: string;
  /** Load weight of the plan: the Level column explains each checkpoint with it. */
  weightLb: number;
  /** Estimated cost of this route (never part of the ranking). */
  cost: RouteCost | null;
  selected: boolean;
  openIndex: number | null;
  focusRequest: FocusRequest | null;
  onSelect(id: RouteId): void;
  onPreview(id: RouteId | null): void;
  onCheckpoint(routeId: RouteId, index: number, button: HTMLButtonElement): void;
}

const SOURCE_KEY = {
  osrm_primary: "card.source.primary",
  osrm_alternative: "card.source.alternative",
  via_waypoint: "card.source.detour",
} as const satisfies Record<RouteOption["source"], MessageKey>;

/** Road names when the router gave them, then how the route was found; never a repeat of the title. */
function routeSubtitle(route: RouteOption): string {
  const named = route.name !== `Route ${route.id}`;
  const how = t(SOURCE_KEY[route.source]);
  return named ? `${route.name} · ${how}` : how;
}

/** `Coldest 22°F · Heavy snow · 1 h 04 min after dark`: what the weather will feel like, in one line. */
function glanceLine(route: RouteOption): string | null {
  const dark = route.after_dark_min ?? 0;
  const parts = [glanceText(route), dark >= 15 ? t("card.afterDark", { duration: formatDuration(dark * 60) }) : null];
  const text = parts.filter(Boolean).join(" · ");
  return text || null;
}

export function RouteCard({ route, tz, weightLb, cost, selected, openIndex, focusRequest, onSelect, onPreview, onCheckpoint }: Props) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const handled = useRef(0);
  const stops = formatStops(route.stops);
  const worst = route.summary.max_level;
  const glance = glanceLine(route);
  const share = route.shared_start;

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
      <button type="button" className="card__select" aria-pressed={selected} aria-label={t("card.showOnMap", { id: route.id })} onClick={() => onSelect(route.id)}>
        <span className="card__head">
          <span className="card__letter" aria-hidden="true">
            {route.id}
          </span>
          <span className="card__title">{t("common.route", { id: route.id })}</span>
          {route.recommended ? (
            <span className="tag tag--recommended">
              <span aria-hidden="true">★ </span>{t("card.recommended")}
            </span>
          ) : (
            <span className="tag">{t("card.rank", { rank: route.rank })}</span>
          )}
          {selected ? <span className="card__onmap">{t("card.onMap")}</span> : null}
        </span>
        <span className="card__name">{routeSubtitle(route)}</span>
        <span className="card__facts num">
          {formatDuration(route.duration_s)} · {formatMiles(route.distance_mi)}
        </span>
        <span className="card__arrives num">{t("card.arrives", { when: formatDateTime(parseIso(route.arrival_utc), arrivalZone(route, tz)) })}</span>
        {share ? <span className="card__shares">{t("card.sharesStart", { distance: formatMilesWhole(share.miles), id: share.route_id })}</span> : null}
        {glance ? <span className="card__glance">{glance}</span> : null}
        {stops ? (
          <span className="card__stops">
            <CoffeeIcon size={14} />
            {stops}
          </span>
        ) : null}
        {cost ? <CostLine cost={cost} /> : null}
      </button>

      <div className="card__body">
        <AdvisoryChips route={route} zone={tz} max={4} />
        <RiskStrip route={route} />
        <MilesByLevel miles={route.summary.miles_by_level} />
        <ScoreWhy route={route}>
          <p className="card__avg num">
            {t("card.avgRisk", { avg: formatAvgRisk(route.summary.avg_risk) })}
            {NBSP}/{NBSP}4 · {t("card.worst")} <span className={`badge badge--${worst}`}>{levelLabel(worst)}</span>
          </p>
        </ScoreWhy>
        <details
          ref={detailsRef}
          className="disclosure"
          onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            <ChevronIcon size={16} className="disclosure__chevron" />
            <span>{t("card.checkpoints", { count: route.checkpoints.length })}</span>
          </summary>
          {open ? <CheckpointTable route={route} tz={tz} weightLb={weightLb} openIndex={openIndex} onMile={(i, el) => onCheckpoint(route.id, i, el)} /> : null}
        </details>
      </div>
    </article>
  );
}

/** `Est. cost $681 · +$79 vs cheapest`, or `Est. cost $602` with the Cheapest pill. Plain ink: cost is not weather. */
function CostLine({ cost }: { cost: RouteCost }) {
  return (
    <span className="card__cost">
      <span className="card__cost-amount num">{t("cost.card", { amount: formatUsd(cost.total) })}</span>
      {cost.cheapest ? (
        <span className="pill">{t("cost.cheapest")}</span>
      ) : (
        <span className="card__cost-delta num">{t("cost.delta", { amount: formatUsd(cost.deltaVsCheapest) })}</span>
      )}
    </span>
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
