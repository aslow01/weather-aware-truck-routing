import { en } from "./en";
import {
  LANG_PARAM,
  LANG_STORAGE_KEY,
  type Locale,
  applyLocale,
  cached,
  detectLocale,
  getLocale,
  isLocale,
  localeFromTag,
} from "./locale";

/**
 * Translation without a library.
 *
 * - `en.ts` is the source of truth; `es.ts`, `fr.ts` and `pt.ts` must have every key (a type check and a test say so).
 * - A catalog value is a string or `{ one, other }`; the plural form is chosen with `params.count` through
 *   `Intl.PluralRules` of the active language. Plurals can also be written as `base.one` / `base.other` pairs and
 *   read with `tp(base, count)`.
 * - Placeholders are `{name}`; an unknown placeholder stays as written (visible in tests, never silent).
 * - The result is plain text: callers put it in the DOM with `textContent` or as a React child, never as HTML.
 * - English is bundled; the other catalogs are separate chunks, loaded when the language is first chosen.
 */
export type Message = string | { one: string; other: string };

export type MessageKey = keyof typeof en;
export type MessageParams = Readonly<Record<string, string | number>>;
export type Params = MessageParams;
export type Catalog = Readonly<Record<MessageKey, Message>>;

/** The English catalog as data, for tests and tooling. */
export const messages: Catalog = en;

export { LANG_PARAM, LANG_STORAGE_KEY, type Locale, getLocale };
export { LOCALES, LOCALE_NAMES, subscribeLocale } from "./locale";

const catalogs: Partial<Record<Locale, Catalog>> = { en };

/** Make a catalog available (the dynamic imports below, and tests). */
export function registerCatalog(locale: Locale, catalog: Catalog): void {
  catalogs[locale] = catalog;
}

const loaders: Record<Locale, () => Promise<Catalog>> = {
  en: () => Promise.resolve(en),
  es: () => import("./es").then((m) => m.es),
  fr: () => import("./fr").then((m) => m.fr),
  pt: () => import("./pt").then((m) => m.pt),
};

export async function loadCatalog(locale: Locale): Promise<void> {
  if (catalogs[locale]) return;
  registerCatalog(locale, await loaders[locale]());
}

export function fill(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params[name];
    return v === undefined ? whole : String(v);
  });
}

/** `one` or `other` for a count in the active language (`many`, `few`... collapse to `other`). */
export function pluralForm(count: number): "one" | "other" {
  const rules = cached("plural", {}, (tag) => new Intl.PluralRules(tag));
  return rules.select(count) === "one" ? "one" : "other";
}

function entryFor(key: MessageKey): Message {
  return catalogs[getLocale()]?.[key] ?? en[key];
}

export function t(key: MessageKey, params?: MessageParams): string {
  const entry = entryFor(key);
  let text: string;
  if (typeof entry === "string") {
    text = entry;
  } else {
    const count = params?.["count"];
    text = typeof count === "number" && pluralForm(count) === "one" ? entry.one : entry.other;
  }
  return fill(text, params);
}

/** Plural message: the catalog holds `key.one` and `key.other`; `{count}` is filled in automatically. */
export function tp(base: PluralBase, count: number, params?: MessageParams): string {
  const key = `${base}.${pluralForm(count)}` as MessageKey;
  return t(key, { count, ...params });
}

/** Keys that have a `.one` / `.other` pair, for the base names `tp` accepts. */
export type PluralBase = {
  [K in MessageKey]: K extends `${infer B}.one` ? B : never;
}[MessageKey];

/** A key built at run time from a closed set of words (levels, codes): checked once, here. */
export function tk(prefix: string, word: string): MessageKey {
  return `${prefix}.${word}` as MessageKey;
}

/** True when the catalog has this key (for codes the API may add later: the caller falls back to the API text). */
export function hasKey(key: string): key is MessageKey {
  return key in en;
}

/* ---------------- choosing and changing the language ---------------- */

function remember(locale: Locale): void {
  try {
    window.localStorage.setItem(LANG_STORAGE_KEY, locale);
  } catch {
    /* storage blocked: the choice lasts until the tab closes */
  }
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(LANG_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * First paint: `?lang=` in the address, then the saved choice, then the browser's list, then English.
 * Loads the chosen catalog before returning, so the first render is already in that language.
 */
export async function initLocale(): Promise<Locale> {
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  const locale = detectLocale({ search: window.location.search, stored: readStored(), languages });
  await loadCatalog(locale);
  applyLocale(locale);
  // A language asked for in the address is a choice: it is remembered like one made with the switch.
  if (localeFromTag(new URLSearchParams(window.location.search).get(LANG_PARAM))) remember(locale);
  return locale;
}

/** The user picked a language: load it, switch, remember it and mirror it in the address (`?lang=`). */
export async function changeLocale(locale: Locale): Promise<void> {
  if (!isLocale(locale)) return;
  await loadCatalog(locale);
  applyLocale(locale);
  remember(locale);
  const url = new URL(window.location.href);
  url.searchParams.set(LANG_PARAM, locale);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}
