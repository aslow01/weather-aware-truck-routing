import { useCallback, useRef, useState } from "react";
import type { JsonStore } from "../lib/store";

/**
 * React state backed by a `JsonStore`. `update` reads the latest value from a ref (async callbacks never see a
 * stale one), saves it, and reports whether the browser accepted the write.
 */
export function useStored<T>(store: JsonStore<T>) {
  const [value, setValue] = useState<T>(() => store.read());
  const latest = useRef(value);
  const [writable, setWritable] = useState(() => store.available());

  const update = useCallback(
    (change: (prev: T) => T): T => {
      const next = change(latest.current);
      latest.current = next;
      setValue(next);
      setWritable(store.write(next));
      return next;
    },
    [store],
  );

  return { value, latest, update, writable };
}
