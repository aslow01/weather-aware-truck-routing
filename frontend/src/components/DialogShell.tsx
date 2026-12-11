import { type ReactNode, useEffect, useRef } from "react";
import { t } from "../i18n";
import { XIcon } from "./icons";

export type ShellKind = "drawer" | "dialog" | "sheet";

interface Props {
  kind: ShellKind;
  title: string;
  /** Visually hidden label for the close button, e.g. "Close history". */
  closeLabel?: string;
  subtitle?: ReactNode;
  footer?: ReactNode;
  /** The element that opened it; focus returns there on close. */
  onClose(): void;
  children: ReactNode;
  className?: string;
  /** Hide the title row (the menu sheet has its own). */
  headless?: boolean;
}

let nextId = 0;

/**
 * A native `<dialog>` opened with `showModal()`: the browser gives the focus trap, Esc and the inert page.
 * Mount it to open, unmount it to close. On open the focus goes to the title; on close it returns to the trigger.
 */
export function DialogShell({ kind, title, closeLabel, subtitle, footer, onClose, children, className, headless }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const idRef = useRef(`shell-${++nextId}`);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!d.open) d.showModal();
    titleRef.current?.focus({ preventScroll: true });
    return () => {
      if (d.open) d.close();
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`shell shell--${kind}${className ? ` ${className}` : ""}`}
      aria-labelledby={idRef.current}
      onCancel={(e) => {
        e.preventDefault();
        closeRef.current();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeRef.current();
      }}
    >
      <div className="shell__inner">
        <header className={headless ? "shell__head shell__head--quiet" : "shell__head"}>
          <div className="shell__titles">
            <h2 id={idRef.current} ref={titleRef} tabIndex={-1} className={headless ? "sr-only" : "shell__title"}>
              {title}
            </h2>
            {subtitle ? <p className="shell__subtitle">{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" aria-label={closeLabel ?? t("common.close")} onClick={() => closeRef.current()}>
            <XIcon size={16} />
          </button>
        </header>
        <div className="shell__body">{children}</div>
        {footer ? <footer className="shell__foot">{footer}</footer> : null}
      </div>
    </dialog>
  );
}
