import type { ReactNode } from "react";
import { type MessageKey, t } from "../i18n";
import { STAGES, type StageId } from "../lib/stages";
import { AlertCircleIcon, CheckIcon, InfoIcon, RotateCwIcon, SpinnerIcon } from "./icons";

const STAGE_KEY: Record<StageId, MessageKey> = {
  places: "status.stagePlaces",
  routes: "status.stageRoutes",
  weather: "status.stageWeather",
  alerts: "status.stageAlerts",
};

export interface StatusError {
  message: string;
  retry: boolean;
}

interface Props {
  /** Text for the single polite live region. */
  liveMessage: string;
  bootSlow: boolean;
  bootError: string | null;
  loading: boolean;
  slow: boolean;
  /** Which step the loading card is on (timed on the page: the server answers once). */
  stage: StageId;
  /** The steps as the server reports them (when it streams); without it, the steps timed on the page. */
  tracker?: ReactNode;
  /** Over 20 s: say so and offer to try again. */
  verySlow: boolean;
  error: StatusError | null;
  onRetry(): void;
  onBootRetry(): void;
}

export function StatusArea({ liveMessage, bootSlow, bootError, loading, slow, stage, tracker, verySlow, error, onRetry, onBootRetry }: Props) {
  return (
    <div className="status-area">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>

      {bootError ? (
        <div className="alert" role="alert">
          <AlertCircleIcon size={18} />
          <div className="alert__body">
            <p>{bootError}</p>
            <button type="button" className="btn btn--secondary btn--sm" onClick={onBootRetry}>
              <RotateCwIcon size={14} />
              {t("common.tryAgain")}
            </button>
          </div>
        </div>
      ) : bootSlow ? (
        <p className="note note--boot">
          <SpinnerIcon size={14} />
          <span>{t("status.connecting")}</span>
        </p>
      ) : null}

      {error ? (
        <div className="alert" role="alert">
          <AlertCircleIcon size={18} />
          <div className="alert__body">
            <p>{error.message}</p>
            {error.retry ? (
              <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
                <RotateCwIcon size={14} />
                {t("common.tryAgain")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="loading-steps">
          <p className="loading-steps__title">{t("status.finding")}</p>
          {tracker ?? (
            <ol>
              {STAGES.map((st, i) => {
                const at = STAGES.findIndex((x) => x.id === stage);
                const state = i < at ? "done" : i === at ? "now" : "wait";
                return (
                  <li key={st.id} className={state === "wait" ? "is-waiting" : state === "done" ? "is-done" : undefined} aria-current={state === "now" ? "step" : undefined}>
                    {state === "now" ? <SpinnerIcon size={16} /> : state === "done" ? <CheckIcon size={16} /> : <span className="dot-wait" aria-hidden="true" />}
                    <span>{t(STAGE_KEY[st.id])}</span>
                  </li>
                );
              })}
            </ol>
          )}
          <p className="loading-steps__usual">{t("status.usual")}</p>
          {slow ? <p className="loading-steps__slow">
              <InfoIcon size={14} />
              <span>{t("status.waking")}</span>
            </p> : null}
          {verySlow ? (
            <div className="loading-steps__slow loading-steps__slow--retry">
              <p>{t("status.slow")}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
                <RotateCwIcon size={14} />
                {t("status.slowRetry")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

    </div>
  );
}

/** Info notes (demo mode, fewer routes, filled gaps): one line each, under the banner. */
export function InfoNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="info-notes">
      {notes.map((n) => (
        <p key={n} className="note note--info">
          <InfoIcon size={14} />
          <span>{n}</span>
        </p>
      ))}
    </div>
  );
}
