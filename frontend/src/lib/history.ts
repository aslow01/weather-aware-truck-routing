/**
 * History of plans: the last 10 trips, kept in this browser only (summary, no checkpoints, no geometry).
 * Running the same trip again replaces its entry, so the list is 10 different trips.
 */
import { type PlanSnapshot, isPlanSnapshot, withoutCheckpoints } from "./snapshot";
import { type JsonStore, type KeyValueStorage, createJsonStore, isRecord } from "./store";

export const HISTORY_LIMIT = 10;
export const HISTORY_KEY = "wtr.history";

export interface HistoryEntry {
  /** Stable per trip query. */
  id: string;
  savedAt: number;
  snapshot: PlanSnapshot;
}

/** Short stable id (djb2) of the plan query. */
export function historyId(query: string): string {
  let h = 5381;
  for (let i = 0; i < query.length; i++) h = ((h << 5) + h + query.charCodeAt(i)) | 0;
  return `h${(h >>> 0).toString(36)}`;
}

export function addEntry(list: readonly HistoryEntry[], snapshot: PlanSnapshot, now: number): HistoryEntry[] {
  const id = historyId(snapshot.query);
  const entry: HistoryEntry = { id, savedAt: now, snapshot: withoutCheckpoints(snapshot) };
  return [entry, ...list.filter((e) => e.id !== id)].slice(0, HISTORY_LIMIT);
}

export function removeEntry(list: readonly HistoryEntry[], id: string): HistoryEntry[] {
  return list.filter((e) => e.id !== id);
}

/** Undo of a delete: the entry goes back to its old position (unless it is already there). */
export function restoreEntry(list: readonly HistoryEntry[], entry: HistoryEntry, index: number): HistoryEntry[] {
  if (list.some((e) => e.id === entry.id)) return [...list];
  const at = Math.max(0, Math.min(index, list.length));
  return [...list.slice(0, at), entry, ...list.slice(at)].slice(0, HISTORY_LIMIT);
}

export type Age = { unit: "now" | "min" | "h" | "d"; n: number };

/** How long ago, coarse: the text is built by the caller (i18n). */
export function relativeAge(savedAt: number, now: number): Age {
  const ms = Math.max(0, now - savedAt);
  const min = Math.floor(ms / 60_000);
  if (min < 1) return { unit: "now", n: 0 };
  if (min < 60) return { unit: "min", n: min };
  const h = Math.floor(min / 60);
  if (h < 24) return { unit: "h", n: h };
  return { unit: "d", n: Math.floor(h / 24) };
}

export function isHistory(x: unknown): x is HistoryEntry[] {
  return (
    Array.isArray(x) &&
    x.length <= HISTORY_LIMIT &&
    x.every((e) => isRecord(e) && typeof e["id"] === "string" && e["id"].length <= 20 && typeof e["savedAt"] === "number" && Number.isFinite(e["savedAt"]) && isPlanSnapshot(e["snapshot"]))
  );
}

export function createHistoryStore(storage?: () => KeyValueStorage | null): JsonStore<HistoryEntry[]> {
  return createJsonStore<HistoryEntry[]>({ key: HISTORY_KEY, version: 1, validate: isHistory, fallback: () => [], ...(storage ? { storage } : {}) });
}
