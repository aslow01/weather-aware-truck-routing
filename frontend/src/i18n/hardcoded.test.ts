import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * CI guard: no visible text is written into the interface code. Text goes through `t("key")` so every language has it.
 * The scan reads the source of every component and looks for JSX text, for text attributes (aria-label, title,
 * placeholder, alt...) and for strings handed to the places the user reads (announcements, `textContent`, Leaflet
 * titles). A line that is fine as written goes in ALLOWED, with the reason.
 */

const SRC = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(decodeURIComponent(SRC)).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|testPlan|testLocales|[\\/]i18n[\\/](en|es|fr|pt)(\.|\.ts)/.test(f));
const rel = (f: string) => relative(decodeURIComponent(SRC), f).replaceAll("\\", "/");

/** Text that reads the same in every language: units, acronyms, symbols, proper names. */
const NEUTRAL = /^(lb|mi|mph|in\/hr|h|min|ETA|UTC|OpenStreetMap|Open-Meteo\.com|CSV|JSON|PDF|GPS|USD|ES|EN|FR|PT|[A-C★→·–—+\-/0-9\s.,:%()]*)$/;

/** `file: exact trimmed line` -> why it is allowed. */
const ALLOWED: Record<string, string> = {};

interface Hit {
  file: string;
  line: number;
  text: string;
}

function scan(file: string): Hit[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const hits: Hit[] = [];
  const isTsx = file.endsWith(".tsx");
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) return;
    const found: string[] = [];
    if (isTsx) {
      // JSX text on one line: >Some words<
      for (const m of line.matchAll(/>([^<>{}=()?[\]]*[A-Za-z]{2,}[^<>{}=()?[\]]*)</g)) found.push(m[1] as string);
      // A line that is only text, between tags written on other lines: two or more words, or one word after a tag.
      const afterTag = (lines[i - 1] ?? "").trim().endsWith(">");
      if (/^[A-Z][a-z]+(?: [A-Za-z'’,.…\-–]+)+[.:…?]?$/.test(line) || (afterTag && /^[A-Z][a-z]+$/.test(line))) found.push(line);
      // Text attributes with a literal value.
      for (const m of line.matchAll(/\b(aria-label|aria-description|aria-placeholder|title|placeholder|alt)="([^"]*[A-Za-z][^"]*)"/g)) found.push(m[2] as string);
    }
    // Places the user reads, in .ts and .tsx: announcements, textContent, Leaflet titles.
    for (const m of line.matchAll(/\b(?:announce|setLiveMessage|setAttribute\(\s*"(?:aria-label|title)"\s*,)\(?\s*["'`]([^"'`]*[A-Za-z]{3,}[^"'`]*)["'`]/g)) found.push(m[1] as string);
    for (const m of line.matchAll(/\btextContent\s*=\s*["'`]([^"'`]*[A-Za-z]{3,}[^"'`]*)["'`]/g)) found.push(m[1] as string);
    for (const text of found) {
      const t = text.trim();
      if (NEUTRAL.test(t)) continue;
      if (ALLOWED[`${rel(file)}: ${line}`]) continue;
      hits.push({ file: rel(file), line: i + 1, text: t });
    }
  });
  return hits;
}

describe("no visible text outside the catalog", () => {
  it("scans real files", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  it("finds no JSX text, text attribute or announcement written as a literal", () => {
    const hits = files.flatMap(scan);
    expect(hits.map((h) => `${h.file}:${h.line}  ${h.text}`)).toEqual([]);
  });

  it("the scan itself catches what it should", () => {
    // A guard that never fires is worthless: run it on a sample.
    const sample = ['<p className="x">Hello there</p>', '<button aria-label="Close it">', 'announce("Saved the plan");'];
    const hits = sample.flatMap((s) => {
      const out: string[] = [];
      for (const m of s.matchAll(/>([^<>{}=()?[\]]*[A-Za-z]{2,}[^<>{}=()?[\]]*)</g)) out.push(m[1] as string);
      for (const m of s.matchAll(/\b(aria-label)="([^"]*[A-Za-z][^"]*)"/g)) out.push(m[2] as string);
      for (const m of s.matchAll(/\bannounce\(\s*["'`]([^"'`]*[A-Za-z]{3,}[^"'`]*)["'`]/g)) out.push(m[1] as string);
      return out;
    });
    expect(hits).toEqual(["Hello there", "Close it", "Saved the plan"]);
  });
});
