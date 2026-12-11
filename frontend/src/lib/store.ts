/**
 * Versioned localStorage with a schema check, safe against a blocked, full or tampered storage.
 * Everything saved here is a convenience copy (history, watch, fleet board): losing it is never an error.
 */

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** More than this is not something this app wrote; it is not parsed. */
export const MAX_STORED_CHARS = 600_000;

export function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** In-memory storage for tests and for a browser that blocks `localStorage`. */
export function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

/** `localStorage` when the browser allows touching it; null when it is blocked (private mode, policy). */
export function browserStorage(): KeyValueStorage | null {
  try {
    const s = window.localStorage;
    const probe = "wtr.probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export interface JsonStoreOptions<T> {
  key: string;
  version: number;
  /** Type guard for the saved data. A failed check discards the saved value. */
  validate(data: unknown): data is T;
  fallback(): T;
  /** Injectable for tests; defaults to the browser storage. */
  storage?: () => KeyValueStorage | null;
}

export interface JsonStore<T> {
  available(): boolean;
  read(): T;
  /** False when the storage is blocked or full; the previous value stays. */
  write(value: T): boolean;
  clear(): void;
}

export function createJsonStore<T>(opts: JsonStoreOptions<T>): JsonStore<T> {
  const storage = opts.storage ?? browserStorage;
  const drop = (s: KeyValueStorage) => {
    try {
      s.removeItem(opts.key);
    } catch {
      /* nothing else to do */
    }
  };
  return {
    available: () => storage() !== null,
    read() {
      const s = storage();
      if (!s) return opts.fallback();
      let raw: string | null;
      try {
        raw = s.getItem(opts.key);
      } catch {
        return opts.fallback();
      }
      if (raw === null) return opts.fallback();
      if (raw.length > MAX_STORED_CHARS) {
        // Not something this app wrote: do not keep it taking up the quota.
        drop(s);
        return opts.fallback();
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed) && parsed["v"] === opts.version && opts.validate(parsed["data"])) return parsed["data"];
      } catch {
        /* corrupt JSON: handled below */
      }
      drop(s);
      return opts.fallback();
    },
    write(value) {
      const s = storage();
      if (!s) return false;
      try {
        const text = JSON.stringify({ v: opts.version, data: value });
        if (text.length > MAX_STORED_CHARS) return false;
        s.setItem(opts.key, text);
        return true;
      } catch {
        return false;
      }
    },
    clear() {
      const s = storage();
      if (s) drop(s);
    },
  };
}
