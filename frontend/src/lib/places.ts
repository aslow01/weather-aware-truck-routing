/** US places for the autocomplete: parsed from the compact file `data/places-us.tsv` (see scripts/build-places.mjs). */
export interface PlaceEntry {
  name: string;
  st: string;
  lat: number;
  lon: number;
  pop: number;
  /** The name as it is searched: lower case, without accents. */
  key: string;
}
export interface PlaceIndex {
  entries: readonly PlaceEntry[];
  states: ReadonlySet<string>;
}
export interface Suggestion {
  label: string;
  lat: number;
  lon: number;
  pop: number;
}
/** What the form keeps when a suggestion is picked (or a typed place is resolved): the text shown and where it is. */
export interface PlacePick {
  label: string;
  lat: number;
  lon: number;
}

export const MIN_QUERY = 2;
const MAX_QUERY = 100;

export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const placeLabel = (p: { name: string; st: string }): string => `${p.name}, ${p.st}`;

/** The file is sorted by population, largest first, so a scan finds the best matches first. */
export function parsePlaces(text: string): PlaceIndex {
  const entries: PlaceEntry[] = [];
  const states = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [name, st, lat, lon, pop] = line.split("\t");
    const la = Number(lat);
    const lo = Number(lon);
    if (!name || !st || st.length !== 2 || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) continue;
    entries.push({ name, st, lat: la, lon: lo, pop: Number(pop) || 0, key: normalize(name) });
    states.add(st.toLowerCase());
  }
  return { entries, states };
}

/** "seattle wa", "seattle, wa": the text before a trailing two-letter state of the index. */
function splitState(index: PlaceIndex, q: string): { name: string; st: string } | null {
  const m = /^(.+?)[ ,]+([a-z]{2})$/.exec(q);
  if (!m || !index.states.has(m[2] as string)) return null;
  return { name: m[1] as string, st: m[2] as string };
}

function matches(index: PlaceIndex, name: string, st: string | null, limit: number): Suggestion[] {
  const starts: PlaceEntry[] = [];
  const words: PlaceEntry[] = [];
  const wordNeedle = ` ${name}`;
  for (const e of index.entries) {
    if (st && e.st.toLowerCase() !== st) continue;
    if (e.key.startsWith(name)) {
      starts.push(e);
      if (starts.length >= limit) break;
    } else if (words.length < limit && ` ${e.key}`.includes(wordNeedle)) words.push(e);
  }
  return [...starts, ...words].slice(0, limit).map((e) => ({ label: placeLabel(e), lat: e.lat, lon: e.lon, pop: e.pop }));
}

/** Names that start with the text first, then names with a word that does; each group biggest place first. */
export function searchPlaces(index: PlaceIndex, query: string, limit = 8): Suggestion[] {
  if (query.length > MAX_QUERY) return [];
  const q = normalize(query);
  if (q.length < MIN_QUERY || /^[\d ]+$/.test(q)) return [];
  const withState = splitState(index, q);
  if (withState) {
    const found = matches(index, withState.name, withState.st, limit);
    if (found.length > 0) return found;
  }
  return matches(index, q, null, limit);
}

export const pickFor = (s: Suggestion): PlacePick => ({ label: s.label, lat: s.lat, lon: s.lon });

/**
 * A place typed in full as "City, ST" (or "City ST") is the same place a suggestion would have been: the name and the state
 * are both exactly one entry of the index. Case, accents, dots and the separator between them do not matter.
 */
export function resolveTyped(index: PlaceIndex, text: string): PlacePick | null {
  if (text.length > MAX_QUERY) return null;
  const m = /^(.+) ([a-z]{2})$/.exec(normalize(text));
  if (!m || !index.states.has(m[2] as string)) return null;
  const key = m[1] as string;
  const st = m[2] as string;
  const hit = index.entries.find((e) => e.st.toLowerCase() === st && e.key === key);
  return hit ? { label: placeLabel(hit), lat: hit.lat, lon: hit.lon } : null;
}
