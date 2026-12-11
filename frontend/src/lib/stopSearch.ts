import type { StopNeed, StopPlace, StopsResponse } from "../api/types";

/** A search for truck stops around one HOS stop, run on demand. */
export type StopSearchState =
  | { status: "loading" }
  | { status: "ok"; places: StopPlace[]; recorded: boolean }
  | { status: "error" };

export type StopsFetcher = (lat: number, lon: number, need: StopNeed, signal: AbortSignal) => Promise<StopsResponse>;

/** Same point to ~100 m: what the server caches on too. */
export function searchKey(lat: number, lon: number): string {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

/**
 * Remembers what was found around each stop, so closing and reopening the table does not ask again.
 * Nothing here is persisted: a reload starts clean. React reads it through `subscribe` / `snapshot`.
 */
export class StopSearchStore {
  private states = new Map<string, StopSearchState>();
  private aborts = new Map<string, AbortController>();
  private listeners = new Set<() => void>();
  private snap: ReadonlyMap<string, StopSearchState> = new Map();

  constructor(private readonly fetcher: StopsFetcher) {}

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  readonly snapshot = (): ReadonlyMap<string, StopSearchState> => this.snap;

  get(lat: number, lon: number): StopSearchState | undefined {
    return this.states.get(searchKey(lat, lon));
  }

  /** Start a search unless one is running or done. `retry` also re-runs a failed one. */
  find(lat: number, lon: number): void {
    const key = searchKey(lat, lon);
    const current = this.states.get(key);
    if (current && current.status !== "error") return;
    const ctl = new AbortController();
    this.aborts.set(key, ctl);
    this.set(key, { status: "loading" });
    this.fetcher(lat, lon, "any", ctl.signal).then(
      (res) => {
        if (this.aborts.get(key) !== ctl) return;
        this.aborts.delete(key);
        this.set(key, { status: "ok", places: res.stops, recorded: res.meta.mode === "fixture" });
      },
      () => {
        if (this.aborts.get(key) !== ctl) return;
        this.aborts.delete(key);
        this.set(key, { status: "error" });
      },
    );
  }

  /** Forget every search (a different trip) and cancel the ones in flight. */
  clear(): void {
    for (const ctl of this.aborts.values()) ctl.abort();
    this.aborts.clear();
    this.states.clear();
    this.emit();
  }

  private set(key: string, state: StopSearchState): void {
    this.states.set(key, state);
    this.emit();
  }

  private emit(): void {
    this.snap = new Map(this.states);
    for (const fn of this.listeners) fn();
  }
}
