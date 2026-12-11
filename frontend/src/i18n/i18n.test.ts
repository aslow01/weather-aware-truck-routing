import { describe, expect, it } from "vitest";
import { messages, t } from "./index";

describe("t", () => {
  it("returns the English source", () => {
    expect(t("risk.why.title")).toBe("Why this level?");
  });

  it("fills {placeholders} and leaves unknown ones visible", () => {
    expect(t("cost.card", { amount: "$681" })).toBe("Est. cost $681");
    expect(t("cost.card", {})).toBe("Est. cost {amount}");
  });

  it("never interprets values as markup or as replacement patterns", () => {
    expect(t("cost.card", { amount: "<b>$&</b>" })).toBe("Est. cost <b>$&</b>");
  });

  it("every placeholder used in a message is a word", () => {
    for (const [key, entry] of Object.entries(messages)) {
      const all = typeof entry === "string" ? [entry] : [entry.one, entry.other];
      for (const text of all) {
        const braces = text.match(/[{}]/g)?.length ?? 0;
        const wellFormed = text.match(/\{\w+\}/g)?.length ?? 0;
        expect(braces, key).toBe(wellFormed * 2);
      }
    }
  });
});
