import { useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n";
import type { NotifyPermission } from "../lib/notify";
import { SpinnerIcon } from "./icons";
import { EyeIcon } from "./icons2";
import { track } from "../lib/track";

interface Props {
  watching: boolean;
  checking: boolean;
  /** Browser storage is blocked: nothing can be saved, so nothing can be watched. */
  unavailable: boolean;
  /** The browser can ask to show notifications and the user was not asked before. */
  offerable: boolean;
  onToggle(on: boolean): void;
  onAllow(): Promise<NotifyPermission>;
  onDecline(): void;
}

/**
 * "Watch" / "Watching". The first time it is turned on, a small popover offers browser notifications; the browser
 * is asked only from the click on "Allow notifications", never on load.
 */
export function WatchToggle({ watching, checking, unavailable, offerable, onToggle, onAllow, onDecline }: Props) {
  const [offer, setOffer] = useState(false);
  const [denied, setDenied] = useState(false);
  const hintId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!denied) return;
    const timer = window.setTimeout(() => {
      setDenied(false);
      setOffer(false);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [denied]);

  useEffect(() => {
    if (!offer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOffer(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [offer]);

  const click = () => {
    if (unavailable) return;
    const next = !watching;
    onToggle(next);
    track("watch_toggled", { on: next });
    if (next && offerable) setOffer(true);
    if (!next) setOffer(false);
  };

  return (
    <div className="watch">
      <button
        ref={buttonRef}
        type="button"
        className={watching ? "quiet-btn quiet-btn--on" : "quiet-btn"}
        aria-pressed={watching}
        aria-disabled={unavailable || undefined}
        aria-describedby={unavailable ? hintId : undefined}
        aria-busy={checking || undefined}
        onClick={click}
      >
        {checking ? <SpinnerIcon size={12} /> : watching ? <span className="watch__dot" aria-hidden="true" /> : <EyeIcon size={14} />}
        <span>{watching ? t("watch.on") : t("watch.off")}</span>
        <span className="sr-only">{` · ${t("watch.name")}`}</span>
      </button>
      {unavailable ? (
        <p id={hintId} className="watch__hint">
          {t("watch.unavailable")}
        </p>
      ) : null}
      {offer ? (
        <div className="popover" role="dialog" aria-label={t("watch.notify.label")}>
          {denied ? (
            <p className="popover__text">{t("watch.notify.denied")}</p>
          ) : (
            <>
              <p className="popover__text">{t("watch.notify.ask")}</p>
              <div className="popover__actions">
                <button
                  type="button"
                  className="quiet-btn"
                  onClick={async () => {
                    const result = await onAllow();
                    if (result === "denied") setDenied(true);
                    else setOffer(false);
                  }}
                >
                  {t("watch.notify.allow")}
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    onDecline();
                    setOffer(false);
                  }}
                >
                  {t("watch.notify.later")}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
