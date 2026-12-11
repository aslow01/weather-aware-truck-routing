// Fails when the built JS or CSS (gzip) is over budget, or when the fonts are over their limit.
// Budgets: see docs/DECISIONS.md ("Quality budgets"). 1 KB = 1000 bytes, as Vite prints it.
// The entry chunk (the one index.html loads) carries the app and the English catalog and has the JS budget. The other
// languages are separate chunks, loaded only when that language is chosen: each has its own, smaller budget.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";

const BUDGET_KB = { js: 185, css: 27, fontsRaw: 150, languageChunk: 15 };
const dist = join(import.meta.dirname, "..", "dist");
const dir = join(dist, "assets");
const entry = /src="\/assets\/([^"]+\.js)"/.exec(readFileSync(join(dist, "index.html"), "utf8"))?.[1];

const sum = { js: 0, css: 0, fontsRaw: 0 };
const lazy = [];
for (const name of readdirSync(dir)) {
  const bytes = readFileSync(join(dir, name));
  const ext = extname(name);
  if (ext === ".js" && name === entry) sum.js += gzipSync(bytes).length;
  else if (ext === ".js") lazy.push({ name, kb: gzipSync(bytes).length / 1000 });
  else if (ext === ".css") sum.css += gzipSync(bytes).length;
  else if (ext === ".woff2") sum.fontsRaw += bytes.length;
}

let failed = !entry;
if (!entry) console.log("FAIL could not find the entry script in dist/index.html");
for (const [key, limit] of Object.entries(BUDGET_KB)) {
  if (key === "languageChunk") continue;
  const kb = sum[key] / 1000;
  const ok = kb <= limit;
  failed ||= !ok;
  const label = key === "fontsRaw" ? "fonts (woff2)" : key === "js" ? "js entry (gzip)" : `${key} (gzip)`;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${kb.toFixed(2)} KB (budget ${limit} KB)`);
}
for (const { name, kb } of lazy) {
  const ok = kb <= BUDGET_KB.languageChunk;
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} language chunk ${name} (gzip): ${kb.toFixed(2)} KB (budget ${BUDGET_KB.languageChunk} KB)`);
}
process.exit(failed ? 1 : 0);
