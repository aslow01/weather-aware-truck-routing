import { AlertCircleIcon, InfoIcon, RotateCwIcon, SpinnerIcon } from "./icons";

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
  error: StatusError | null;
  onRetry(): void;
  onBootRetry(): void;
}

export function StatusArea({ liveMessage, bootSlow, bootError, loading, slow, error, onRetry, onBootRetry }: Props) {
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
              Try again
            </button>
          </div>
        </div>
      ) : bootSlow ? (
        <p className="note note--boot">
          <SpinnerIcon size={14} />
          <span>Connecting to the server. The free server may be waking up. This can take up to a minute.</span>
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
                Try again
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="loading-steps">
          <p className="loading-steps__title">Finding places, routes and weather…</p>
          <ol>
            <li>
              <SpinnerIcon size={16} />
              <span>Routes and checkpoint weather</span>
            </li>
            <li className="is-waiting">
              <span className="dot-wait" aria-hidden="true" />
              <span>Weather corridor (0–48 h)</span>
            </li>
          </ol>
          <p className="loading-steps__usual">Usually 3–8 seconds.</p>
          {slow ? <p className="loading-steps__slow">
              <InfoIcon size={14} />
              <span>The free server may be waking up. This can take up to a minute.</span>
            </p> : null}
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
