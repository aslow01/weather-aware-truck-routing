import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { PlanResponse } from "../api/types";
import { t } from "../i18n";
import { downloadText } from "../lib/download";
import { checkpointsCsv, csvFilename } from "../lib/exportCsv";
import { buildPlanExport } from "../lib/exportJson";
import { ChevronDownIcon } from "./icons";
import { BracesIcon, DownloadIcon, LinkIcon, PrinterIcon, TableIcon, TickIcon } from "./icons-export";
import { useCostAssumptions } from "./useCost";
import { track } from "../lib/track";

type ItemId = "print" | "csv" | "json" | "link";

interface Props {
  plan: PlanResponse;
  /** A re-plan is running: the items wait until the new plan is in. */
  busy: boolean;
}

const ITEMS: readonly ItemId[] = ["print", "csv", "json", "link"];
const FEEDBACK_MS: Record<ItemId, number> = { print: 0, csv: 1500, json: 1500, link: 2000 };

/**
 * Export menu: print or save as PDF (the browser's print dialog and the print stylesheet), checkpoints as CSV, the
 * plan as JSON, and a share link. Keyboard: Enter, Space or Down opens on the first item, Up on the last; arrows,
 * Home and End move; Esc closes and returns to the button; Tab closes and moves on.
 */
export function ExportMenu({ plan, busy }: Props) {
  const cost = useCostAssumptions();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [done, setDone] = useState<ItemId | null>(null);
  const [fallbackLink, setFallbackLink] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusAfterOpen = useRef<"first" | "last">("first");
  const doneTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(doneTimer.current), []);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    setFallbackLink(null);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  // Opening: flip above when there is little room below, then focus the requested item.
  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current?.getBoundingClientRect();
    setUp(trigger ? window.innerHeight - trigger.bottom < 200 && trigger.top > 200 : false);
    const items = itemRefs.current.filter((x): x is HTMLButtonElement => x !== null);
    (focusAfterOpen.current === "last" ? items.at(-1) : items[0])?.focus();
  }, [open]);

  // A press outside closes the menu (focus stays where the user put it).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) close(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, close]);

  // A new plan replaces the data under the menu: close it.
  useEffect(() => close(false), [plan, close]);

  const flash = (id: ItemId, message: string) => {
    setDone(id);
    setStatus(message);
    window.clearTimeout(doneTimer.current);
    doneTimer.current = window.setTimeout(() => {
      setDone(null);
      setStatus("");
    }, FEEDBACK_MS[id]);
  };

  const run = async (id: ItemId) => {
    if (busy) return;
    track("export_used", { format: id });
    if (id === "print") {
      track("print");
      close(true);
      window.setTimeout(() => window.print(), 0);
      return;
    }
    if (id === "csv") {
      downloadText(csvFilename(plan.request, "csv"), "text/csv", checkpointsCsv(plan), true);
      flash("csv", t("export.csvDone"));
      return;
    }
    if (id === "json") {
      const body = JSON.stringify(buildPlanExport(plan, cost, window.location.href), null, 2);
      downloadText(csvFilename(plan.request, "json"), "application/json", body);
      flash("json", t("export.jsonDone"));
      return;
    }
    const href = window.location.href;
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(href);
      track("share_link");
      flash("link", t("export.linkDoneAnnounce"));
    } catch {
      setFallbackLink(href);
    }
  };

  const moveFocus = (to: number) => {
    const items = itemRefs.current.filter((x): x is HTMLButtonElement => x !== null);
    items[(to + items.length) % items.length]?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((x): x is HTMLButtonElement => x !== null);
    const i = items.findIndex((x) => x === document.activeElement);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveFocus(i + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveFocus(i - 1);
        break;
      case "Home":
        e.preventDefault();
        items[0]?.focus();
        break;
      case "End":
        e.preventDefault();
        items.at(-1)?.focus();
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusAfterOpen.current = e.key === "ArrowUp" ? "last" : "first";
      setOpen(true);
    }
  };

  const labels: Record<ItemId, string> = {
    print: t("export.print"),
    csv: t("export.csv"),
    json: t("export.json"),
    link: done === "link" ? t("export.linkDone") : t("export.link"),
  };
  const icons: Record<ItemId, ReactNode> = {
    print: <PrinterIcon size={16} />,
    csv: done === "csv" ? <TickIcon size={16} /> : <TableIcon size={16} />,
    json: done === "json" ? <TickIcon size={16} /> : <BracesIcon size={16} />,
    link: done === "link" ? <TickIcon size={16} /> : <LinkIcon size={16} />,
  };

  return (
    <div className="export" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--secondary export__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          focusAfterOpen.current = "first";
          setOpen((o) => !o);
          setFallbackLink(null);
        }}
        onKeyDown={onTriggerKey}
      >
        <DownloadIcon size={14} />
        {t("export.button")}
        <ChevronDownIcon size={14} />
      </button>
      {open ? (
        <div id={menuId} role="menu" aria-label={t("export.menu")} className={up ? "export__menu export__menu--up" : "export__menu"} onKeyDown={onMenuKey}>
          {ITEMS.map((id, i) =>
            id === "link" && fallbackLink ? (
              <div key={id} className="export__fallback">
                <label htmlFor={`${menuId}-link`} className="export__fallback-label">
                  {t("export.linkFallback")}
                </label>
                <input
                  id={`${menuId}-link`}
                  className="input export__fallback-input"
                  readOnly
                  value={fallbackLink}
                  ref={(node) => {
                    node?.focus();
                    node?.select();
                  }}
                />
              </div>
            ) : (
              <div key={id} role="none">
                {id === "link" ? <div role="separator" className="export__sep" /> : null}
                <button
                  ref={(node) => {
                    itemRefs.current[i] = node;
                  }}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="export__item"
                  aria-disabled={busy || undefined}
                  onClick={() => void run(id)}
                >
                  {icons[id]}
                  <span>{labels[id]}</span>
                </button>
              </div>
            ),
          )}
          {busy ? <p className="export__busy">{t("export.busy")}</p> : null}
        </div>
      ) : null}
      <p className="sr-only" role="status">
        {status}
      </p>
    </div>
  );
}
