import { type CostAssumptions, DEFAULT_COST, costFromSearch, withCostParams } from "./cost";

/**
 * The cost assumptions as a tiny external store: the cost panel, the route cards and the print sheet read the same
 * values without lifting state through App. `get()` returns the same object until something really changes
 * (what `useSyncExternalStore` needs).
 */
export interface CostStore {
  get(): CostAssumptions;
  set(patch: Partial<CostAssumptions>): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
}

export function createCostStore(initial: CostAssumptions, onChange?: (a: CostAssumptions) => void): CostStore {
  let state: CostAssumptions = { ...initial };
  const listeners = new Set<() => void>();
  const commit = (next: CostAssumptions) => {
    if ((Object.keys(next) as Array<keyof CostAssumptions>).every((k) => next[k] === state[k])) return;
    state = next;
    onChange?.(state);
    for (const l of [...listeners]) l();
  };
  return {
    get: () => state,
    set: (patch) => commit({ ...state, ...patch }),
    reset: () => commit({ ...DEFAULT_COST }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** The app's store: starts from the address bar and keeps it in sync (replaceState, no history entries). */
export const costStore: CostStore = createCostStore(
  typeof window === "undefined" ? { ...DEFAULT_COST } : costFromSearch(window.location.search),
  (a) => {
    if (typeof window === "undefined") return;
    const search = withCostParams(window.location.search, a);
    window.history.replaceState(null, "", `${window.location.pathname}${search}${window.location.hash}`);
  },
);
