import { t } from "../i18n";
import { formatClockTime } from "../lib/time";
import type { PlanDiff } from "../lib/watch";
import { countsText, leadText, recommendationText } from "../lib/watchText";
import { CheckIcon, OctagonStopIcon, TriangleAlertIcon, XIcon } from "./icons";

interface ChangeProps {
  diff: PlanDiff;
  at: number;
  tz: string;
  onApply(): void;
  onDetails(): void;
}

/** Held update: says what changed and offers to show it. The plan on screen is never replaced by itself. */
export function ChangeStrip({ diff, at, tz, onApply, onDetails }: ChangeProps) {
  const time = formatClockTime(at, tz);
  const variant = diff.kind === "recommendation" ? "rec" : diff.kind === "better" ? "better" : "worse";
  const Icon = variant === "rec" ? OctagonStopIcon : variant === "better" ? CheckIcon : TriangleAlertIcon;
  const counts = countsText(diff);
  return (
    <section className={`change-strip change-strip--${variant}`} aria-labelledby="change-strip-title" data-testid="change-strip">
      <h2 id="change-strip-title" className="sr-only">
        {t("alerts.stripHeading")}
      </h2>
      <span className="change-strip__tile" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="change-strip__text">
        <p className="change-strip__lead">{leadText(diff.kind, time)}</p>
        <p className="change-strip__body">{[counts, recommendationText(diff)].filter(Boolean).join(" ")}</p>
      </div>
      <div className="change-strip__actions">
        <button type="button" className="quiet-btn" onClick={onApply}>
          {t("alerts.apply")}
        </button>
        <button type="button" className="text-btn" onClick={onDetails}>
          {t("alerts.details")}
        </button>
      </div>
    </section>
  );
}

interface AppliedProps {
  at: number;
  tz: string;
  onDetails(): void;
  onDismiss(): void;
}

/** After "Show updated plan": a one-line reminder that this is the updated plan. */
export function AppliedStrip({ at, tz, onDetails, onDismiss }: AppliedProps) {
  return (
    <p className="applied-strip" data-testid="applied-strip">
      <span>{t("alerts.applied", { time: formatClockTime(at, tz) })}</span>
      <button type="button" className="text-btn" onClick={onDetails}>
        {t("alerts.details")}
      </button>
      <button type="button" className="icon-btn icon-btn--sm" aria-label={t("alerts.dismiss")} onClick={onDismiss}>
        <XIcon size={14} />
      </button>
    </p>
  );
}
