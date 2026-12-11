import { coreMessages } from "./en.core";
import { explainCostExportMessages } from "./en.explain-cost-export";
import { watchHistoryFleetMessages } from "./en.watch-history-fleet";
import { stopsMessages } from "./en.stops";
import { realismMessages } from "./en.realism";

/** The English catalog: the source of truth. `es.ts`, `fr.ts` and `pt.ts` translate exactly these keys. */
export const en = { ...coreMessages, ...explainCostExportMessages, ...watchHistoryFleetMessages, ...stopsMessages, ...realismMessages } as const;
