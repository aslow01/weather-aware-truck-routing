import { type MouseEvent, type ReactNode, useState } from "react";
import { t, tp } from "../i18n";
import { type ViewName, VIEWS, viewHref } from "../lib/view";
import { DialogShell } from "./DialogShell";
import { RouteMark } from "./icons";
import { ClockIcon, MenuIcon, TickIcon } from "./icons2";

interface Props {
  demo: boolean;
  view: ViewName;
  historyCount: number;
  /** Encoded plan query: the "Planner" link goes back to the trip on screen. */
  planQuery: string | null;
  onNavigate(view: ViewName): void;
  onHistory(): void;
  /** Right side of the bar: the language switch (see the i18n module). */
  children?: ReactNode;
  /** The units switch: in the bar from 900 px, in the menu sheet under it. */
  units?: ReactNode;
}

const isPlainClick = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** Full-width app bar: brand, the three views (links, so they keep the URL), History, and a slot for the language. */
export function AppHeader({ demo, view, historyCount, planQuery, onNavigate, onHistory, children, units }: Props) {
  const [menu, setMenu] = useState(false);

  const link = (v: ViewName, onDone?: () => void) => (
    <a
      key={v}
      href={viewHref(v, v === "planner" && planQuery ? { planQuery } : {})}
      aria-current={v === view ? "page" : undefined}
      onClick={(e) => {
        if (!isPlainClick(e)) return;
        e.preventDefault();
        onNavigate(v);
        onDone?.();
      }}
    >
      {t(`appbar.view.${v}`)}
    </a>
  );

  const historyName = historyCount > 0 ? tp("appbar.historyCount", historyCount) : t("appbar.history");

  return (
    <header className="app-bar">
      <div className="app-bar__brand">
        <RouteMark size={24} />
        <h1 className="app-title">
          <span className="app-title__full">{t("appbar.brand")}</span>
          <span className="app-title__short">{t("appbar.brandShort")}</span>
        </h1>
        {demo ? <span className="demo-badge demo-badge--bar">{t("appbar.demo")}</span> : null}
      </div>
      <nav className="app-bar__views" aria-label={t("appbar.views")}>
        {VIEWS.map((v) => link(v))}
      </nav>
      <div className="app-bar__tools">
        <button type="button" className="app-bar__history" aria-haspopup="dialog" aria-label={historyName} onClick={onHistory}>
          <ClockIcon size={16} />
          <span className="app-bar__history-text">{t("appbar.history")}</span>
          {historyCount > 0 ? (
            <span className="count-pill" aria-hidden="true">
              {historyCount}
            </span>
          ) : null}
        </button>
        {units ? <div className="app-bar__units">{units}</div> : null}
        {children}
        <button type="button" className="app-bar__menu" aria-haspopup="dialog" onClick={() => setMenu(true)}>
          <MenuIcon size={16} />
          <span>{t("appbar.menu")}</span>
        </button>
      </div>
      {menu ? (
        <DialogShell kind="sheet" headless title={t("appbar.menu")} closeLabel={t("appbar.menuClose")} onClose={() => setMenu(false)}>
          <p className="menu-sheet__label">{t("appbar.views")}</p>
          <nav className="menu-sheet__list" aria-label={t("appbar.views")}>
            {VIEWS.map((v) =>
              (
                <a
                  key={v}
                  href={viewHref(v, v === "planner" && planQuery ? { planQuery } : {})}
                  aria-current={v === view ? "page" : undefined}
                  onClick={(e) => {
                    if (!isPlainClick(e)) return;
                    e.preventDefault();
                    setMenu(false);
                    onNavigate(v);
                  }}
                >
                  <span>{t(`appbar.view.${v}`)}</span>
                  {v === view ? <TickIcon size={16} /> : null}
                </a>
              ),
            )}
          </nav>
          <button
            type="button"
            className="menu-sheet__row"
            onClick={() => {
              setMenu(false);
              onHistory();
            }}
          >
            <ClockIcon size={16} />
            <span>{historyName}</span>
          </button>
          {units ? (
            <div className="menu-sheet__units">
              <p className="menu-sheet__label">{t("units.group")}</p>
              {units}
              <p className="menu-sheet__note">{t("units.note")}</p>
            </div>
          ) : null}
        </DialogShell>
      ) : null}
    </header>
  );
}

/** First line of the content under 600 px: the badge leaves the bar so the bar can hold the title. */
export function DemoNote() {
  return (
    <p className="demo-note">
      <span className="demo-badge">{t("appbar.demo")}</span>
    </p>
  );
}
