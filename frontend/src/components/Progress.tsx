import { t } from "../i18n";
import { type ProgressKey, tx } from "../i18n/progress";
import { formatDuration, formatMiles } from "../lib/format";
import { type PlanProgress, type StepId, stepStates, worstLevel } from "../lib/planProgress";
import { levelLabel } from "../lib/risk";
import { CheckIcon, SpinnerIcon } from "./icons";

const STEP_KEY: Record<StepId, ProgressKey> = {
  places: "step.places",
  routing: "step.routing",
  elevation: "step.elevation",
  weather: "step.weather",
  alerts: "step.alerts",
  ranking: "step.ranking",
};

/** The steps of a plan in the order they are told: one spinner (the step being worked on), checks for what is done. */
export function ProgressTracker({ progress }: { progress: PlanProgress }) {
  return (
    <ol>
      {stepStates(progress).map(({ id, state }) => (
        <li key={id} className={state === "wait" ? "is-waiting" : state === "done" ? "is-done" : undefined} aria-current={state === "now" ? "step" : undefined}>
          {state === "now" ? <SpinnerIcon size={16} /> : state === "done" ? <CheckIcon size={16} /> : <span className="dot-wait" aria-hidden="true" />}
          <span>{id === "weather" && progress.checkpointTotal ? tx("step.weatherN", { count: progress.checkpointTotal }) : tx(STEP_KEY[id])}</span>
        </li>
      ))}
    </ol>
  );
}

/** Where the recommendation will be, until the plan arrives: never a provisional recommendation. */
export function ProgressBanner() {
  return (
    <div className="banner banner--skeleton banner--ranking skeleton" aria-busy="true">
      <p className="banner__ranking">
        <SpinnerIcon size={16} />
        <span>{tx("ranking.title")}</span>
      </p>
      <p className="banner__ranking-note">{tx("ranking.note")}</p>
      <div className="skeleton__row" aria-hidden="true">
        <span className="skeleton__fig" />
        <span className="skeleton__fig" />
      </div>
      <span className="skeleton__line" aria-hidden="true" />
      <span className="skeleton__line skeleton__line--short" aria-hidden="true" />
    </div>
  );
}

/** The routes found so far: length and time now, the weather as each route gets it. Not ranked, not selectable. */
export function ProgressRoutes({ progress }: { progress: PlanProgress }) {
  return (
    <section className="routes" aria-labelledby="routes-progress-heading">
      <div className="routes__head">
        <h2 id="routes-progress-heading" className="section-title">
          {tx("routes.title")}
        </h2>
      </div>
      <div className="routes__list">
        {progress.routes.map((r) => {
          const cps = progress.weather[r.id];
          const worst = cps ? worstLevel(cps) : null;
          const named = r.name !== undefined && r.name !== `Route ${r.id}`;
          return (
            <article key={r.id} className="card card--progress" data-route-id={r.id}>
              <div className="card__select">
                <span className="card__head">
                  <span className="card__letter" aria-hidden="true">
                    {r.id}
                  </span>
                  <span className="card__title">{t("common.route", { id: r.id })}</span>
                </span>
                {named ? <span className="card__name">{r.name}</span> : null}
                <span className="card__facts num">
                  {formatDuration(r.duration_s)} · {formatMiles(r.distance_mi)}
                </span>
                {cps && worst ? (
                  <span className="card__glance">{tx("card.weatherIn", { count: cps.length, worst: t("format.worst", { level: levelLabel(worst) }) })}</span>
                ) : (
                  <span className="card__wait">
                    <span className="skeleton__line skeleton" aria-hidden="true" />
                    <span>{tx("card.weatherWait")}</span>
                  </span>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
