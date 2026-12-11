import { describe, expect, it } from "vitest";
import type { StopPlace } from "../api/types";
import { mergePlaces, placeLine, placeName, placeTags, safeOsmUrl } from "./stopPlaces";

const base: StopPlace = {
  id: "node/1", kind: "fuel", name: "Pilot Travel Center", brand: null, lat: 40, lon: -105, distance_mi: 3.2,
  hgv: "yes", hgv_diesel: true, hgv_spaces: 6, toilets: true, shower: null, open_24_7: true,
  osm_url: "https://www.openstreetmap.org/node/1",
};

describe("stop places", () => {
  it("names a place by its name, then its brand, then what it is", () => {
    expect(placeName(base)).toBe("Pilot Travel Center");
    expect(placeName({ ...base, name: null, brand: "Love's" })).toBe("Love's");
    expect(placeName({ ...base, name: "  ", brand: null })).toBe("Unnamed fuel station");
    expect(placeName({ ...base, name: null, kind: "rest_area" })).toBe("Unnamed rest area");
  });

  it("lists what is known, never what is unknown, at most four facts", () => {
    expect(placeTags(base)).toEqual(["Fuel", "Truck diesel", "6 truck spaces", "Toilets"]);
    expect(placeTags({ ...base, kind: "rest_area", hgv_diesel: null, hgv_spaces: null, toilets: null, open_24_7: null })).toEqual(["Rest area"]);
  });

  it("writes one line", () => {
    expect(placeLine({ ...base, hgv_spaces: null, toilets: null, open_24_7: null })).toBe("Pilot Travel Center · Fuel · Truck diesel · 3.2\u00a0mi");
  });

  it("keeps hostile OSM text as plain text", () => {
    const evil = `<img src=x onerror=alert(1)>"&'`;
    expect(placeName({ ...base, name: evil })).toBe(evil);
  });

  it("merges searches without repeating a place", () => {
    const a = { ...base, id: "node/1" };
    const b = { ...base, id: "node/2" };
    expect(mergePlaces([[a, b], [b, { ...a, id: "node/3" }]]).map((p) => p.id)).toEqual(["node/1", "node/2", "node/3"]);
  });

  it("follows only openstreetmap.org links over https", () => {
    expect(safeOsmUrl(base)).toBe("https://www.openstreetmap.org/node/1");
    expect(safeOsmUrl({ ...base, osm_url: "javascript:alert(1)" })).toBeNull();
    expect(safeOsmUrl({ ...base, osm_url: "https://evil.example/node/1" })).toBeNull();
    expect(safeOsmUrl({ ...base, osm_url: "not a url" })).toBeNull();
  });
});
