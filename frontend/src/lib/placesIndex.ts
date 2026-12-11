import placesUrl from "../data/places-us.tsv?url";
import { type PlaceIndex, parsePlaces } from "./places";

/** The index once it has been read, or null: callers that cannot wait (a submit) use what is there. */
let loaded: PlaceIndex | null = null;
let loading: Promise<PlaceIndex> | null = null;

export const loadedPlaces = (): PlaceIndex | null => loaded;

/** Fetch and read the places file (once; a failure can be tried again). The file is the app's own, hashed, cached by the browser. */
export function loadPlaces(): Promise<PlaceIndex> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= fetch(placesUrl, { headers: { Accept: "text/plain" } })
    .then((res) => {
      if (!res.ok) throw new Error(`places ${res.status}`);
      return res.text();
    })
    .then((text) => {
      loaded = parsePlaces(text);
      return loaded;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}
