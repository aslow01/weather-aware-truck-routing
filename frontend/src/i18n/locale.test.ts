import { describe, expect, it } from "vitest";
import { detectLocale, htmlLang, intlTag, localeFromTag, withLocale } from "./locale";

describe("localeFromTag", () => {
  it("keeps the language and drops the region", () => {
    expect([localeFromTag("fr-CA"), localeFromTag("pt_BR"), localeFromTag("es-419"), localeFromTag("EN-us")]).toEqual(["fr", "pt", "es", "en"]);
  });
  it("is null for anything else", () => {
    expect([localeFromTag("de"), localeFromTag(""), localeFromTag(null), localeFromTag("zh-Hant")]).toEqual([null, null, null, null]);
  });
});

describe("detectLocale", () => {
  const base = { search: "", stored: null, languages: [] as string[] };
  it("defaults to English", () => {
    expect(detectLocale(base)).toBe("en");
    expect(detectLocale({ ...base, languages: ["de-DE", "ja"] })).toBe("en");
  });
  it("takes the first supported language of the browser's list", () => {
    expect(detectLocale({ ...base, languages: ["de-DE", "pt-PT", "fr"] })).toBe("pt");
  });
  it("a saved choice beats the browser, and ?lang= beats the saved choice", () => {
    expect(detectLocale({ ...base, stored: "fr", languages: ["es-AR"] })).toBe("fr");
    expect(detectLocale({ search: "?lang=es&origin=x", stored: "fr", languages: ["pt"] })).toBe("es");
  });
  it("ignores a ?lang= it does not know", () => {
    expect(detectLocale({ search: "?lang=xx", stored: "pt", languages: [] })).toBe("pt");
    expect(detectLocale({ search: "?lang=<script>", stored: null, languages: ["fr"] })).toBe("fr");
  });
});

describe("tags", () => {
  it("Portuguese is the Brazilian variant", () => {
    withLocale("pt", () => {
      expect(intlTag()).toBe("pt-BR");
      expect(htmlLang()).toBe("pt-BR");
    });
    expect(htmlLang("es")).toBe("es");
  });
});
