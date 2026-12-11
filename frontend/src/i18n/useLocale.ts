import { useSyncExternalStore } from "react";
import { type Locale, getLocale, subscribeLocale } from "./locale";

/** Re-renders the caller when the language changes. `App` calls it once, so the whole tree follows. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
