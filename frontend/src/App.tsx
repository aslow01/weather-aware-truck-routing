import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError, createSequence, getConfig, getHeatmap, getPlan, isAbort } from "./api/client";
import type { ConfigResponse, ExampleTrip, PlanResponse, RouteId } from "./api/types";
import { AppFooter } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { AssumptionsNote } from "./components/AssumptionsNote";
import { HeatmapDock, type HeatState } from "./components/HeatmapDock";
import { Hero } from "./components/Hero";
import { MapLegend } from "./components/MapLegend";
import { MapView } from "./components/MapView";
import { BannerSkeleton, RecommendationBanner } from "./components/RecommendationBanner";
import type { FocusRequest } from "./components/RouteCard";
import { RouteList } from "./components/RouteList";
import { SpinnerIcon } from "./components/icons";
import { SkipLinks } from "./components/SkipLinks";
import { InfoNotes, StatusArea, type StatusError } from "./components/StatusArea";
import { FIELD_ID, TripForm, type FormMode } from "./components/TripForm";
import { TripSummary } from "./components/TripSummary";
import { formatInteger } from "./lib/format";
import { parseUrlState, planQuery, writeUrl } from "./lib/urlState";
import { FIELD_ORDER, type FieldErrors, type FieldKey, type TripValues, firstInvalid, hasErrors, validateTrip } from "./lib/validation";
import { type ClientClock, browserZone, makeClock, nextFullHour, zoneOptions } from "./lib/time";
import type { MapController, Insets } from "./map/mapController";
import { HeatmapDataError, prepareHeatmap } from "./map/heatRaster";

/* Basemap: OpenStreetMap tiles (no API key), toned down in CSS so the weather is the only color on the map.
   VITE_TILE_URL switches provider; VITE_TILE_LABELS_URL adds a labels-only layer drawn above the heatmap (off by default).
   CARTO Positron would be the natural light basemap, but its free tier now answers with "API key required" watermarks. */
const TILE_URL = (import.meta.env["VITE_TILE_URL"] as string | undefined) || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_LABELS_URL = (import.meta.env["VITE_TILE_LABELS_URL"] as string | undefined) ?? "";
const ATTRIBUTION_HTML =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors · Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo.com</a>';
const DEFAULT_ATTRIBUTION =
  "Weather data by Open-Meteo.com (CC BY 4.0) · Routing by OSRM · Geocoding by Nominatim · Map data © OpenStreetMap contributors";

const WIDE = "(min-width: 900px)";
const DOCK_HEIGHT_ESTIMATE = 200;
const retryable = new Set(["upstream_error", "upstream_timeout", "internal_error", "network"]);
const FIELD_ERROR_CODES = new Set(["validation_error", "location_not_found", "same_location", "too_many_checkpoints"]);

/* ---------------- plan state ---------------- */

interface PlanState {
  status: "idle" | "loading" | "success" | "error";
  data: PlanResponse | null;
  error: StatusError | null;
}
type PlanAction =
  | { type: "start" }
  | { type: "success"; data: PlanResponse }
  | { type: "fail"; error: StatusError | null };

function planReducer(state: PlanState, a: PlanAction): PlanState {
  switch (a.type) {
    case "start":
      return { ...state, status: "loading", error: null };
    case "success":
      return { status: "success", data: a.data, error: null };
    case "fail":
      return { ...state, status: "error", error: a.error };
  }
}

/* ---------------- helpers ---------------- */

function defaultValues(): TripValues {
  return {
    origin: "",
    destination: "",
    departure: "",
    tz: browserZone() ?? "America/Denver",
    weight: "35,000",
    interval: "25",
    scenario: "live",
  };
}

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function focusField(key: FieldKey): void {
  const node = document.getElementById(FIELD_ID[key]);
  if (node instanceof HTMLElement) node.focus();
}

/** Server `fields` (API parameter names) to form errors; unknown keys are returned as `rest`. */
function splitServerFields(fields: Record<string, string>): { errors: FieldErrors; rest: string[] } {
  const errors: FieldErrors = {};
  const rest: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if ((FIELD_ORDER as readonly string[]).includes(k)) errors[k as FieldKey] = v;
    else rest.push(v);
  }
  return { errors, rest };
}

export default function App() {
  const mapRef = useRef<MapController | null>(null);
  const clockRef = useRef<ClientClock | null>(null);
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const planSeq = useRef(createSequence());
  const heatSeq = useRef(createSequence());
  const planAbort = useRef<AbortController | null>(null);
  const heatAbort = useRef<AbortController | null>(null);
  const selectedRef = useRef<RouteId | null>(null);
  const reduced = useMemo(prefersReducedMotion, []);

  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootSlow, setBootSlow] = useState(false);
  const [bootNonce, setBootNonce] = useState(0);

  const [values, setValues] = useState<TripValues>(() => parseUrlState(window.location.search) ?? defaultValues());
  const urlTrip = useRef<TripValues | null>(parseUrlState(window.location.search));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [plan, dispatchPlan] = useReducer(planReducer, { status: "idle", data: null, error: null });
  const [heat, setHeat] = useState<HeatState>({ status: "idle", prepared: null, error: null });
  const [selectedId, setSelectedId] = useState<RouteId | null>(null);
  const [editing, setEditing] = useState(false);
  const [slow, setSlow] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const [openCp, setOpenCp] = useState<{ routeId: RouteId; index: number } | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [headlineNonce, setHeadlineNonce] = useState(0);
  const [runningExample, setRunningExample] = useState<string | null>(null);
  const [hoverExample, setHoverExample] = useState<ExampleTrip | null>(null);

  const zones = useMemo(() => zoneOptions(browserZone()), []);
  selectedRef.current = selectedId;

  const announce = useCallback((m: string) => setLiveMessage(m), []);

  /* ---- boot: config ---- */
  useEffect(() => {
    const ctrl = new AbortController();
    setBootError(null);
    setBootSlow(false);
    const slowTimer = window.setTimeout(() => setBootSlow(true), 3000);
    getConfig(ctrl.signal)
      .then((cfg) => {
        window.clearTimeout(slowTimer);
        clockRef.current = makeClock(cfg.now_utc, cfg.mode);
        setConfig(cfg);
        setBootSlow(false);
      })
      .catch((e: unknown) => {
        window.clearTimeout(slowTimer);
        if (isAbort(e)) return;
        setBootSlow(false);
        setBootError("Cannot load the app settings. Check your connection and try again.");
      });
    return () => {
      window.clearTimeout(slowTimer);
      ctrl.abort();
    };
  }, [bootNonce]);

  /* ---- plan ---- */
  const loadHeatmap = useCallback((data: PlanResponse) => {
    heatAbort.current?.abort();
    const ctrl = new AbortController();
    heatAbort.current = ctrl;
    const id = heatSeq.current.next();
    setHeat({ status: "loading", prepared: null, error: null });
    getHeatmap(data.heatmap_query, ctrl.signal)
      .then((resp) => {
        if (!heatSeq.current.isCurrent(id)) return;
        try {
          setHeat({ status: "ready", prepared: prepareHeatmap(resp), error: null });
        } catch (e) {
          const msg = e instanceof HeatmapDataError ? e.message : "The weather corridor data could not be read.";
          setHeat({ status: "error", prepared: null, error: msg });
        }
      })
      .catch((e: unknown) => {
        if (isAbort(e) || !heatSeq.current.isCurrent(id)) return;
        setHeat({ status: "error", prepared: null, error: e instanceof ApiError ? e.message : "Something went wrong on our side." });
      });
  }, []);

  const runPlan = useCallback(
    (v: TripValues) => {
      planAbort.current?.abort();
      heatAbort.current?.abort();
      heatSeq.current.next(); // drops a late heatmap answer
      const ctrl = new AbortController();
      planAbort.current = ctrl;
      const id = planSeq.current.next();
      dispatchPlan({ type: "start" });
      setSlow(false);
      const slowTimer = window.setTimeout(() => setSlow(true), 10_000);
      getPlan(planQuery(v), ctrl.signal)
        .then((data) => {
          if (!planSeq.current.isCurrent(id)) return;
          const rec = data.recommendation.route_id;
          setSelectedId(rec);
          selectedRef.current = rec;
          setOpenCp(null);
          setFocusRequest(null);
          dispatchPlan({ type: "success", data });
          setEditing(false);
          const n = data.routes.length;
          const blocked = data.warnings.some((w) => w.code === "no_safe_route");
          announce(`${n} ${n === 1 ? "route" : "routes"} found. Route ${rec} is recommended.${blocked ? " No route avoids No Travel." : ""}`);
          setHeadlineNonce((x) => x + 1);
          loadHeatmap(data);
        })
        .catch((e: unknown) => {
          if (isAbort(e) || !planSeq.current.isCurrent(id)) return;
          const err = e instanceof ApiError ? e : new ApiError("internal_error", "Something went wrong on our side.");
          const hasFields = Object.keys(err.fields).length > 0;
          if (FIELD_ERROR_CODES.has(err.code) && hasFields) {
            const { errors: fe, rest } = splitServerFields(err.fields);
            setErrors(fe);
            setEditing(true);
            dispatchPlan({ type: "fail", error: rest.length > 0 ? { message: rest.join(" "), retry: false } : null });
            const first = firstInvalid(fe);
            if (first) window.setTimeout(() => focusField(first), 0);
            return;
          }
          dispatchPlan({ type: "fail", error: { message: err.message, retry: retryable.has(err.code) } });
        })
        .finally(() => window.clearTimeout(slowTimer));
    },
    [announce, loadHeatmap],
  );

  const submit = useCallback(
    (v: TripValues) => {
      const clock = clockRef.current;
      if (!clock) return;
      const errs = validateTrip(v, clock.now());
      setErrors(errs);
      if (hasErrors(errs)) {
        const first = firstInvalid(errs);
        if (first) window.setTimeout(() => focusField(first), 0);
        return;
      }
      writeUrl(v);
      runPlan(v);
    },
    [runPlan],
  );

  /* ---- config arrived: defaults, and a complete URL runs the plan ---- */
  useEffect(() => {
    if (!config || !clockRef.current) return;
    const clock = clockRef.current;
    const fromUrl = urlTrip.current;
    urlTrip.current = null;
    if (fromUrl) {
      submit(fromUrl);
      return;
    }
    setValues((v) => ({
      ...v,
      departure: v.departure || nextFullHour(clock.now(), v.tz),
      interval: String(config.default_interval_mi),
      weight: v.weight === "35,000" ? formatInteger(config.weight_lb.default) : v.weight,
    }));
    // Runs once per config: `submit` and the clock are read at that moment on purpose, not tracked.
  }, [config]);

  useEffect(
    () => () => {
      planAbort.current?.abort();
      heatAbort.current?.abort();
    },
    [],
  );

  /* ---- draw the plan once the layout (legend, dock) is in the DOM, so the fit knows the free area ---- */
  useEffect(() => {
    mapRef.current?.setPlan(plan.data, selectedRef.current);
  }, [plan.data]);

  /* ---- empty map: the example trips as preview arcs, lit while their card is hovered or its plan runs ---- */
  useEffect(() => {
    mapRef.current?.setExamples(config?.examples ?? []);
  }, [config]);
  const litExample = hoverExample?.label ?? (plan.status === "loading" ? runningExample : null);
  useEffect(() => {
    mapRef.current?.highlightExample(litExample);
  }, [litExample]);

  /* ---- narrow: the loading card has to be on screen (wide has the pill on the map) ---- */
  useEffect(() => {
    if (plan.status !== "loading" || window.matchMedia(WIDE).matches) return;
    document.querySelector(".loading-steps")?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  }, [plan.status, reduced]);

  /* ---- focus the headline after a successful plan ---- */
  useEffect(() => {
    if (headlineNonce === 0) return;
    const h = headlineRef.current;
    if (!h) return;
    const narrow = !window.matchMedia(WIDE).matches;
    h.focus({ preventScroll: true });
    // The answer comes first: on phones the headline goes to the top of the screen, on wide screens the page returns to the top.
    if (narrow) h.scrollIntoView({ block: "start", behavior: "auto" });
    else window.scrollTo({ top: 0, behavior: "auto" });
  }, [headlineNonce]);

  /* ---- handlers ---- */
  const onChange = useCallback((patch: Partial<TripValues>) => {
    setValues((v) => ({ ...v, ...patch }));
    setErrors((e) => {
      if (!hasErrors(e)) return e;
      const next = { ...e };
      if ("origin" in patch) delete next.origin;
      if ("destination" in patch) delete next.destination;
      if ("departure" in patch) delete next.departure;
      if ("tz" in patch) delete next.tz;
      if ("weight" in patch) delete next.weight_lb;
      if ("interval" in patch) delete next.interval_mi;
      return next;
    });
  }, []);

  const onExample = useCallback(
    (ex: ExampleTrip) => {
      const clock = clockRef.current;
      if (!clock) return;
      const next: TripValues = {
        ...values,
        origin: ex.origin,
        destination: ex.destination,
        tz: ex.tz,
        scenario: ex.scenario,
        departure: nextFullHour(clock.now(), ex.tz),
      };
      setValues(next);
      setRunningExample(ex.label);
      setHoverExample(null);
      submit(next);
    },
    [submit, values],
  );

  const onToggleEdit = useCallback(() => {
    setEditing((e) => {
      if (!e) window.setTimeout(() => document.getElementById(FIELD_ID.origin)?.focus(), 0);
      return !e;
    });
  }, []);

  const scrollMapIntoViewOnNarrow = useCallback(() => {
    if (window.matchMedia(WIDE).matches) return;
    document.querySelector(".map-section")?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
  }, [reduced]);

  const onSelect = useCallback(
    (id: RouteId) => {
      setSelectedId(id);
      selectedRef.current = id;
      mapRef.current?.selectRoute(id);
      scrollMapIntoViewOnNarrow();
    },
    [scrollMapIntoViewOnNarrow],
  );

  const onPreview = useCallback((id: RouteId | null) => mapRef.current?.previewRoute(id), []);

  const onCheckpoint = useCallback(
    (routeId: RouteId, index: number, button: HTMLButtonElement) => {
      mapRef.current?.openCheckpoint(routeId, index, button);
      scrollMapIntoViewOnNarrow();
    },
    [scrollMapIntoViewOnNarrow],
  );

  const handlers = useMemo(
    () => ({
      getInsets: (): Insets => {
        const wide = window.matchMedia(WIDE).matches;
        if (!wide) return { topLeft: [16, 16], bottomRight: [16, 16] };
        const legendW = legendRef.current?.offsetWidth ?? 0;
        // The dock is still hidden or in its short loading layout when a plan is first drawn: reserve its full height.
        const dockH = Math.max(dockRef.current?.offsetHeight ?? 0, DOCK_HEIGHT_ESTIMATE);
        return { topLeft: [legendW + 24, 24], bottomRight: [24, dockH + 48] };
      },
      onRouteClick: (id: RouteId) => {
        setSelectedId(id);
        selectedRef.current = id;
        mapRef.current?.selectRoute(id);
        if (window.matchMedia(WIDE).matches) {
          document.querySelector(`[data-route-id="${id}"].card`)?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
        }
      },
      onCheckpointOpened: (routeId: RouteId, index: number) => setOpenCp({ routeId, index }),
      onPopupClosed: () => setOpenCp(null),
    }),
    [reduced],
  );

  const data = plan.data;
  const hasResults = data !== null;
  const firstLoad = plan.status === "loading" && !hasResults;
  const mode: FormMode = !config ? "booting" : plan.status === "loading" ? (hasResults ? "busy-replan" : "busy-first") : "idle";
  const showForm = !hasResults || editing;
  const selectedRoute = useMemo(() => data?.routes.find((r) => r.id === selectedId) ?? null, [data, selectedId]);

  const demo = config?.mode === "fixture" || data?.meta.weather_source === "synthetic";
  const notes = useMemo(() => {
    const out: string[] = [];
    if (config?.mode === "fixture") out.push("Demo mode: recorded routes and synthetic weather. No live data.");
    else if (data?.meta.weather_source === "synthetic") out.push("Demo storm: live routes with synthetic storms. Not a real forecast.");
    for (const w of data?.warnings ?? []) {
      if (w.code === "fewer_than_three_routes" || w.code === "weather_gap_filled") out.push(w.message);
    }
    return out;
  }, [config?.mode, data]);

  const goToResults = useCallback(() => headlineRef.current?.focus(), []);

  return (
    <>
      <SkipLinks hasResults={hasResults} heatReady={heat.status === "ready"} onResults={goToResults} />
      <div className="app">
        <AppHeader demo={Boolean(demo)} />

        {hasResults && data ? (
          <TripSummary request={data.request} editing={editing} onToggleEdit={onToggleEdit} />
        ) : null}
        {!hasResults ? (
          <Hero config={config} mode={mode} running={runningExample} onExample={onExample} onPreview={setHoverExample} />
        ) : null}
        {showForm ? (
          <div id="trip-form-region" className="panel-block">
            <TripForm
              config={config}
              mode={mode}
              values={values}
              errors={errors}
              zones={zones}
              heading={hasResults ? null : "Plan a trip"}
              onChange={onChange}
              onSubmit={() => {
                setRunningExample(null);
                submit(values);
              }}
            />
          </div>
        ) : null}

        <StatusArea
          liveMessage={liveMessage}
          bootSlow={bootSlow && !config}
          bootError={bootError}
          loading={firstLoad || plan.status === "loading"}
          slow={slow}
          error={plan.error}
          onRetry={() => submit(values)}
          onBootRetry={() => setBootNonce((n) => n + 1)}
        />

        {!hasResults && plan.status !== "loading" ? (
          <section className="how" aria-labelledby="how-title">
            <h2 id="how-title" className="section-title">
              How it works
            </h2>
            <ol>
              <li>Enter the trip and the load weight.</li>
              <li>We check the forecast at each checkpoint for the hour the truck gets there.</li>
              <li>The recommended route has the fewest No Travel, Severe and High miles; then lower average risk, then shorter time.</li>
            </ol>
          </section>
        ) : null}

        {firstLoad ? <BannerSkeleton /> : null}
        {hasResults && data ? (
          <RecommendationBanner
            plan={data}
            headlineRef={headlineRef}
            onViewCheckpoints={() => setFocusRequest((f) => ({ routeId: data.recommendation.route_id, nonce: (f?.nonce ?? 0) + 1 }))}
          />
        ) : null}

        <div className={hasResults ? "map-section map-section--results" : "map-section"}>
          {hasResults ? <MapLegend legendRef={legendRef} cellMi={heat.prepared && heat.prepared.spacingMi > 0 ? Math.round(heat.prepared.spacingMi) : null} /> : null}
          <MapView
            mapRef={mapRef}
            tileUrl={TILE_URL}
            labelsUrl={TILE_LABELS_URL}
            attributionHtml={ATTRIBUTION_HTML}
            reducedMotion={reduced}
            handlers={handlers}
          />
          {plan.status === "loading" ? (
            <div className="map-pill" aria-hidden="true">
              <SpinnerIcon size={14} />
              <span>Finding places, routes and weather…</span>
            </div>
          ) : null}
          <div className="dock-slot" ref={dockRef} hidden={heat.status === "idle"}>
            <HeatmapDock
              heat={heat}
              selectedRoute={selectedRoute}
              mapRef={mapRef}
              onRetry={() => data && loadHeatmap(data)}
              announce={announce}
              tz={data?.request.tz}
            />
          </div>
        </div>

        <RouteList
          plan={data}
          skeleton={firstLoad}
          selectedId={selectedId}
          openCp={openCp}
          focusRequest={focusRequest}
          onSelect={onSelect}
          onPreview={onPreview}
          onCheckpoint={onCheckpoint}
        />

        <InfoNotes notes={notes} />

        {hasResults ? <AssumptionsNote /> : null}
        <AppFooter attribution={config?.attribution ?? DEFAULT_ATTRIBUTION} />
      </div>
    </>
  );
}
