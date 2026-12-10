/**
 * HeatmapDock: forecast scrubber for the weather heatmap.
 *
 * Mounting (for `App` / `MapView`):
 *
 * ```tsx
 * <HeatmapDock
 *   heat={heat}                        // { status, prepared, error }
 *   selectedRoute={selectedRoute}      // RouteOption | null
 *   mapRef={mapRef}                    // RefObject<MapHandle | null>
 *   onRetry={loadHeatmap}
 *   announce={announce}                // the app's single polite live region
 * />
 * ```
 *
 * Props
 * - `heat: HeatState`: `{ status: "idle" | "loading" | "ready" | "error"; prepared: PreparedHeatmap | null;
 *   error: string | { message: string } | null }`. Build `prepared` once with `prepareHeatmap(response)` from
 *   `map/heatRaster` (it throws `HeatmapDataError` on a malformed response: put that in `error`).
 *   `idle` renders nothing (dock hidden before the first plan); `loading` shows the disabled controls and
 *   `Loading weather corridor...`; `error` shows an alert with Retry; `ready` is the full dock. A new `prepared`
 *   resets the dock to +0 h, Risk layer, paused.
 * - `selectedRoute: RouteOption | null`: optional. Drives the truck time and caption (`Route B truck: mile 212`) and
 *   the note `The trip continues after +48 h; see the checkpoint table.` Pass `null` or omit it to turn both off.
 * - `mapRef: RefObject<HeatMapHandle | null>`: structurally satisfied by `MapView`'s `MapHandle`. The dock owns the
 *   heatmap calls: it calls `setHeatmap(prepared)` when ready (and `setHeatmap(null)` when it leaves ready or
 *   unmounts), then `setHeatmapFrame(layer, hour)` on every change, `setHeatmapVisible(visible)` and
 *   `setTruckTime(slotStartMs | null)`. So `App` must NOT call `setHeatmap` itself. `mapRef.current` has to exist
 *   when `heat` becomes `ready` (it does: the heatmap arrives after a plan, long after the map is created).
 * - `onRetry(): void`: Retry button of the error state; reload only the heatmap.
 * - `announce?(message)`: the app's ONE `aria-live="polite"` region. The dock announces `Weather corridor loaded.`
 *   when it becomes ready and `{slider label}. Worst in corridor: {level}.` when Play pauses or ends; never per
 *   tick. `App` must not announce those two itself.
 * - `tz?: string`: optional override of the zone of the label (default: `prepared.tz`).
 *
 * Skip link target: the range input has the id `FORECAST_SLIDER_ID` (`forecast-slider`); focus it from
 * `Skip to forecast slider` when the heatmap is ready.
 *
 * State (`hour`, `layer`, `playing`, `visible`) is local, so a slider step re-renders only this component.
 * Layout: the dock fills the width of its container; the page positions it (bottom center, 32 px offset, width
 * `min(720px, mapWidth - 32px)` on wide screens; below the map on narrow ones). Styles live in
 * `HeatmapDock.module.css` and fall back to the default design tokens.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { RouteOption } from "../api/types";
import { formatMileMarker } from "../lib/format";
import {
  HEAT_LAYERS,
  LAYER_LABEL,
  LAYER_SCALE,
  type HeatLayer,
  levelCss,
} from "../lib/heatColor";
import { LEVELS, LEVEL_INFO } from "../lib/risk";
import { formatSliderLabel } from "../lib/time";
import {
  PLAY_STEP_MS,
  type PreparedHeatmap,
  clampHour,
  hourForKey,
  playStartHour,
  playTick,
  slotStartMs,
  sliderValueText,
  tripContinuesAfterLastFrame,
  worstCaption,
} from "../map/heatRaster";
import { truckMile } from "../map/truck";
import styles from "./HeatmapDock.module.css";

/** Id of the slider, target of the `Skip to forecast slider` link. */
export const FORECAST_SLIDER_ID = "forecast-slider";

/** The part of the map handle the dock uses (`MapView`'s `MapHandle` satisfies it). */
export interface HeatMapHandle {
  setHeatmap(prepared: PreparedHeatmap | null): void;
  setHeatmapFrame(layer: HeatLayer, hour: number): void;
  setHeatmapVisible(visible: boolean): void;
  setTruckTime?(utcMs: number | null): void;
}

export interface HeatState {
  status: "idle" | "loading" | "ready" | "error";
  prepared: PreparedHeatmap | null;
  error: string | { message: string } | null;
}

export interface HeatmapDockProps {
  heat: HeatState;
  selectedRoute?: RouteOption | null;
  mapRef: RefObject<HeatMapHandle | null>;
  onRetry: () => void;
  announce?: (message: string) => void;
  tz?: string;
}

const PLACEHOLDER_HOURS = 49;
const TICK_EVERY_HOURS = 6;

function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="6" y="4" width="4" height="16" />
      <rect x="14" y="4" width="4" height="16" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

function errorMessage(error: HeatState["error"]): string {
  if (!error) return "";
  return typeof error === "string" ? error : error.message;
}

export function HeatmapDock({ heat, selectedRoute = null, mapRef, onRetry, announce, tz }: HeatmapDockProps) {
  const uid = useId();
  const headingId = `${uid}-heading`;
  const sliderLabelId = `${uid}-slider-label`;
  const timeId = `${uid}-time`;

  const prepared = heat.status === "ready" ? heat.prepared : null;
  const maxHour = (prepared?.hours ?? PLACEHOLDER_HOURS) - 1;

  const [hour, setHour] = useState(0);
  const [layer, setLayer] = useState<HeatLayer>("risk");
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(true);

  // A new heatmap starts at +0 h, Risk layer, paused (state reset during render, no extra paint).
  const [seen, setSeen] = useState<PreparedHeatmap | null>(prepared);
  if (seen !== prepared) {
    setSeen(prepared);
    setHour(0);
    setLayer("risk");
    setPlaying(false);
  }

  const announceRef = useRef(announce);
  announceRef.current = announce;

  // The dock drives the map: heatmap, frame, visibility and truck, in this order.
  useEffect(() => {
    const map = mapRef.current;
    if (!prepared || !map) return;
    map.setHeatmap(prepared);
    return () => map.setHeatmap(null);
  }, [prepared, mapRef]);

  useEffect(() => {
    if (prepared) mapRef.current?.setHeatmapVisible(visible);
  }, [prepared, visible, mapRef]);

  useEffect(() => {
    if (prepared) mapRef.current?.setHeatmapFrame(layer, hour);
  }, [prepared, layer, hour, mapRef]);

  const slotMs = prepared ? slotStartMs(prepared, hour) : null;
  const hasRoute = selectedRoute !== null;
  useEffect(() => {
    mapRef.current?.setTruckTime?.(hasRoute && slotMs !== null ? slotMs : null);
  }, [hasRoute, slotMs, selectedRoute, mapRef]);
  useEffect(() => {
    const map = mapRef;
    return () => map.current?.setTruckTime?.(null);
  }, [mapRef]);

  useEffect(() => {
    if (prepared) announceRef.current?.("Weather corridor loaded.");
  }, [prepared]);

  // Play: one hour per 400 ms; stops at the last frame.
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setHour((h) => playTick(h, maxHour).hour), PLAY_STEP_MS);
    return () => clearInterval(id);
  }, [playing, maxHour]);

  useEffect(() => {
    if (playing && prepared && hour >= maxHour) {
      setPlaying(false);
      announceRef.current?.(sliderValueText(withZone(prepared, tz), hour));
    }
  }, [playing, prepared, hour, maxHour, tz]);

  if (heat.status === "idle") return null;

  const ready = prepared !== null;
  const loading = heat.status === "loading";

  if (heat.status === "error") {
    return (
      <section className={styles.dock} aria-labelledby={headingId}>
        <h2 id={headingId} className={styles.heading}>Weather along the corridor</h2>
        <div className={styles.alert} role="alert">
          <AlertIcon />
          <div className={styles.alertBody}>
            <p className={styles.alertTitle}>The weather corridor could not be loaded.</p>
            {errorMessage(heat.error) ? <p>{errorMessage(heat.error)}</p> : null}
          </div>
          <button type="button" className={styles.button} onClick={onRetry}>Retry</button>
        </div>
      </section>
    );
  }

  const view = prepared ? withZone(prepared, tz) : null;
  const label = view ? formatSliderLabel(view.startMs, hour, view.tz) : "";
  const caption = prepared ? worstCaption(prepared, hour) : null;
  const scale = LAYER_SCALE[layer];
  const fill = `${(hour / maxHour) * 100}%`;
  const ticks = Array.from({ length: Math.floor(maxHour / TICK_EVERY_HOURS) + 1 }, (_, i) => i * TICK_EVERY_HOURS);
  const longTrip = prepared !== null && selectedRoute !== null && tripContinuesAfterLastFrame(prepared, selectedRoute.arrival_utc);
  const truckMileText = truckCaption(prepared, selectedRoute, hour);

  function pause(announceIt: boolean): void {
    setPlaying(false);
    if (announceIt && view) announceRef.current?.(sliderValueText(view, hour));
  }

  function onPlayClick(): void {
    if (playing) {
      pause(true);
      return;
    }
    setHour(playStartHour(hour, maxHour));
    setPlaying(true);
  }

  function onSliderKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const next = hourForKey(e.key, hour, maxHour);
    if (next === null) return;
    e.preventDefault();
    setPlaying(false);
    setHour(next);
  }

  return (
    <section className={styles.dock} aria-labelledby={headingId} aria-busy={loading}>
      <h2 id={headingId} className={styles.heading}>Weather along the corridor</h2>

      <div className={styles.transport}>
        <button
          type="button"
          className={styles.button}
          onClick={onPlayClick}
          disabled={!ready}
          aria-label={playing ? "Pause forecast" : "Play forecast"}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          <span className={styles.playText} aria-hidden="true">{playing ? "Pause" : "Play"}</span>
        </button>
        <div className={styles.sliderWrap}>
          <label id={sliderLabelId} htmlFor={FORECAST_SLIDER_ID} className={styles.srOnly}>Forecast hour</label>
          <input
            id={FORECAST_SLIDER_ID}
            className={styles.slider}
            style={{ "--fill": fill } as CSSProperties}
            type="range"
            min={0}
            max={maxHour}
            step={1}
            value={hour}
            disabled={!ready}
            aria-valuetext={view ? sliderValueText(view, hour) : undefined}
            aria-describedby={timeId}
            onChange={(e) => {
              setPlaying(false);
              setHour(clampHour(Number(e.target.value), maxHour));
            }}
            onKeyDown={onSliderKeyDown}
          />
          <div className={styles.ticks} aria-hidden="true">
            {ticks.map((t) => (
              <span key={t} className={styles.tick} style={{ "--p": t / maxHour } as CSSProperties}>{t}</span>
            ))}
          </div>
        </div>
      </div>

      {loading || !caption ? (
        <p className={styles.loading}>Loading weather corridor…</p>
      ) : (
        <div className={styles.status}>
          <p id={timeId} className={styles.time}>{label}</p>
          <p className={styles.worst}>
            {caption.score === null ? (
              caption.text
            ) : (
              <>
                Worst in corridor:{" "}
                <span
                  className={styles.badge}
                  style={{
                    background: levelCss(caption.score),
                    color: LEVEL_INFO[LEVELS[caption.score] ?? "low"].badgeText,
                  }}
                >
                  {LEVEL_INFO[LEVELS[caption.score] ?? "low"].label}
                </span>
                {caption.someMissing ? <span className={styles.muted}> (some areas have no data)</span> : null}
              </>
            )}
          </p>
        </div>
      )}

      <div className={styles.controls}>
        <fieldset className={styles.layers} disabled={!ready}>
          <legend className={styles.legend}>Layer</legend>
          <div className={styles.segments}>
            {HEAT_LAYERS.map((l) => (
              <label key={l} className={styles.segment}>
                <input
                  type="radio"
                  name={`${uid}-layer`}
                  value={l}
                  checked={layer === l}
                  onChange={() => setLayer(l)}
                />
                {LAYER_LABEL[l]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className={styles.check}>
          <input type="checkbox" checked={visible} disabled={!ready} onChange={(e) => setVisible(e.target.checked)} />
          Show heatmap
        </label>
      </div>

      <div className={styles.scaleRow}>
        <ul className={styles.scale} aria-label={`${LAYER_LABEL[layer]} scale`}>
          {scale.labels.map((text, score) => (
            <li key={text}>
              <span className={styles.swatch} style={{ background: levelCss(score) }} aria-hidden="true" />
              {text}
            </li>
          ))}
        </ul>
        {scale.unit ? <span>{scale.unit}</span> : null}
        {prepared && prepared.spacingMi > 0 ? (
          <p className={styles.resolution}>Cells about {formatCellMiles(prepared.spacingMi)} mi wide.</p>
        ) : null}
      </div>

      {layer === "wind" ? <p className={styles.note}>Wind only. Load rules apply in the Risk layer.</p> : null}
      {truckMileText ? <p className={styles.note}>{truckMileText}</p> : null}
      {longTrip ? <p className={styles.note}>The trip continues after +48 h; see the checkpoint table.</p> : null}
    </section>
  );
}

/** `prepared` with the zone of the `tz` prop, when given. */
function withZone(prepared: PreparedHeatmap, tz: string | undefined): PreparedHeatmap {
  return tz && tz !== prepared.tz ? { ...prepared, tz } : prepared;
}

function formatCellMiles(miles: number): string {
  return String(Math.round(miles));
}

/** `Route B truck: mile 212`, only while the truck marker is shown (before arrival). */
function truckCaption(prepared: PreparedHeatmap | null, route: RouteOption | null, hour: number): string | null {
  if (!prepared || !route) return null;
  const mile = truckMile(route, slotStartMs(prepared, hour));
  return mile === null ? null : `Route ${route.id} truck: mile ${formatMileMarker(mile)}`;
}
