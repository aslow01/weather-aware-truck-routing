import type { Ref } from "react";
import type { PlanResponse } from "../api/types";
import { formatDuration, formatMiles } from "../lib/format";
import { formatDateTime, parseIso } from "../lib/time";
import { CheckIcon, OctagonStopIcon, TriangleAlertIcon } from "./icons";

export type BannerVariant = "clear" | "caution" | "blocked";

export function bannerVariant(plan: PlanResponse): BannerVariant {
  const codes = new Set(plan.warnings.map((w) => w.code));
  if (codes.has("no_safe_route")) return "blocked";
  if (codes.has("severe_on_recommended")) return "caution";
  return "clear";
}

interface Props {
  plan: PlanResponse;
  headlineRef: Ref<HTMLHeadingElement>;
  onViewCheckpoints(): void;
}

export function RecommendationBanner({ plan, headlineRef, onViewCheckpoints }: Props) {
  const variant = bannerVariant(plan);
  const route = plan.routes.find((r) => r.id === plan.recommendation.route_id);
  const warning = plan.warnings.find((w) => w.code === "no_safe_route" || w.code === "severe_on_recommended");
  const tz = plan.request.tz;
  const Icon = variant === "blocked" ? OctagonStopIcon : variant === "caution" ? TriangleAlertIcon : CheckIcon;
  return (
    <section className={`banner banner--${variant}`} aria-labelledby="results-headline">
      <div className="banner__head">
        <Icon size={22} className="banner__icon" />
        <h2 id="results-headline" ref={headlineRef} tabIndex={-1} className="banner__headline">
          {variant === "blocked" ? "No route avoids No Travel at this departure" : `Route ${plan.recommendation.route_id} is recommended`}
        </h2>
      </div>
      <p className="banner__reason">{plan.recommendation.reason}</p>
      {route ? (
        <p className="banner__facts num">
          {formatDuration(route.duration_s)} · {formatMiles(route.distance_mi)} · Arrives {formatDateTime(parseIso(route.arrival_utc), tz)}
        </p>
      ) : null}
      {warning ? <p className="banner__warning">{warning.message}</p> : null}
      <div className="banner__actions">
        <button type="button" className="btn btn--secondary btn--sm" onClick={onViewCheckpoints}>
          View checkpoints
        </button>
      </div>
    </section>
  );
}

export function BannerSkeleton() {
  return (
    <div className="banner banner--skeleton skeleton" aria-hidden="true">
      <span className="skeleton__line skeleton__line--wide" />
      <span className="skeleton__line" />
      <span className="skeleton__line skeleton__line--short" />
    </div>
  );
}
