import { useSyncExternalStore } from "react";
import type { CostAssumptions } from "../lib/cost";
import { costStore } from "../lib/costStore";

/** The cost assumptions (diesel price, mpg, pay, delay cost); the same values in the panel, the cards and the print sheet. */
export function useCostAssumptions(): CostAssumptions {
  return useSyncExternalStore(costStore.subscribe, costStore.get, costStore.get);
}
