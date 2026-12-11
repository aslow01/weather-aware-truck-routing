import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PlanResponse } from "../api/types";
import { CSV_COLUMNS, checkpointsCsv, csvCell, csvFilename, csvRow, slug } from "./exportCsv";

const plan = JSON.parse(readFileSync(new URL("../../dev-samples/plan.json", import.meta.url), "utf8")) as PlanResponse;

describe("csvCell", () => {
  it("leaves plain text and numbers alone", () => {
    expect(csvCell("Denver")).toBe("Denver");
    expect(csvCell(12.5)).toBe("12.5");
    expect(csvCell(-106.3)).toBe("-106.3");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(null)).toBe("");
  });

  it("quotes commas, quotes and line breaks, doubling the quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
  });

  it("defuses spreadsheet formulas in text: = + - @ tab and carriage return get a leading apostrophe", () => {
    for (const evil of ["=1+1", "+1+1", "-1+1", "@SUM(A1)", "\t=1", "\r=1", '=HYPERLINK("http://x","y")', "=cmd|' /C calc'!A0"]) {
      const cell = csvCell(evil);
      const inner = cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell;
      expect(inner.startsWith("'"), JSON.stringify(evil)).toBe(true);
      expect(inner.slice(1)).toBe(evil);
    }
  });

  it("looks past leading spaces", () => {
    expect(csvCell("  =1+1")).toBe("'  =1+1");
  });

  it("looks past line breaks, no-break and zero-width spaces before the formula sign", () => {
    for (const evil of ["\n=1+1", "\u00a0=1+1", "\u200b=1+1", " \u00a0\n@SUM(1)", "\ufeff-2+3", "\n"]) {
      const cell = csvCell(evil);
      const inner = cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell;
      expect(inner.startsWith("'"), JSON.stringify(evil)).toBe(true);
    }
    expect(csvCell("ok = fine")).toBe("ok = fine");
    expect(csvCell("a\n=1")).toBe('"a\n=1"');
  });

  it("does not touch numbers, so negative coordinates stay numeric", () => {
    expect(csvCell(-0.5)).toBe("-0.5");
  });

  it("a minus inside a word is fine", () => {
    expect(csvCell("Salt Lake-West")).toBe("Salt Lake-West");
  });
});

describe("csvRow", () => {
  it("joins with commas and ends with CRLF handled by the caller", () => {
    expect(csvRow(["a", 1, null, "x,y"])).toBe('a,1,,"x,y"');
  });
});

describe("checkpointsCsv", () => {
  const csv = checkpointsCsv(plan);
  const lines = csv.split("\r\n");

  it("has a header and one row per checkpoint of every route, CRLF separated, ending with a line break", () => {
    expect(lines[0]).toBe(CSV_COLUMNS.join(","));
    const total = plan.routes.reduce((s, r) => s + r.checkpoints.length, 0);
    expect(lines.length).toBe(total + 2); // header + rows + empty tail after the final CRLF
    expect(lines.at(-1)).toBe("");
  });

  it("every row has as many cells as the header", () => {
    for (const row of lines.slice(1, -1)) {
      // The sample has no quoted commas in these columns except reasons and local time; count with a tiny parser.
      expect(parse(row).length).toBe(CSV_COLUMNS.length);
    }
  });

  it("writes the route, the level and the weather as given by the API", () => {
    const first = [...plan.routes].sort((a, b) => a.rank - b.rank)[0]!; // rows follow rank order
    const cp = first.checkpoints[0]!;
    const cells = parse(lines[1]!);
    expect(cells[CSV_COLUMNS.indexOf("route")]).toBe(first.id);
    expect(cells[CSV_COLUMNS.indexOf("level")]).toBe(cp.level);
    expect(cells[CSV_COLUMNS.indexOf("wind_mph")]).toBe(String(cp.weather.wind_mph));
    expect(cells[CSV_COLUMNS.indexOf("eta_utc")]).toBe(cp.eta_utc);
  });

  it("hostile text from the API cannot start a formula", () => {
    const hostile = structuredClone(plan);
    const top = [...hostile.routes].sort((a, b) => a.rank - b.rank)[0]!;
    top.checkpoints[0]!.reasons = ["=HYPERLINK(\"http://evil\",\"x\")", "@SUM(1)"];
    top.checkpoints[0]!.reasons_data = []; // no data for the sentences: the API's own text is the fallback
    const out = checkpointsCsv(hostile).split("\r\n")[1]!;
    const reasons = parse(out)[CSV_COLUMNS.indexOf("reasons")]!;
    expect(reasons.startsWith("'=HYPERLINK")).toBe(true);
  });
});

describe("slug and filename", () => {
  it("lowercase ASCII with dashes", () => {
    expect(slug("Salt Lake City, UT")).toBe("salt-lake-city-ut");
    expect(slug("Zürich — Café")).toBe("zurich-cafe");
    expect(slug("../..\\etc/passwd")).toBe("etc-passwd");
    expect(slug("")).toBe("place");
    expect(slug("***")).toBe("place");
    expect(slug("a".repeat(100)).length).toBeLessThanOrEqual(24);
  });

  it("route-plan_{origin}_{destination}_{date}.csv from the request", () => {
    const request = { ...plan.request, origin: { ...plan.request.origin, query: "Denver, CO" }, destination: { ...plan.request.destination, query: "Salt Lake City, UT" }, departure_local: "2026-12-10T09:00" };
    expect(csvFilename(request, "csv")).toBe("route-plan_denver-co_salt-lake-city-ut_2026-12-10.csv");
    expect(csvFilename(request, "json")).toBe("route-plan_denver-co_salt-lake-city-ut_2026-12-10.json");
  });

  it("a hostile departure string cannot leak into the file name", () => {
    const request = { ...plan.request, departure_local: "../../x" };
    expect(csvFilename(request, "csv")).toMatch(/^route-plan_[a-z0-9-]+_[a-z0-9-]+_[a-z0-9-]+\.csv$/);
  });
});

/** Minimal CSV line parser for the assertions above (quoted cells, doubled quotes). */
function parse(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

describe("checkpointsCsv, the road and weather columns", () => {
  const lines = checkpointsCsv(plan).split("\r\n");
  const header = lines[0]!.split(",");
  const col = (row: string, name: string) => row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[header.indexOf(name)];

  it("adds the weather, the elevation, the pass, the forecast age and the advisories at the end", () => {
    expect(header.slice(-9)).toEqual(["temp_f", "feels_like_f", "condition", "visibility_mi", "precip_probability", "elevation_ft", "high_point", "forecast_lead", "advisories"]);
  });
  it("writes the values as the API gives them (°F, miles, feet), whatever the page shows", () => {
    const row = lines.find((l) => l.startsWith("A,") && col(l, "checkpoint") === "4")!;
    expect(col(row, "temp_f")).toBe("24");
    expect(col(row, "feels_like_f")).toBe("17");
    expect(col(row, "condition")).toBe("snow_heavy");
    expect(col(row, "visibility_mi")).toBe("8.2");
    expect(col(row, "elevation_ft")).toBe("5367");
    expect(col(row, "forecast_lead")).toBe("normal");
  });
  it("names a pass, and an unnamed one is still marked", () => {
    const row = lines.find((l) => l.startsWith("A,") && col(l, "high_point") !== "")!;
    expect(col(row, "high_point")).toBe("high point");
    expect(col(row, "elevation_ft")).toBe("8031");
  });
  it("lists the advisories that cover a checkpoint's mile", () => {
    const withAdvisory = lines.filter((l) => l && col(l, "advisories") !== "");
    expect(withAdvisory.length).toBeGreaterThan(0);
    expect(withAdvisory.some((l) => /(NWS|Demo) High Wind Warning/.test(l))).toBe(true);
  });
  it("writes each checkpoint's time on its own zone's clock and names the zone", () => {
    const rows = lines.slice(1).filter(Boolean);
    expect(rows.every((r) => col(r, "time_zone") === "America/Denver")).toBe(true);
  });
});
