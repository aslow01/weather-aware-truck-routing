import { createContext, useContext, useId, useState, useSyncExternalStore } from "react";
import type { Stop, StopPlace } from "../api/types";
import { t } from "../i18n";
import { type PlaceFit, preferAhead } from "../lib/placeOnRoute";
import { formatMilesNumber } from "../lib/format";
import { distanceUnit } from "../lib/units";
import { placeDistance, placeName, placeTags } from "../lib/stopPlaces";
import { type StopSearchState, type StopSearchStore, searchKey } from "../lib/stopSearch";
import { stopTitle } from "../lib/stops";
import { SpinnerIcon } from "./icons";
import { track } from "../lib/track";

/** What the table needs to look for truck stops around a rest or break: the store and a way to show a place. */
export interface StopSuggestionsApi {
  store: StopSearchStore;
  /** The deployment serves recorded places, not live ones. */
  recorded: boolean;
  showOnMap(lat: number, lon: number): void;
  /** Where a place sits against the route being shown (null when there is no line to compare with). */
  fit(stop: Stop, place: StopPlace): PlaceFit | null;
}

/** `Ahead on route`, `Behind on route`, or `9 mi off route, 18 mi round trip`. */
function fitText(fit: PlaceFit): string {
  if (fit.onRoute) return fit.ahead ? t("stops.fit.ahead") : t("stops.fit.behind");
  return t("stops.fit.off", { miles: formatMilesNumber(fit.offMi), round: formatMilesNumber(fit.offMi * 2), unit: distanceUnit() });
}

export const StopSuggestionsContext = createContext<StopSuggestionsApi | null>(null);

function useSearch(api: StopSuggestionsApi, stop: Stop): StopSearchState | undefined {
  const all = useSyncExternalStore(api.store.subscribe, api.store.snapshot);
  return all.get(searchKey(stop.lat, stop.lon));
}

/** The second line of a stop row: a button, or what was found, or why nothing was. Place text is OSM data: text only. */
export function StopSuggestions({ stop }: { stop: Stop }) {
  const api = useContext(StopSuggestionsContext);
  if (!api) return null;
  return <Inner api={api} stop={stop} />;
}

const fitLabel = (fit: PlaceFit | null): string => (fit ? ` · ${fitText(fit)}` : "");

function Inner({ api, stop }: { api: StopSuggestionsApi; stop: Stop }) {
  const state = useSearch(api, stop);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const find = () => { track("stops_requested"); api.store.find(stop.lat, stop.lon); };

  if (!state) {
    return (
      <div className="stop-sug">
        <button type="button" className="link-btn" aria-label={t("stops.findName", { title: stopTitle(stop) })} onClick={find}>
          {t("stops.find")}
        </button>
      </div>
    );
  }
  if (state.status === "loading") {
    return (
      <div className="stop-sug" role="status">
        <SpinnerIcon size={12} /> {t("stops.loading")}
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="stop-sug" role="status">
        {t("stops.error")}{" "}
        <button type="button" className="link-btn" onClick={find}>
          {t("stops.retry")}
        </button>
      </div>
    );
  }
  if (state.places.length === 0) {
    return (
      <div className="stop-sug" role="status">
        {t("stops.empty")}
      </div>
    );
  }
  const ordered = preferAhead(state.places, (p) => api.fit(stop, p));
  const [first, ...rest] = ordered;
  const extra = expanded ? rest : [];
  const shown = first ? [first, ...extra] : [];
  return (
    <div className="stop-sug">
      <ul className="stop-sug__list" id={listId}>
        {shown.map((p, i) => (
          <li key={p.id} data-place-kind={p.kind}>
            {i === 0 ? <span className="stop-sug__lead">{t("stops.suggested")} </span> : null}
            <strong>{placeName(p)}</strong>
            <span className="stop-sug__tags">
              {" · "}
              {placeTags(p).join(" · ")}
              {" · "}
              {placeDistance(p)}
              {fitLabel(api.fit(stop, p))}
            </span>{" "}
            <button
              type="button"
              className="link-btn"
              aria-label={t("stops.showOnMapName", { place: placeName(p) })}
              onClick={() => api.showOnMap(p.lat, p.lon)}
            >
              {t("stops.showOnMap")}
            </button>
          </li>
        ))}
      </ul>
      {rest.length > 0 ? (
        <button
          type="button"
          className="link-btn stop-sug__more"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={expanded ? t("stops.lessName") : t("stops.moreName", { count: rest.length })}
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? t("stops.less") : rest.length === 1 ? t("stops.moreOne") : t("stops.moreMany", { count: rest.length })}
        </button>
      ) : null}
      <span className="stop-sug__src">{api.recorded ? t("stops.sourceRecorded") : t("stops.source")}</span>
    </div>
  );
}
