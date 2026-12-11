import { describe, expect, it } from "vitest";
import { progressCatalogs, tx } from "./progress";
import { ALL_LOCALES, withLocale } from "./testLocales";

const placeholders = (e: string | { one: string; other: string }): string[] =>
  [...new Set((typeof e === "string" ? [e] : [e.one, e.other]).flatMap((s) => s.match(/\{\w+\}/g) ?? []))].filter((p) => p !== "{count}").sort();

describe("progress and suggestion words", () => {
  const keys = Object.keys(progressCatalogs.en);

  it.each(ALL_LOCALES)("%s has every key, with the same kind of text and the same placeholders as English", (locale) => {
    expect(Object.keys(progressCatalogs[locale]).sort()).toEqual([...keys].sort());
    for (const k of keys) {
      const en = progressCatalogs.en[k as keyof typeof progressCatalogs.en];
      const tr = progressCatalogs[locale][k as keyof typeof progressCatalogs.en];
      expect(typeof tr, k).toBe(typeof en);
      expect(placeholders(tr), k).toEqual(placeholders(en));
      for (const text of typeof tr === "string" ? [tr] : [tr.one, tr.other]) expect(text.trim().length, k).toBeGreaterThan(0);
    }
  });

  it("picks the plural form of the active language", () => {
    withLocale("en", () => {
      expect(tx("step.weatherN", { count: 1 })).toBe("Reading the weather at 1 checkpoint");
      expect(tx("step.weatherN", { count: 24 })).toBe("Reading the weather at 24 checkpoints");
    });
    withLocale("es", () => expect(tx("announce.routes", { count: 3 })).toBe("Se encontraron 3 rutas. Leyendo el clima."));
  });

  it("Spanish never uses voseo", () => {
    for (const e of Object.values(progressCatalogs.es)) {
      for (const text of typeof e === "string" ? [e] : [e.one, e.other]) expect(text).not.toMatch(/\b(vos|tenés|podés|usá)\b/i);
    }
  });
});
