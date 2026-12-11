import { useEffect, useRef, useState } from "react";
import { t, tp } from "../i18n";
import { formatClockTime } from "../lib/time";
import type { ToastData } from "../state/useFeatures";
import { XIcon } from "./icons";

const LIFETIME_MS = 10_000;

interface Props {
  toast: ToastData;
  onReview(): void;
  onClose(): void;
}

/**
 * Ink toast for a background change. It never takes focus: the live region of the app announces the same sentence,
 * so its text is hidden from assistive technology (the two buttons stay reachable by keyboard).
 */
export function Toast({ toast, onReview, onClose }: Props) {
  const [paused, setPaused] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => closeRef.current(), LIFETIME_MS);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && document.activeElement?.closest(".toast")) closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const sub = [formatClockTime(toast.at, toast.tz), toast.more > 0 ? tp("toast.more", toast.more) : null].filter(Boolean).join(" · ");

  return (
    <div
      className="toast"
      data-testid="toast"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="toast__dot" />
      <div className="toast__text" aria-hidden="true">
        <p className="toast__line">{toast.line}</p>
        <p className="toast__sub">{sub}</p>
      </div>
      <button type="button" className="toast__review" aria-label={`${t("toast.review")}: ${toast.line}`} onClick={onReview}>
        {t("toast.review")}
      </button>
      <button type="button" className="toast__close" aria-label={t("toast.close")} onClick={onClose}>
        <XIcon size={14} />
      </button>
    </div>
  );
}
