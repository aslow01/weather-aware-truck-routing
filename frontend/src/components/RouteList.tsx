import type { PlanResponse, RouteId } from "../api/types";
import { CardSkeleton, RouteCard, type FocusRequest } from "./RouteCard";

interface Props {
  plan: PlanResponse | null;
  skeleton: boolean;
  selectedId: RouteId | null;
  openCp: { routeId: RouteId; index: number } | null;
  focusRequest: FocusRequest | null;
  onSelect(id: RouteId): void;
  onPreview(id: RouteId | null): void;
  onCheckpoint(routeId: RouteId, index: number, button: HTMLButtonElement): void;
}

export function RouteList({ plan, skeleton, selectedId, openCp, focusRequest, onSelect, onPreview, onCheckpoint }: Props) {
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
  const sorted = [...plan.routes].sort((a, b) => a.rank - b.rank);
  return (
    <section className="routes" aria-labelledby="routes-heading">
      <h2 id="routes-heading" className="section-title">
        Routes (best first)
      </h2>
      <div className="routes__list">
        {sorted.map((r) => (
          <RouteCard
            key={r.id}
            route={r}
            tz={plan.request.tz}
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
