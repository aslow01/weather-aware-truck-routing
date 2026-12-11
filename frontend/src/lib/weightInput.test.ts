import { describe, expect, it } from "vitest";
import "../i18n/testLocales";
import { withLocale } from "../i18n/locale";
import { formatWeightText, weightForApi } from "./weightInput";

describe("weight input", () => {
  it("strips proper thousands commas only", () => {
    expect(weightForApi("35,000")).toBe("35000");
    expect(weightForApi(" 35000 ")).toBe("35000");
    expect(weightForApi("3,5,0")).toBe("3,5,0");
    expect(weightForApi("35.000")).toBe("35.000");
  });
  it("reformats digits with commas and leaves the rest", () => {
    expect(formatWeightText("35000")).toBe("35,000");
    expect(formatWeightText("035000")).toBe("35,000");
    expect(formatWeightText("0")).toBe("0");
    expect(formatWeightText("35.000")).toBe("35.000");
    expect(formatWeightText("abc")).toBe("abc");
  });
});

describe("weight input in the other languages", () => {
  it("reads and writes the language's own grouping, and still reads commas", () => {
    withLocale("es", () => {
      expect(formatWeightText("35000")).toBe("35.000");
      expect(weightForApi("35.000")).toBe("35000");
      expect(weightForApi("35,000")).toBe("35000");
      expect(weightForApi("3.5.0")).toBe("3.5.0"); // not a thousands pattern: left for the validator
      expect(weightForApi("35.00")).toBe("35.00");
      expect(formatWeightText("5000")).toBe("5000");
    });
    withLocale("pt", () => expect(weightForApi("150.000")).toBe("150000"));
    withLocale("fr", () => {
      expect(weightForApi("35 000")).toBe("35000");
      expect(weightForApi("35\u202F000")).toBe("35000");
      expect(formatWeightText("35000").replace(/\u202F/g, " ")).toBe("35 000");
    });
  });
  it("English never reads a dot as a separator", () => {
    withLocale("en", () => expect(weightForApi("35.000")).toBe("35.000"));
  });
});
