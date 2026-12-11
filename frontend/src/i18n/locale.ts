/**
 * The active language, kept apart from the catalogs so that number, date and time helpers can read it without
 * pulling every translation into the module graph (the Vite config imports `lib/time.ts` in Node).
 *
 * Nothing here touches `window` at import time; `initLocale` in `index.ts` reads the browser once, at start.
 */

export type Locale = "en" | "es" | "fr" | "pt";

/** In the order the header switcher shows them. */
export const LOCALES: readonly Locale[] = ["es", "en", "fr", "pt"];

export const DEFAULT_LOCALE: Locale = "en";

/** Short label of the switcher button and the language's own name (never translated). */
export const LOCALE_NAMES: Readonly<Record<Locale, { short: string; name: string }>> = {
  es: { short: "ES", name: "Español" },
  en: { short: "EN", name: "English" },
  fr: { short: "FR", name: "Français" },
  pt: { short: "PT", name: "Português" },
};

/** BCP 47 tags: the one for `Intl` and the one for `<html lang>`. Portuguese is the Brazilian variant. */
const INTL_TAG: Readonly<Record<Locale, string>> = { en: "en-US", es: "es", fr: "fr", pt: "pt-BR" };
const HTML_LANG: Readonly<Record<Locale, string>> = { en: "en", es: "es", fr: "fr", pt: "pt-BR" };

export const LANG_PARAM = "lang";
export const LANG_STORAGE_KEY = "wtr.lang";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** `fr-CA` → `fr`, `pt_BR` → `pt`, `es-419` → `es`; null when it is not one of the four. */
export function localeFromTag(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(base) ? base : null;
}

export interface DetectInput {
  /** `window.location.search` */
  search: string;
  /** What was saved from an earlier choice. */
  stored: string | null;
  /** `navigator.languages` (or `[navigator.language]`). */
  languages: readonly string[];
}

/** Order of precedence: `?lang=` in the address, then the saved choice, then the browser's list, then English. */
export function detectLocale({ search, stored, languages }: DetectInput): Locale {
  const fromUrl = localeFromTag(new URLSearchParams(search).get(LANG_PARAM));
  if (fromUrl) return fromUrl;
  const fromStore = localeFromTag(stored);
  if (fromStore) return fromStore;
  for (const tag of languages) {
    const found = localeFromTag(tag);
    if (found) return found;
  }
  return DEFAULT_LOCALE;
}

let current: Locale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

export const getLocale = (): Locale => current;
export const intlTag = (): string => INTL_TAG[current];
export const htmlLang = (locale: Locale = current): string => HTML_LANG[locale];

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Switch the language that `t` and the formatters use. The catalog has to be loaded already (`changeLocale`). */
export function applyLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  if (typeof document !== "undefined") document.documentElement.lang = htmlLang(locale);
  for (const l of [...listeners]) l();
}

/** Run `fn` with a language active and put the previous one back (tests and the print sheet's helpers). */
export function withLocale<T>(locale: Locale, fn: () => T): T {
  const before = current;
  current = locale;
  try {
    return fn();
  } finally {
    current = before;
  }
}

/** One `Intl` object per language and options, built on first use. */
const cache = new Map<string, unknown>();
export function cached<T>(kind: string, options: object, make: (tag: string) => T): T {
  const key = `${current}|${kind}|${JSON.stringify(options)}`;
  let hit = cache.get(key) as T | undefined;
  if (hit === undefined) {
    hit = make(INTL_TAG[current]);
    cache.set(key, hit);
  }
  return hit;
}
