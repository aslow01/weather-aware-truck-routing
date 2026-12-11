import { useSyncExternalStore } from "react";
import { type UnitSystem, getUnits, subscribeUnits } from "../lib/units";

/** Re-renders the caller when the unit system changes. `App` calls it once, so the whole tree follows. */
export function useUnits(): UnitSystem {
  return useSyncExternalStore(subscribeUnits, getUnits, getUnits);
}
