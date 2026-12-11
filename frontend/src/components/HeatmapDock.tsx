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
 * Layout: three rows and a key line (title and worst level; Play and the hourly track; time, truck mile, layer and
 * heatmap switch; scale and route key). The page positions it (bottom center on wide screens; below the map on narrow ones). Styles live in
 * `HeatmapDock.module.css` and fall back to the default design tokens.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { RouteOption } from "../api/types";
import { t } from "../i18n";
import { formatMileMarker, formatMilesWhole } from "../lib/format";
import {
  HEAT_LAYERS,
  layerLabel,
  layerScale,
  type HeatLayer,
  levelCss,
} from "../lib/heatColor";
import { hourlyWorst } from "../lib/hourlyWorst";
import { LEVELS, LEVEL_INFO, levelLabel } from "../lib/risk";
import { AlertCircleIcon, PauseIcon, PlayIcon, RotateCwIcon, SpinnerIcon } from "./icons";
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
import { track as trackUsage } from "../lib/track";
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
  // One cell per hour: the worst level in the corridor, computed once per corridor.
  const track = useMemo(() => (prepared ? hourlyWorst(prepared.worstByHour) : null), [prepared]);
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
    if (prepared) announceRef.current?.(t("heat.loaded"));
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
        <h2 id={headingId} className={styles.heading}>{t("heat.heading")}</h2>
        <div className={styles.alert} role="alert">
          <AlertCircleIcon size={18} />
          <div className={styles.alertBody}>
            <p className={styles.alertTitle}>{t("heat.loadError")}</p>
            {errorMessage(heat.error) ? <p>{errorMessage(heat.error)}</p> : null}
          </div>
          <button type="button" className={styles.retry} onClick={onRetry}>
            <RotateCwIcon size={14} />
            {t("common.retry")}
          </button>
        </div>
      </section>
    );
  }

  const view = prepared ? withZone(prepared, tz) : null;
  const label = view ? formatSliderLabel(view.startMs, hour, view.tz) : "";
  const caption = prepared ? worstCaption(prepared, hour) : null;
  const scale = layerScale(layer);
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

  const worstText =
    caption === null || loading ? null : caption.score === null ? (
      caption.text
    ) : (
      <>
        {prepared?.halfWidthMi ? t("heat.worstWithin", { distance: formatMilesWhole(prepared.halfWidthMi) }) : t("heat.worstLabel")}{" "}
        <span
          className={styles.badge}
          style={{
            background: levelCss(caption.score),
            color: LEVEL_INFO[LEVELS[caption.score] ?? "low"].badgeText,
          }}
        >
          {levelLabel(LEVELS[caption.score] ?? "low")}
        </span>
        {caption.someMissing ? <span className={styles.muted}> {t("heat.someMissing")}</span> : null}
      </>
    );

  return (
    <section className={styles.dock} aria-labelledby={headingId} aria-busy={loading}>
      <div className={styles.head}>
        <h2 id={headingId} className={styles.heading}>{t("heat.heading")}</h2>
        {worstText ? <p className={styles.worst}>{worstText}</p> : null}
      </div>

      <div className={styles.transport}>
        <button
          type="button"
          className={styles.play}
          onClick={onPlayClick}
          disabled={!ready}
          aria-label={playing ? t("heat.pause") : t("heat.play")}
        >
          {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
        </button>
        <div className={styles.sliderWrap}>
          <div className={track ? styles.track : `${styles.track} ${styles.trackLoading}`} aria-hidden="true">
            {track
              ? track.map((level, i) => (
                  <span key={i} className={styles.cell} data-level={level ?? "none"} data-played={i <= hour ? "true" : undefined} />
                ))
              : null}
          </div>
          <label id={sliderLabelId} htmlFor={FORECAST_SLIDER_ID} className={styles.srOnly}>{t("heat.forecastHour")}</label>
          <input
            id={FORECAST_SLIDER_ID}
            className={styles.slider}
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
            {ticks.map((tick) => (
              <span key={tick} className={styles.tick} style={{ "--p": tick / maxHour } as CSSProperties}>{tick}</span>
            ))}
          </div>
        </div>
      </div>

      <div className={styles.controls}>
        {loading || !caption ? (
          <p className={styles.loading}>
            <SpinnerIcon size={14} />
            {t("heat.loading")}
          </p>
        ) : (
          <div className={styles.when}>
            <p id={timeId} className={styles.time}>{label}</p>
            {truckMileText ? <p className={styles.truck}>{truckMileText}</p> : null}
          </div>
        )}
        <fieldset className={styles.layers} disabled={!ready}>
          <legend className={styles.srOnly}>{t("heat.layer")}</legend>
          <div className={styles.segments}>
            {HEAT_LAYERS.map((l) => (
              <label key={l} className={styles.segment}>
                <input
                  type="radio"
                  name={`${uid}-layer`}
                  value={l}
                  checked={layer === l}
                  onChange={() => { trackUsage("metric_toggle", { metric: l, view: "heatmap" }); setLayer(l); }}
                />
                <span>{layerLabel(l)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className={styles.check}>
          <input type="checkbox" checked={visible} disabled={!ready} onChange={(e) => setVisible(e.target.checked)} />
          {t("heat.show")}
        </label>
      </div>

      <div className={styles.scaleRow}>
        <ul className={styles.scale} aria-label={t("heat.scale", { layer: layerLabel(layer) })}>
          {scale.labels.map((text, score) => (
            <li key={text}>
              <span className={styles.swatch} style={{ background: levelCss(score) }} aria-hidden="true" />
              {text}
            </li>
          ))}
          {scale.unit ? <li className={styles.unit}>{scale.unit}</li> : null}
        </ul>
        <ul className={styles.routeKey} aria-label={t("heat.routeKey")}>
          <li>
            <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
              <line x1="3" y1="5" x2="25" y2="5" stroke="#FFFFFF" strokeWidth="9" strokeLinecap="round" />
              <line x1="3" y1="5" x2="25" y2="5" stroke="#1D4ED8" strokeWidth="5" strokeLinecap="round" />
            </svg>
            {t("heat.keyRecommended")}
          </li>
          <li>
            <svg width="28" height="10" viewBox="0 0 28 10" aria-hidden="true">
              <line x1="1" y1="5" x2="27" y2="5" stroke="#475569" strokeWidth="3" strokeDasharray="6 4" />
            </svg>
            {t("heat.keyOthers")}
          </li>
        </ul>
      </div>

      {layer === "wind" ? <p className={styles.note}>{t("heat.windNote")}</p> : null}
      {longTrip ? <p className={styles.note}>{t("heat.longTrip")}</p> : null}
    </section>
  );
}

/** `prepared` with the zone of the `tz` prop, when given. */
function withZone(prepared: PreparedHeatmap, tz: string | undefined): PreparedHeatmap {
  return tz && tz !== prepared.tz ? { ...prepared, tz } : prepared;
}

/** `Route B truck: mile 212`, only while the truck marker is shown (before arrival). */
function truckCaption(prepared: PreparedHeatmap | null, route: RouteOption | null, hour: number): string | null {
  if (!prepared || !route) return null;
  const mile = truckMile(route, slotStartMs(prepared, hour));
  return mile === null ? null : t("heat.truck", { id: route.id, mile: formatMileMarker(mile) });
}
