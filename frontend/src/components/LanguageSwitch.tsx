import { useEffect, useId, useRef, useState } from "react";
import { LOCALES, LOCALE_NAMES, type Locale, changeLocale, t } from "../i18n";
import { htmlLang } from "../i18n/locale";
import { useLocale } from "../i18n/useLocale";
import { useMedia } from "../state/useMedia";
import { ChevronDownIcon } from "./icons";
import { GlobeIcon, TickIcon } from "./icons2";
import { track } from "../lib/track";

interface Props {
  /** Polite live region of the app: says "Language: Español" in the new language. */
  onAnnounce(message: string): void;
}

/** The accessible name carries the visible code first (WCAG 2.5.3): `ES Español`. */
const fullName = (l: Locale): string => (l === "pt" ? "Português (Brasil)" : LOCALE_NAMES[l].name);

/**
 * Language switch in the app bar. From 600 px it is a segmented control (ES | EN | FR | PT); under it, a menu button
 * with four rows. It switches without a reload and keeps the keyboard focus on the control that was used.
 */
export function LanguageSwitch({ onAnnounce }: Props) {
  const locale = useLocale();
  const wide = useMedia("(min-width: 600px)");
  const [busy, setBusy] = useState(false);

  const choose = async (next: Locale): Promise<void> => {
    if (next === locale || busy) return;
    setBusy(true);
    try {
      await changeLocale(next);
      track("lang_changed", { lang: next });
      onAnnounce(t("lang.announce", { name: fullName(next) }));
    } finally {
      setBusy(false);
    }
  };

  return wide ? <Segmented locale={locale} onChoose={choose} /> : <MenuButton locale={locale} onChoose={choose} />;
}

interface InnerProps {
  locale: Locale;
  onChoose(next: Locale): Promise<void>;
}

function Segmented({ locale, onChoose }: InnerProps) {
  return (
    <div className="lang-seg" role="group" aria-label={t("lang.group")}>
      {LOCALES.map((l) => (
        <button key={l} type="button" className="lang-seg__item" aria-pressed={l === locale} onClick={() => void onChoose(l)}>
          <span aria-hidden="true">{LOCALE_NAMES[l].short}</span>
          <span className="sr-only">
            {LOCALE_NAMES[l].short} <span lang={htmlLang(l)}>{fullName(l)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function MenuButton({ locale, onChoose }: InnerProps) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    (items().find((i) => i.getAttribute("aria-checked") === "true") ?? items()[0])?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const list = items();
        const at = list.indexOf(document.activeElement as HTMLElement);
        list[(at + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="menu-wrap lang-menu" ref={wrap}>
      <button
        ref={button}
        type="button"
        className="lang-menu__button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t("lang.current", { name: fullName(locale) })}
        onClick={() => setOpen((o) => !o)}
      >
        <GlobeIcon size={16} />
        <span aria-hidden="true">{LOCALE_NAMES[locale].short}</span>
        <ChevronDownIcon size={14} />
      </button>
      {open ? (
        <div id={menuId} className="menu lang-menu__list" role="menu" aria-label={t("lang.group")}>
          {LOCALES.map((l) => (
            <button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={l === locale}
              lang={htmlLang(l)}
              className="menu__item lang-menu__item"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                void onChoose(l);
              }}
            >
              <span>{fullName(l)}</span>
              {l === locale ? <TickIcon size={16} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
