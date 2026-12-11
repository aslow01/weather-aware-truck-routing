import { describe, expect, it } from "vitest";
import { parseView, viewHref } from "./view";

describe("parseView", () => {
  it("defaults to the planner", () => {
    expect(parseView("")).toEqual({ view: "planner", trip: null });
    expect(parseView("?origin=Denver")).toEqual({ view: "planner", trip: null });
  });
  it("reads fleet and driver, with the trip id of the driver view", () => {
    expect(parseView("?view=fleet")).toEqual({ view: "fleet", trip: null });
    expect(parseView("?view=driver&trip=h1a2b-101")).toEqual({ view: "driver", trip: "h1a2b-101" });
  });
  it("ignores unknown views and hostile trip ids", () => {
    expect(parseView("?view=admin").view).toBe("planner");
    expect(parseView("?view=driver&trip=%3Cscript%3E").trip).toBeNull();
    expect(parseView(`?view=driver&trip=${"a".repeat(80)}`).trip).toBeNull();
  });
  it("a trip id outside the driver view is dropped", () => {
    expect(parseView("?view=fleet&trip=h1-101").trip).toBeNull();
  });
});

describe("viewHref", () => {
  it("builds relative links that keep the page path", () => {
    expect(viewHref("fleet")).toBe("?view=fleet");
    expect(viewHref("driver", { trip: "h1-101" })).toBe("?view=driver&trip=h1-101");
    expect(viewHref("planner")).toBe("?view=planner");
    expect(viewHref("planner", { planQuery: "origin=A&destination=B" })).toBe("?view=planner&origin=A&destination=B");
  });
});
