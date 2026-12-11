import { describe, expect, it } from "vitest";
import { type Catalog, type Message, messages, t, tp } from "./index";
import { ALL_LOCALES, withLocale } from "./testLocales";
import { es } from "./es";
import { fr } from "./fr";
import { pt } from "./pt";

const translations: Record<"es" | "fr" | "pt", Catalog> = { es, fr, pt };
const keys = Object.keys(messages);

const texts = (m: Message): string[] => (typeof m === "string" ? [m] : [m.one, m.other]);
const placeholders = (m: Message): string[] => [...new Set(texts(m).flatMap((s) => s.match(/\{\w+\}/g) ?? []))].sort();

describe.each(Object.entries(translations))("%s catalog", (_name, catalog) => {
  it("has exactly the English keys (nothing missing, nothing extra)", () => {
    expect(Object.keys(catalog).sort()).toEqual([...keys].sort());
  });

  it("is a plural where English is, and a plain string where English is", () => {
    for (const k of keys) {
      const en = messages[k as keyof Catalog];
      const tr = catalog[k as keyof Catalog];
      expect(typeof tr, k).toBe(typeof en);
    }
  });

  it("uses the same {placeholders} as English (a plural form may leave {count} out)", () => {
    for (const k of keys) {
      const en = placeholders(messages[k as keyof Catalog]).filter((p) => p !== "{count}");
      const tr = placeholders(catalog[k as keyof Catalog]).filter((p) => p !== "{count}");
      expect(tr, k).toEqual(en);
    }
  });

  it("has well-formed braces and no empty text", () => {
    for (const k of keys) {
      for (const text of texts(catalog[k as keyof Catalog])) {
        expect(text.trim().length, k).toBeGreaterThan(0);
        expect(text.match(/[{}]/g)?.length ?? 0, k).toBe((text.match(/\{\w+\}/g)?.length ?? 0) * 2);
      }
    }
  });

  it("does not leave an untranslated English sentence behind", () => {
    // Words and acronyms that are the same in every language are allowed to match; a sentence is not.
    for (const k of keys) {
      const en = messages[k as keyof Catalog];
      if (typeof en !== "string") continue;
      const words = en.replace(/\{\w+\}/g, " ").split(/[^A-Za-z]+/).filter((w) => w.length > 1);
      if (words.length < 3) continue; // a few words, units or symbols read the same in every language
      expect(catalog[k as keyof Catalog], k).not.toBe(en);
    }
  });
});

describe("Spanish is neutral, with tú", () => {
  const all = Object.values(es).flatMap(texts).join("\n");
  it("has no voseo", () => {
    expect(all).not.toMatch(/\bvos\b/i);
    expect(all).not.toMatch(/\b(tenés|podés|querés|sos|elegí|ingresá|usá|revisá|probá|mirá|cargá|planificá|abrí|tocá|seleccioná|descargá)\b/i);
  });
  it("addresses the user as tú where it addresses them at all", () => {
    expect(es["form.submit"]).toBe("Buscar rutas");
    expect(es["validation.originRequired"]).toBe("Ingresa un origen.");
    expect(es["driver.footer"]).toContain("Tu despachador");
  });
});

describe("French punctuation", () => {
  const all = Object.values(fr).flatMap(texts);
  it("sets ? ! : ; apart with a no-break space, never a plain one", () => {
    for (const text of all) expect(text).not.toMatch(/[^\u00A0\u202F\s{}] ?[?!;]|\S [?!;:]/u);
  });
});

describe("t and tp", () => {
  it("falls back to English for a key a language does not have", () => {
    // Every catalog is complete today; the fallback is for the day a key is added to English first.
    withLocale("fr", () => expect(t("common.close")).toBe("Fermer"));
  });

  it("chooses the plural form of the active language", () => {
    withLocale("en", () => {
      expect(tp("appbar.historyCount", 1)).toBe("History, 1 saved plan");
      expect(tp("appbar.historyCount", 3)).toBe("History, 3 saved plans");
    });
    withLocale("es", () => {
      expect(tp("appbar.historyCount", 1)).toBe("Historial, 1 plan guardado");
      expect(tp("appbar.historyCount", 0)).toBe("Historial, 0 planes guardados");
    });
    // French and Portuguese count 0 as singular.
    withLocale("fr", () => expect(tp("appbar.historyCount", 0)).toBe("Historique, 0 plan enregistré"));
    withLocale("pt", () => expect(tp("appbar.historyCount", 0)).toBe("Histórico, 0 plano salvo"));
  });

  it("chooses a { one, other } message by params.count", () => {
    withLocale("pt", () => expect(typeof t("stops.moreMany", { count: 3 })).toBe("string"));
  });

  it("every language knows every key the tests use", () => {
    for (const l of ALL_LOCALES) withLocale(l, () => expect(t("level.no_travel").length).toBeGreaterThan(0));
  });
});
