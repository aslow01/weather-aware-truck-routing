import { describe, expect, it } from "vitest";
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
