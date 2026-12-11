import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type PlaceIndex, parsePlaces, pickFor, placeLabel, resolveTyped, searchPlaces } from "./places";

const SAMPLE = `#places-us v1
Seattle\tWA\t47.619\t-122.352\t780995
Spokane\tWA\t47.667\t-117.433\t230609
Salt Lake City\tUT\t40.777\t-111.931\t217783
Springfield\tMO\t37.194\t-93.293\t170596
Springfield\tIL\t39.791\t-89.645\t112949
Port Lavaca\tTX\t28.615\t-96.626\t11000
Louisiana\tMO\t39.443\t-91.050\t3000
New York\tNY\t40.663\t-73.939\t8478072
Los Angeles\tCA\t34.019\t-118.411\t3878704
Nashville\tTN\t36.172\t-86.785\t704963
Nashville\tNC\t35.969\t-77.957\t5850
Santa Fe\tNM\t35.667\t-105.964\t88000
Santé\tWA\t47.0\t-120.0\t1500
`;
const index: PlaceIndex = parsePlaces(SAMPLE);
const labels = (q: string, limit?: number) => searchPlaces(index, q, limit).map((s) => s.label);

describe("parsePlaces", () => {
  it("reads the lines and skips the header and anything malformed", () => {
    const i = parsePlaces("#h\nA\tWA\t1.5\t2.5\t100\nbroken line\nB\tXX\tnot\t3\t10\nC\tOR\t91\t0\t10\nD\tOR\t10\t20\t5\n");
    expect(i.entries.map((e) => e.name)).toEqual(["A", "D"]);
  });

  it("is the sample size", () => {
    expect(index.entries).toHaveLength(13);
  });
});

describe("searchPlaces", () => {
  it("matches the beginning of the name, case and accents aside, the biggest place first", () => {
    expect(labels("spr")).toEqual(["Springfield, MO", "Springfield, IL"]);
    expect(labels("SEAT")).toEqual(["Seattle, WA"]);
    expect(labels("sante")).toEqual(["Santé, WA"]);
    expect(labels("sant")).toEqual(["Santa Fe, NM", "Santé, WA"]);
  });

  it("puts names that start with the text before names that only have a word that does", () => {
    expect(labels("lake")).toEqual(["Salt Lake City, UT"]);
    expect(labels("yo")).toEqual(["New York, NY"]);
  });

  it('understands "city st" and "city, st"', () => {
    expect(labels("springfield il")).toEqual(["Springfield, IL"]);
    expect(labels("springfield, il")).toEqual(["Springfield, IL"]);
    expect(labels("Seattle WA")).toEqual(["Seattle, WA"]);
    expect(labels("nashville nc")).toEqual(["Nashville, NC"]);
    expect(labels("spr, mo")).toEqual(["Springfield, MO"]);
  });

  it("a trailing pair of letters that is also a state does not hide the name (port la = Port Lavaca)", () => {
    expect(labels("port la")).toEqual(["Port Lavaca, TX"]);
    expect(labels("louisiana")).toEqual(["Louisiana, MO"]);
  });

  it("a state with no such place finds nothing", () => {
    expect(labels("seattle or")).toEqual([]);
  });

  it("respects the limit and needs two letters", () => {
    expect(labels("s", 1)).toEqual([]);
    expect(labels("sp", 1)).toHaveLength(1);
    expect(labels("")).toEqual([]);
    expect(labels("   ")).toEqual([]);
  });

  it("returns the coordinates and the population with each suggestion", () => {
    expect(searchPlaces(index, "seattle")[0]).toEqual({ label: "Seattle, WA", lat: 47.619, lon: -122.352, pop: 780995 });
  });

  it("text that looks like coordinates or is hostile finds nothing and never throws", () => {
    expect(labels("47.6, -122.3")).toEqual([]);
    expect(labels("<script>alert(1)</script>")).toEqual([]);
    expect(labels("a".repeat(500))).toEqual([]);
    expect(labels("(((")).toEqual([]);
  });
});

describe("pickFor and resolveTyped", () => {
  it("a suggestion becomes a pick: the text shown and the coordinates sent", () => {
    const s = searchPlaces(index, "spokane")[0]!;
    expect(pickFor(s)).toEqual({ label: "Spokane, WA", lat: 47.667, lon: -117.433 });
  });

  it('a typed "City, ST" that is exactly a place is resolved without a pick', () => {
    expect(resolveTyped(index, "Seattle, WA")).toEqual({ label: "Seattle, WA", lat: 47.619, lon: -122.352 });
    expect(resolveTyped(index, "  seattle,wa ")).toEqual({ label: "Seattle, WA", lat: 47.619, lon: -122.352 });
    expect(resolveTyped(index, "Seattle")).toBeNull();
    expect(resolveTyped(index, "Seattle, OR")).toBeNull();
    expect(resolveTyped(index, "47.6, -122.3")).toBeNull();
  });

  it("the state may follow with a comma, a space or stray punctuation, in any case, and accents and dots do not matter", () => {
    const seattle = { label: "Seattle, WA", lat: 47.619, lon: -122.352 };
    for (const text of ["Seattle WA", "seattle  wa", "SEATTLE,WA", "Seattle , WA", "Seattle, WA.", "  Seattle,   wa  "]) expect(resolveTyped(index, text), text).toEqual(seattle);
    expect(resolveTyped(index, "Salt Lake City UT")?.label).toBe("Salt Lake City, UT");
    expect(resolveTyped(index, "Sante, WA")?.label).toBe("Santé, WA");
  });

  it("is a place only when the name and the state are both exactly one of the index", () => {
    expect(resolveTyped(index, "Springfield, MO")?.lat).toBe(37.194);
    expect(resolveTyped(index, "Springfield, IL")?.lat).toBe(39.791);
    expect(resolveTyped(index, "Spring, MO")).toBeNull();
    expect(resolveTyped(index, "Seattle WA extra")).toBeNull();
    expect(resolveTyped(index, "Los Angeles")).toBeNull(); // "Angeles" is not a state
    expect(resolveTyped(index, "Seattle, ZZ")).toBeNull();
  });

  it("placeLabel writes City, ST", () => {
    expect(placeLabel({ name: "Boise City", st: "ID" })).toBe("Boise City, ID");
  });
});

describe("the real index", () => {
  const real = parsePlaces(readFileSync(new URL("../data/places-us.tsv", import.meta.url), "utf8"));
  it("is big enough and knows the trips of the examples", () => {
    expect(real.entries.length).toBeGreaterThan(8000);
    for (const [q, label] of [
      ["Seattle", "Seattle, WA"],
      ["Spokane", "Spokane, WA"],
      ["Denver", "Denver, CO"],
      ["Salt Lake", "Salt Lake City, UT"],
      ["Flagstaff", "Flagstaff, AZ"],
      ["los ang", "Los Angeles, CA"],
    ] as const) {
      expect(searchPlaces(real, q)[0]?.label, q).toBe(label);
    }
  });
  it("answers in under 20 ms even for a short query", () => {
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) searchPlaces(real, "sa");
    expect((performance.now() - t0) / 20).toBeLessThan(20);
  });
});
