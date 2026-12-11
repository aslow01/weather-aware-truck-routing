import { Suspense, lazy, useId, useMemo, useState, type ReactNode } from "react";
import type { PlanResponse, RouteId } from "../api/types";
import { t } from "../i18n";
import { computeCosts } from "../lib/cost";
import { CardSkeleton, RouteCard, type FocusRequest } from "./RouteCard";
import { ChevronDownIcon } from "./icons";
import { CalculatorIcon } from "./icons-export";
import { useCostAssumptions } from "./useCost";
import { track } from "../lib/track";

/* The cost panel only opens on a click: its code is a separate chunk. */
const CostPanel = lazy(() => import("./CostPanel").then((m) => ({ default: m.CostPanel })));

interface Props {
  plan: PlanResponse | null;
  skeleton: boolean;
  /** A new plan is being fetched while the previous one is still shown. */
  replanning?: boolean;
  selectedId: RouteId | null;
  openCp: { routeId: RouteId; index: number } | null;
  focusRequest: FocusRequest | null;
  onSelect(id: RouteId): void;
  onPreview(id: RouteId | null): void;
  onCheckpoint(routeId: RouteId, index: number, button: HTMLButtonElement): void;
  /** Buttons at the right of the "Routes" heading (Compare, Cost). */
  headerActions?: ReactNode;
}

export function RouteList({ plan, skeleton, replanning = false, selectedId, openCp, focusRequest, onSelect, onPreview, onCheckpoint, headerActions }: Props) {
  const assumptions = useCostAssumptions();
  const [costOpen, setCostOpen] = useState(false);
  const costPanelId = useId();
  const sorted = useMemo(() => [...(plan?.routes ?? [])].sort((a, b) => a.rank - b.rank), [plan]);
  const costs = useMemo(() => computeCosts(sorted, assumptions), [sorted, assumptions]);

  if (skeleton) {
    return (
      <section className="routes" aria-hidden="true">
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </section>
    );
  }
  if (!plan) return null;
  return (
    <section className="routes" aria-labelledby="routes-heading">
      <div className="routes__head">
        <h2 id="routes-heading" className="section-title">
          {t("routes.heading")}
        </h2>
        <div className="routes__tools">
          {headerActions}
          <button
            type="button"
            className="tool-btn"
            aria-expanded={costOpen}
            aria-controls={costPanelId}
            onClick={() => { if (!costOpen) track("cost_opened"); setCostOpen((o) => !o); }}
          >
            <CalculatorIcon size={14} />
            {t("cost.toggle")}
            <ChevronDownIcon size={14} className="tool-btn__chevron" />
          </button>
        </div>
      </div>
      {costOpen ? (
        <Suspense fallback={null}>
          <CostPanel
            id={costPanelId}
            costs={costs}
            recommendedId={plan.recommendation.route_id}
            busy={replanning}
            onClose={() => setCostOpen(false)}
          />
        </Suspense>
      ) : null}
      <div className="routes__list">
        {sorted.map((r) => (
          <RouteCard
            key={r.id}
            route={r}
            tz={plan.request.tz}
            weightLb={plan.request.weight_lb}
            cost={costs.find((c) => c.id === r.id) ?? null}
            selected={r.id === selectedId}
            openIndex={openCp?.routeId === r.id ? openCp.index : null}
            focusRequest={focusRequest}
            onSelect={onSelect}
            onPreview={onPreview}
            onCheckpoint={onCheckpoint}
          />
        ))}
      </div>
    </section>
  );
}
