import { useEffect, useRef, useState } from "react";
import { t, tp } from "../i18n";
import type { HistoryEntry } from "../lib/history";
import { relativeAge } from "../lib/history";
import { formatDuration, formatWeight } from "../lib/format";
import { type PlanSnapshot, recommendedRoute, tripTitle, worstLevel } from "../lib/snapshot";
import { formatDateTime, parseIso } from "../lib/time";
import { DialogShell } from "./DialogShell";
import { ClockIcon, TrashIcon } from "./icons2";
import { LevelBadge } from "./LevelDot";

const UNDO_MS = 6000;

interface Props {
  entries: readonly HistoryEntry[];
  writable: boolean;
  /** Query of the plan on screen, to mark it "Current". */
  currentQuery: string | null;
  now: number;
  onOpen(snapshot: PlanSnapshot): void;
  onCompare(a: HistoryEntry, b: HistoryEntry): void;
  onDelete(id: string): { entry: HistoryEntry; index: number } | null;
  onRestore(entry: HistoryEntry, index: number): void;
  onClear(): void;
  onAnnounce(message: string): void;
  onClose(): void;
}

function ageText(savedAt: number, now: number): string {
  const a = relativeAge(savedAt, now);
  if (a.unit === "now") return t("history.age.now");
  return tp(`history.age.${a.unit}`, a.n);
}

export function HistoryDrawer({ entries, writable, currentQuery, now, onOpen, onCompare, onDelete, onRestore, onClear, onAnnounce, onClose }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [undo, setUndo] = useState<{ entry: HistoryEntry; index: number } | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    if (confirmClear) cancelRef.current?.focus();
  }, [confirmClear]);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 2 ? [...p, id] : p));
  const chosen = picked.map((id) => entries.find((e) => e.id === id)).filter((e): e is HistoryEntry => e !== undefined);
  const canCompare = chosen.length === 2;

  const footer = confirmClear ? (
    <div className="history__confirm">
      <p>{tp("history.clearAsk", entries.length)}</p>
      <div className="history__confirm-actions">
        <button
          type="button"
          className="danger-btn"
          onClick={() => {
            onClear();
            setPicked([]);
            setConfirmClear(false);
            onAnnounce(t("history.cleared"));
          }}
        >
          {t("history.clearYes")}
        </button>
        <button ref={cancelRef} type="button" className="quiet-btn" onClick={() => setConfirmClear(false)}>
          {t("history.cancel")}
        </button>
      </div>
    </div>
  ) : entries.length > 0 ? (
    <div className="history__foot">
      {undo ? (
        <p className="history__undo">
          <span>{t("history.deleted")}</span>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              onRestore(undo.entry, undo.index);
              setUndo(null);
            }}
          >
            {t("history.undo")}
          </button>
        </p>
      ) : null}
      <div className="history__compare">
        <p className="history__hint">{picked.length >= 2 ? t("history.maxTwo") : t("history.pickTwo")}</p>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          aria-disabled={!canCompare || undefined}
          onClick={() => {
            const [a, b] = chosen;
            if (canCompare && a && b) onCompare(a, b);
          }}
        >
          {t("history.compare")}
        </button>
      </div>
      <button type="button" className="text-btn text-btn--danger" onClick={() => setConfirmClear(true)}>
        {t("history.clear")}
      </button>
    </div>
  ) : undo ? (
    <p className="history__undo">
      <span>{t("history.deleted")}</span>
      <button
        type="button"
        className="text-btn"
        onClick={() => {
          onRestore(undo.entry, undo.index);
          setUndo(null);
        }}
      >
        {t("history.undo")}
      </button>
    </p>
  ) : undefined;

  return (
    <DialogShell kind="drawer" title={t("history.title")} closeLabel={t("history.close")} subtitle={t("history.caption")} onClose={onClose} footer={footer}>
      {!writable && entries.length === 0 ? (
        <p className="empty empty--error">{t("history.unavailable")}</p>
      ) : entries.length === 0 ? (
        <div className="empty">
          <ClockIcon size={40} className="empty__icon" />
          <p className="empty__title">{t("history.empty.title")}</p>
          <p className="empty__body">{t("history.empty.body")}</p>
        </div>
      ) : (
        <>
          {!writable ? <p className="history__note" role="status">{t("history.notSaved")}</p> : null}
          <p className="history__note">{t("history.reopenNote")}</p>
          <ul className="history__list">
            {entries.map((e) => {
              const s = e.snapshot;
              const title = tripTitle(s);
              const rec = recommendedRoute(s);
              const departure = formatDateTime(parseIso(s.departure_utc), s.tz);
              const isCurrent = currentQuery !== null && currentQuery === s.query;
              const disabled = !picked.includes(e.id) && picked.length >= 2;
              return (
                <li key={e.id} className="history__row">
                  <input
                    type="checkbox"
                    className="check"
                    aria-label={`${t("history.select")}: ${title}`}
                    checked={picked.includes(e.id)}
                    disabled={disabled}
                    onChange={() => toggle(e.id)}
                  />
                  <button type="button" className="history__open" aria-label={t("history.open", { trip: title, departure })} onClick={() => onOpen(s)}>
                    <span className="history__title">
                      {title}
                      {isCurrent ? <span className="pill">{t("history.current")}</span> : null}
                    </span>
                    <span className="history__meta num">
                      {departure} · {formatWeight(s.weight_lb)}
                    </span>
                    <span className="history__meta">
                      <span className="num">{rec ? t("history.summary", { id: s.recommended, duration: formatDuration(rec.duration_s) }) : null}</span> {rec ? <LevelBadge level={worstLevel(s)} /> : null}
                    </span>
                    <span className="history__age">{ageText(e.savedAt, now)}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t("history.delete", { trip: title })}
                    onClick={() => {
                      const removed = onDelete(e.id);
                      if (removed) {
                        setUndo(removed);
                        setPicked((p) => p.filter((x) => x !== e.id));
                        onAnnounce(t("history.deleted"));
                      }
                    }}
                  >
                    <TrashIcon size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </DialogShell>
  );
}
