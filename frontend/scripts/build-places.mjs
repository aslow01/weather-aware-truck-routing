// Builds the compact US places index used by the city autocomplete (src/data/places-us.tsv).
//
// Sources (US Census Bureau, public domain):
//   - Gazetteer, places file: names and internal points (latitude, longitude).
//   - City and town population estimates (sub-est), to rank places and drop the tiny ones. Incorporated places only:
//     the Gazetteer has no population and the estimates do not cover census designated places (CDPs).
//
// Usage (download into a folder outside the repository, then pass the two files):
//   curl -L -o gaz.zip https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_place_national.zip
//   curl -L -o sub-est.csv https://www2.census.gov/programs-surveys/popest/datasets/2020-2024/cities/totals/sub-est2024.csv
//   (unzip gaz.zip, then)
//   node scripts/build-places.mjs <2025_Gaz_place_national.txt> <sub-est2024.csv> [out.tsv] [minPopulation]  (default 1000)
//
// Output: a header line, then one line per place, sorted by population (largest first):
//   Name <TAB> ST <TAB> lat <TAB> lon <TAB> population
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [gazPath, subPath, outArg, minArg] = process.argv.slice(2);
if (!gazPath || !subPath) {
  console.error("usage: node scripts/build-places.mjs <gazetteer places .txt> <sub-est .csv> [out.tsv] [minPopulation]");
  process.exit(2);
}
const out = resolve(outArg ?? resolve(import.meta.dirname, "..", "src", "data", "places-us.tsv"));
const MIN_POP = Number(minArg ?? 1000);
const POP_COLUMN = "POPESTIMATE2024";

// 50 states and DC: the planner covers the contiguous US and its neighbours; territories are left out.
const STATES = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "),
);

/** Suffixes the Census adds to a place name ("Seattle city"), longest first. */
const SUFFIXES = [
  " metropolitan government",
  " metro government",
  " consolidated government",
  " unified government",
  " urban county",
  " city and borough",
  " municipality",
  " borough",
  " village",
  " town",
  " city",
  " CDP",
];
/** Consolidated governments whose Census name is not what people type. */
const ALIASES = new Map([
  ["Nashville-Davidson", "Nashville"],
  ["Louisville/Jefferson County", "Louisville"],
  ["Lexington-Fayette", "Lexington"],
  ["Augusta-Richmond County", "Augusta"],
  ["Athens-Clarke County", "Athens"],
  ["Macon-Bibb County", "Macon"],
  ["Butte-Silver Bow", "Butte"],
  ["Anaconda-Deer Lodge County", "Anaconda"],
  ["Urban Honolulu", "Honolulu"],
]);

function cleanName(raw) {
  let name = raw.replace(/ \(balance\)$/, "");
  for (const suffix of SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  name = name.trim();
  return ALIASES.get(name) ?? name;
}

function parseCsvLine(line) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      cells.push(cur);
      cur = "";
    } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

// Population by GEOID (state FIPS + place FIPS) for incorporated places (162) and balances of consolidated cities (172).
const subLines = readFileSync(subPath, "utf8").split(/\r?\n/).filter(Boolean);
const head = parseCsvLine(subLines[0]);
const col = (n) => {
  const i = head.indexOf(n);
  if (i < 0) throw new Error(`column ${n} not found in ${subPath}`);
  return i;
};
const [cLevel, cState, cPlace, cPop] = [col("SUMLEV"), col("STATE"), col("PLACE"), col(POP_COLUMN)];
const population = new Map();
for (const line of subLines.slice(1)) {
  const c = parseCsvLine(line);
  if (c[cLevel] !== "162" && c[cLevel] !== "172") continue;
  const pop = Number(c[cPop]);
  if (Number.isFinite(pop)) population.set(`${c[cState]}${c[cPlace]}`, pop);
}

const gazLines = readFileSync(gazPath, "utf8").split(/\r?\n/).filter(Boolean);
const gazHead = gazLines[0].split("|").map((s) => s.trim());
const g = (n) => {
  const i = gazHead.indexOf(n);
  if (i < 0) throw new Error(`column ${n} not found in ${gazPath}`);
  return i;
};
const [gState, gGeoid, gName, gLat, gLon] = [g("USPS"), g("GEOID"), g("NAME"), g("INTPTLAT"), g("INTPTLONG")];

const best = new Map(); // "name|ST" -> row (the bigger place wins a repeated name inside one state)
for (const line of gazLines.slice(1)) {
  const c = line.split("|").map((s) => s.trim());
  const st = c[gState];
  if (!STATES.has(st)) continue;
  const pop = population.get(c[gGeoid]);
  if (pop === undefined || pop < MIN_POP) continue;
  const name = cleanName(c[gName]);
  const lat = Number(c[gLat]);
  const lon = Number(c[gLon]);
  if (!name || name.includes("\t") || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  const key = `${name}|${st}`;
  const prev = best.get(key);
  if (!prev || prev.pop < pop) best.set(key, { name, st, lat, lon, pop });
}

const rows = [...best.values()].sort((a, b) => b.pop - a.pop || a.name.localeCompare(b.name) || a.st.localeCompare(b.st));
const text =
  `#places-us v1 gazetteer=2025 population=2024 min=${MIN_POP}\n` +
  rows.map((r) => `${r.name}\t${r.st}\t${r.lat.toFixed(3)}\t${r.lon.toFixed(3)}\t${r.pop}`).join("\n") +
  "\n";
writeFileSync(out, text);
console.log(`${rows.length} places (population >= ${MIN_POP}), ${(Buffer.byteLength(text) / 1000).toFixed(0)} KB -> ${out}`);
