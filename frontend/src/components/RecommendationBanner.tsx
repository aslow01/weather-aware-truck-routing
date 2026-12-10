import type { Ref } from "react";
import type { PlanResponse } from "../api/types";
import { formatDuration, formatMiles } from "../lib/format";
import { formatDateTime, parseIso } from "../lib/time";
import { ArrowRightIcon, OctagonStopIcon, TriangleAlertIcon } from "./icons";

export type BannerVariant = "clear" | "caution" | "blocked";

export function bannerVariant(plan: PlanResponse): BannerVariant {
  const codes = new Set(plan.warnings.map((w) => w.code));
  if (codes.has("no_safe_route")) return "blocked";
  if (codes.has("severe_on_recommended")) return "caution";
  return "clear";
}

/** Letters of a figure ("9 h 54 min", "545.1 mi") are its units: they step back from the number. */
function Figure({ text }: { text: string }) {
  return (
    <>
      {text.split(/([A-Za-z]+)/).map((part, i) =>
        i % 2 === 1 ? (
          <span key={i} className="unit">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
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
  const Icon = variant === "blocked" ? OctagonStopIcon : TriangleAlertIcon;
  return (
    <section className={`banner banner--${variant}`} aria-labelledby="results-headline">
      <div className="banner__head">
        <span className="banner__tile" aria-hidden="true">
          {variant === "clear" ? plan.recommendation.route_id : <Icon size={20} />}
        </span>
        <div>
          <p className="banner__overline" aria-hidden="true">
            Recommendation
          </p>
          <h2 id="results-headline" ref={headlineRef} tabIndex={-1} className="banner__headline">
            {variant === "blocked" ? "No route avoids No Travel at this departure" : `Route ${plan.recommendation.route_id} is recommended`}
          </h2>
        </div>
      </div>
      {route ? (
        <dl className="banner__facts">
          <div className="banner__fact">
            <dt>Trip time</dt>
            <dd className="num">
              <Figure text={formatDuration(route.duration_s)} />
            </dd>
          </div>
          <div className="banner__fact">
            <dt>Distance</dt>
            <dd className="num">
              <Figure text={formatMiles(route.distance_mi)} />
            </dd>
          </div>
          <div className="banner__arrives">
            <dt>Arrives</dt>
            <dd className="num">{formatDateTime(parseIso(route.arrival_utc), tz)}</dd>
          </div>
        </dl>
      ) : null}
      <p className="banner__reason">{plan.recommendation.reason}</p>
      {warning ? <p className="banner__warning">{warning.message}</p> : null}
      <div className="banner__actions">
        <button type="button" className="btn btn--text" onClick={onViewCheckpoints}>
          View checkpoints
          <ArrowRightIcon size={16} />
        </button>
      </div>
    </section>
  );
}

export function BannerSkeleton() {
  return (
    <div className="banner banner--skeleton skeleton" aria-hidden="true">
      <div className="skeleton__row">
        <span className="skeleton__tile" />
        <div className="skeleton__stack">
          <span className="skeleton__line skeleton__line--short" />
          <span className="skeleton__line skeleton__line--wide" />
        </div>
      </div>
      <div className="skeleton__row">
        <span className="skeleton__fig" />
        <span className="skeleton__fig" />
      </div>
      <span className="skeleton__line" />
      <span className="skeleton__line" />
      <span className="skeleton__line skeleton__line--short" />
    </div>
  );
}
