import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, createSequence, getConfig, getHeatmap, getPlan, getStops, isAbort } from "./api/client";
import type { ConfigResponse, ExampleTrip, PlanResponse, RouteId } from "./api/types";
import { AppFooter } from "./components/AppFooter";
import { AlertsPanel } from "./components/AlertsPanel";
import { AppHeader, DemoNote } from "./components/AppHeader";
import { AppliedStrip, ChangeStrip } from "./components/ChangeStrip";
import { CompareView, type CompareSource } from "./components/CompareView";
import { DriverView } from "./components/DriverView";
import { FleetBoard } from "./components/FleetBoard";
import { HistoryDrawer } from "./components/HistoryDrawer";
import { LanguageSwitch } from "./components/LanguageSwitch";
import { Toast } from "./components/Toast";
import { WatchToggle } from "./components/WatchToggle";
import { AssumptionsNote } from "./components/AssumptionsNote";
import { HeatmapDock, type HeatState } from "./components/HeatmapDock";
import { Hero } from "./components/Hero";
import { MapLegend } from "./components/MapLegend";
import { MapView } from "./components/MapView";
import { PrintSheet } from "./components/PrintSheet";
import { BannerSkeleton, RecommendationBanner } from "./components/RecommendationBanner";
import type { FocusRequest } from "./components/RouteCard";
import { RouteList } from "./components/RouteList";
import { SpinnerIcon } from "./components/icons";
import { StopSuggestionsContext, type StopSuggestionsApi } from "./components/StopSuggestions";
import { SkipLinks } from "./components/SkipLinks";
import { InfoNotes, StatusArea, type StatusError } from "./components/StatusArea";
import { FIELD_ID, TripForm, type FormMode } from "./components/TripForm";
import { TripSummary } from "./components/TripSummary";
import { formatWeightText, weightForApi } from "./lib/weightInput";
import { mergePlaces } from "./lib/stopPlaces";
import { StopSearchStore, searchKey } from "./lib/stopSearch";
import { t, tp } from "./i18n";
import { useLocale } from "./i18n/useLocale";
import { errorMessage, fieldErrorTexts } from "./lib/apiText";
import { type PlanSnapshot, type SnapRoute, tripTitle, snapshotFromPlan } from "./lib/snapshot";
import { routeTotal } from "./lib/cost";
import { placeFit } from "./lib/placeOnRoute";
import { prepareGeometry } from "./lib/polyline";
import { useCostAssumptions } from "./components/useCost";
import { type ViewName, parseView, viewHref } from "./lib/view";
import { tripWatchState } from "./lib/fleet";
import { formatClockTime } from "./lib/time";
import { type AlertSource, useFeatures } from "./state/useFeatures";
import { parseUrlState, planQuery, writeUrl } from "./lib/urlState";
import { FIELD_ORDER, type FieldErrors, type FieldKey, type TripValues, firstInvalid, hasErrors, validateTrip } from "./lib/validation";
import { type ClientClock, browserZone, makeClock, makeOffsetClock, nextFullHour, zoneOptions } from "./lib/time";
import { warningText } from "./lib/reasonText";
import type { MapController, Insets } from "./map/mapController";
import { HeatmapDataError, prepareHeatmap } from "./map/heatRaster";

/* Basemap: OpenStreetMap tiles (no API key), toned down in CSS so the weather is the only color on the map.
   VITE_TILE_URL switches provider; VITE_TILE_LABELS_URL adds a labels-only layer drawn above the heatmap (off by default).
   CARTO Positron would be the natural light basemap, but its free tier now answers with "API key required" watermarks. */
const TILE_URL = (import.meta.env["VITE_TILE_URL"] as string | undefined) || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_LABELS_URL = (import.meta.env["VITE_TILE_LABELS_URL"] as string | undefined) ?? "";
/** The map's credit line. The two words are catalog text; the links are fixed. */
const attributionHtml = (): string =>
  `© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> ${t("map.attrContributors")} · ${t("map.attrWeather")}: <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo.com</a>`;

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
    weight: formatWeightText("35000"),
    interval: "25",
    scenario: "live",
  };
}

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A text that is written when it is read, so a language change reaches a message already in state. */
const lazyText = (make: () => string): { readonly message: string } => ({
  get message() {
    return make();
  },
});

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
  /** The app's clock for everything that is saved or scheduled: the server's time, running on (in the demo, from the recorded day). */
  const runningClock = useRef<ClientClock | null>(null);
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const planSeq = useRef(createSequence());
  const heatSeq = useRef(createSequence());
  const planAbort = useRef<AbortController | null>(null);
  const heatAbort = useRef<AbortController | null>(null);
  const selectedRef = useRef<RouteId | null>(null);
  const reduced = useMemo(prefersReducedMotion, []);

  const locale = useLocale();
  const serverErrors = useRef<ApiError | null>(null);
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [bootError, setBootError] = useState(false);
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

  // eslint-disable-next-line react-hooks/exhaustive-deps -- the zone names follow the language
  const zones = useMemo(() => zoneOptions(browserZone()), [locale]);
  selectedRef.current = selectedId;

  const announce = useCallback((m: string) => setLiveMessage(m), []);

  /* ---- views, watch, history, fleet (all of it lives in `state/useFeatures` and the components it feeds) ---- */
  const [route, setRoute] = useState(() => parseView(window.location.search));
  const [cameFrom, setCameFrom] = useState<ViewName | null>(null);
  const [shownQuery, setShownQuery] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [alertsFor, setAlertsFor] = useState<AlertSource | null>(null);
  const [compare, setCompare] = useState<CompareSource | null>(null);
  const appNow = useCallback(() => runningClock.current?.now() ?? Date.now(), []);
  const features = useFeatures({ now: appNow, fetchPlan: getPlan, announce, onReview: setAlertsFor });
  const { onPlanShown } = features;
  const view = route.view;

  /* ---- boot: config ---- */
  useEffect(() => {
    const ctrl = new AbortController();
    setBootError(false);
    setBootSlow(false);
    const slowTimer = window.setTimeout(() => setBootSlow(true), 3000);
    getConfig(ctrl.signal)
      .then((cfg) => {
        window.clearTimeout(slowTimer);
        clockRef.current = makeClock(cfg.now_utc, cfg.mode);
        runningClock.current = makeOffsetClock(cfg.now_utc);
        setConfig(cfg);
        setBootSlow(false);
      })
      .catch((e: unknown) => {
        window.clearTimeout(slowTimer);
        if (isAbort(e)) return;
        setBootSlow(false);
        setBootError(true);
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
          if (!(e instanceof HeatmapDataError)) throw e;
          setHeat({ status: "error", prepared: null, error: lazyText(() => t("heat.readError")) });
        }
      })
      .catch((e: unknown) => {
        if (isAbort(e) || !heatSeq.current.isCurrent(id)) return;
        const failure = e instanceof ApiError ? e : new ApiError("internal_error", "");
        setHeat({ status: "error", prepared: null, error: lazyText(() => errorMessage(failure)) });
      });
  }, []);

  /** A plan arrived (a search, or an update the user chose to show): everything that depends on it is reset here. */
  const showPlan = useCallback(
    (data: PlanResponse, query: string, fromWatch: boolean) => {
      const rec = data.recommendation.route_id;
      setSelectedId(rec);
      selectedRef.current = rec;
      setOpenCp(null);
      setFocusRequest(null);
      dispatchPlan({ type: "success", data });
      setEditing(false);
      setShownQuery(query);
      const n = data.routes.length;
      const blocked = data.warnings.some((w) => w.code === "no_safe_route");
      announce(`${tp("app.routesFound", n)} ${t("app.recommendedIs", { id: rec })}${blocked ? ` ${t("app.noSafeRoute")}` : ""}`);
      setHeadlineNonce((x) => x + 1);
      loadHeatmap(data);
      onPlanShown(data, query, fromWatch);
    },
    [announce, loadHeatmap, onPlanShown],
  );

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
          showPlan(data, planQuery(v), false);
        })
        .catch((e: unknown) => {
          if (isAbort(e) || !planSeq.current.isCurrent(id)) return;
          const err = e instanceof ApiError ? e : new ApiError("internal_error", "");
          const hasFields = Object.keys(err.fields).length > 0;
          if (FIELD_ERROR_CODES.has(err.code) && hasFields) {
            serverErrors.current = err;
            const { errors: fe, rest } = splitServerFields(fieldErrorTexts(err));
            setErrors(fe);
            setEditing(true);
            dispatchPlan({ type: "fail", error: rest.length > 0 ? { message: rest.join(" "), retry: false } : null });
            const first = firstInvalid(fe);
            if (first) window.setTimeout(() => focusField(first), 0);
            return;
          }
          dispatchPlan({ type: "fail", error: { get message() { return errorMessage(err); }, retry: retryable.has(err.code) } });
        })
        .finally(() => window.clearTimeout(slowTimer));
    },
    [showPlan],
  );

  const submit = useCallback(
    (v: TripValues) => {
      const clock = clockRef.current;
      if (!clock) return;
      const errs = validateTrip(v, clock.now());
      serverErrors.current = null;
      setErrors(errs);
      if (hasErrors(errs)) {
        setEditing(true); // a trip reopened from the history may be out of the departure window: show the form with its errors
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
      weight: weightForApi(v.weight) === "35000" ? formatWeightText(String(config.weight_lb.default)) : v.weight,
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
  }, [plan.data, view]);

  /* ---- empty map: the example trips as preview arcs, lit while their card is hovered or its plan runs ---- */
  useEffect(() => {
    mapRef.current?.setExamples(config?.examples ?? []);
  }, [config, view]);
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

  /* ---- truck stops around the selected route's rests and breaks: searched on demand, drawn on the map ---- */
  const stopStore = useMemo(() => new StopSearchStore((lat, lon, need, signal) => getStops(lat, lon, need, signal)), []);
  const stopSearches = useSyncExternalStore(stopStore.subscribe, stopStore.snapshot);
  const recordedPlaces = config?.mode === "fixture";
  const routeLine = useMemo(() => (selectedRoute ? prepareGeometry(selectedRoute.geometry, selectedRoute.distance_mi) : null), [selectedRoute]);
  const stopApi = useMemo<StopSuggestionsApi>(
    () => ({
      store: stopStore,
      recorded: recordedPlaces,
      fit: (stop, place) => (routeLine ? placeFit(routeLine, place, stop.mile) : null),
      showOnMap: (lat, lon) => {
        mapRef.current?.focusPlace(lat, lon);
        scrollMapIntoViewOnNarrow();
      },
    }),
    [stopStore, recordedPlaces, routeLine, scrollMapIntoViewOnNarrow],
  );
  const foundPlaces = useMemo(
    () =>
      mergePlaces(
        (selectedRoute?.stops ?? []).map((stop) => {
          const found = stopSearches.get(searchKey(stop.lat, stop.lon));
          return found?.status === "ok" ? found.places : [];
        }),
      ),
    [selectedRoute, stopSearches],
  );
  useEffect(() => {
    mapRef.current?.setPlaces(foundPlaces);
  }, [foundPlaces, plan.data, view, locale]);

  /* ---- the page title and description follow the language ---- */
  useEffect(() => {
    document.title = t("appbar.brand");
    document.querySelector('meta[name="description"]')?.setAttribute("content", t("meta.description"));
  }, [locale]);

  /* ---- the language changed: the map's own texts, and the form errors already on screen ---- */
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const shownLocale = useRef(locale);
  useEffect(() => {
    if (shownLocale.current === locale) return;
    shownLocale.current = locale;
    mapRef.current?.relabel(attributionHtml());
    // The load weight is written with the new language's separators (35,000 → 35.000).
    setValues((v) => ({ ...v, weight: formatWeightText(v.weight) }));
    setErrors((prev) => {
      if (!hasErrors(prev)) return prev;
      const source = serverErrors.current;
      if (source) return splitServerFields(fieldErrorTexts(source)).errors;
      const clock = clockRef.current;
      return clock ? validateTrip(valuesRef.current, clock.now()) : prev;
    });
  }, [locale]);

  const demo = config?.mode === "fixture" || data?.meta.weather_source === "synthetic";
  const notes = useMemo(() => {
    const out: string[] = [];
    if (config?.mode === "fixture") out.push(t("app.demoMode"));
    else if (data?.meta.weather_source === "synthetic") out.push(t("app.demoStorm"));
    for (const w of data?.warnings ?? []) {
      if (w.code === "fewer_than_three_routes" || w.code === "weather_gap_filled") out.push(warningText(w));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the notes are written in the active language
  }, [config?.mode, data, locale]);

  const goToResults = useCallback(() => headlineRef.current?.focus(), []);

  /* ---------------- views (Planner, Fleet board, Driver view): links that keep the URL ---------------- */

  /** The trip the Driver view opens when no trip is named: the last one opened, else the one on the board that is the plan on screen. */
  const lastDriverTrip = useRef<string | null>(null);
  const boardTrips = features.fleet.trips;
  const tripForDriver = useCallback((): string | undefined => {
    const last = lastDriverTrip.current;
    if (last && boardTrips.some((x) => x.id === last)) return last;
    return shownQuery ? boardTrips.find((x) => x.snapshot.query === shownQuery)?.id : undefined;
  }, [boardTrips, shownQuery]);

  const navigate = useCallback(
    (next: ViewName, tripId?: string) => {
      const trip = tripId ?? (next === "driver" ? tripForDriver() : undefined);
      if (next === "driver" && trip) lastDriverTrip.current = trip;
      const search = next === "planner" ? (shownQuery ? `?${shownQuery}` : "") : viewHref(next, trip ? { trip } : {});
      window.history.pushState(null, "", `${window.location.pathname}${search}`);
      setCameFrom(view);
      setRoute(parseView(next === "planner" ? "" : search));
      window.scrollTo({ top: 0, behavior: "auto" });
    },
    [shownQuery, tripForDriver, view],
  );

  useEffect(() => {
    const onPop = () => setRoute(parseView(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /* focus the new view's heading after a switch (not on first load) */
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    const id = view === "fleet" ? "fleet-title" : view === "driver" ? "driver-title" : "results-headline";
    window.setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true }), 0);
  }, [view, route.trip]);

  /** Run a saved query (history, fleet "Open", an update that is no longer in memory) in the planner. */
  const openQuery = useCallback(
    (query: string) => {
      const v = parseUrlState(`?${query}`);
      if (!v) return;
      setHistoryOpen(false);
      setAlertsFor(null);
      if (view !== "planner") navigate("planner");
      setValues(v);
      setRunningExample(null);
      submit(v);
    },
    [navigate, submit, view],
  );

  const watchState = features.watch.state;
  const watchedHere = hasResults && watchState !== null && watchState.query === shownQuery;
  const planTz = data?.request.tz ?? "UTC";

  const applyWatchUpdate = useCallback(() => {
    const taken = features.watch.takePending();
    if (taken) showPlan(taken.plan, taken.query, true);
    else if (watchState) openQuery(watchState.query);
  }, [features.watch, openQuery, showPlan, watchState]);

  const costs = useCostAssumptions();
  const costOfPlan = useCallback((s: PlanSnapshot) => routeTotal(s.routes, s.recommended, costs), [costs]);
  const costOfRoute = useCallback((s: PlanSnapshot, r: SnapRoute) => routeTotal(s.routes, r.id, costs), [costs]);

  const currentSnapshot = useMemo(() => (data && shownQuery ? snapshotFromPlan(data, shownQuery, appNow()) : null), [appNow, data, shownQuery]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- read when the drawer opens
  const historyNow = useMemo(() => appNow(), [appNow, historyOpen]);

  const alertsProps = (() => {
    if (!alertsFor) return null;
    if (alertsFor.kind === "planner") {
      return watchState ? { trip: tripTitle(watchState.baseline), state: watchState, tz: watchState.baseline.tz, checking: features.watch.checking, onCheckNow: () => void features.watch.checkNow(), onStop: () => { features.watch.stop(); setAlertsFor(null); } } : null;
    }
    const id = alertsFor.id;
    const trip = features.fleet.trips.find((x) => x.id === id);
    const state = trip ? tripWatchState(trip) : null;
    if (!trip || !state) return null;
    return {
      trip: tripTitle(trip.snapshot),
      state,
      tz: trip.snapshot.tz,
      checking: features.fleet.busy.has(id),
      sampleChange: trip.sampleChange === true,
      onCheckNow: () => void features.fleet.refreshOne(id),
      onStop: () => {
        features.fleet.setWatching(id, false);
        setAlertsFor(null);
      },
    };
  })();

  const overlays = (
    <>
      {historyOpen ? (
        <HistoryDrawer
          entries={features.history.entries}
          writable={features.history.writable}
          currentQuery={shownQuery}
          now={historyNow}
          onOpen={(snap) => openQuery(snap.query)}
          onCompare={(a, b) => setCompare({ mode: "plans", plans: [a.snapshot, b.snapshot] })}
          onDelete={features.history.remove}
          onRestore={features.history.restore}
          onClear={features.history.clear}
          onAnnounce={announce}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
      {compare ? <CompareView source={compare} costOf={costOfRoute} onClose={() => setCompare(null)} /> : null}
      {alertsProps ? <AlertsPanel {...alertsProps} onClose={() => setAlertsFor(null)} /> : null}
      {features.toast ? (
        <Toast
          toast={features.toast}
          onReview={() => {
            setAlertsFor(features.toast?.source ?? null);
            features.dismissToast();
          }}
          onClose={features.dismissToast}
        />
      ) : null}
    </>
  );

  const header = (
    <AppHeader
      demo={Boolean(demo)}
      view={view}
      historyCount={features.history.entries.length}
      planQuery={shownQuery}
      onNavigate={(v) => navigate(v)}
      onHistory={() => setHistoryOpen(true)}
    >
      <LanguageSwitch onAnnounce={announce} />
    </AppHeader>
  );

  if (view !== "planner") {
    const trip = route.trip ? features.fleet.trips.find((x) => x.id === route.trip) ?? null : null;
    return (
      <>
        <div className="app app--page">
          {header}
          {demo ? <DemoNote /> : null}
          <main className="page">
            {view === "fleet" ? (
              <FleetBoard
                trips={features.fleet.trips}
                writable={features.fleet.writable}
                busy={features.fleet.busy}
                failed={features.fleet.failed}
                sampleStatus={features.fleet.sampleStatus}
                refreshingAll={features.fleet.refreshingAll}
                costOf={costOfPlan}
                canAddCurrent={hasResults && shownQuery !== null}
                canLoadSample={config !== null}
                onLoadSample={() => config && void features.fleet.loadSample(config.examples, clockRef.current?.now() ?? appNow(), config.default_interval_mi)}
                onAddCurrent={() => data && shownQuery && features.fleet.addCurrent(data, shownQuery)}
                onRefreshAll={() => void features.fleet.refreshAll()}
                onRefreshOne={(id) => void features.fleet.refreshOne(id)}
                onOpen={(tr) => openQuery(tr.snapshot.query)}
                onDriver={(tr) => navigate("driver", tr.id)}
                onToggleWatch={features.fleet.setWatching}
                onAccept={features.fleet.accept}
                onDetails={(id) => setAlertsFor({ kind: "fleet", id })}
                onRemove={features.fleet.remove}
                onRestore={features.fleet.restore}
                onAnnounce={announce}
              />
            ) : (
              <DriverView
                trip={trip}
                trips={features.fleet.trips}
                canUseCurrent={hasResults && shownQuery !== null}
                onPick={(tr) => navigate("driver", tr.id)}
                onUseCurrent={() => data && shownQuery && navigate("driver", features.fleet.addCurrent(data, shownQuery))}
                now={appNow}
                fromFleet={cameFrom === "fleet"}
                refreshing={trip ? features.fleet.busy.has(trip.id) : false}
                failed={trip ? features.fleet.failed.has(trip.id) : false}
                onRefresh={() => trip && void features.fleet.refreshOne(trip.id)}
                onApply={() => trip && features.fleet.accept(trip.id)}
                onBack={() => navigate("fleet")}
                onPlan={() => navigate("planner")}
              />
            )}
          </main>
          <StatusArea liveMessage={liveMessage} bootSlow={false} bootError={null} loading={false} slow={false} error={null} onRetry={() => undefined} onBootRetry={() => undefined} />
          <AppFooter attribution={locale === "en" ? config?.attribution ?? t("footer.attribution") : t("footer.attribution")} />
        </div>
        {overlays}
      </>
    );
  }

  return (
    <>
      <SkipLinks hasResults={hasResults} heatReady={heat.status === "ready"} onResults={goToResults} />
      <div className="app">
        {header}
        {demo ? <DemoNote /> : null}

        {hasResults && data ? (
          <TripSummary request={data.request} editing={editing} onToggleEdit={onToggleEdit} />
        ) : null}
        {watchedHere && watchState?.pending ? (
          <div className="strip-slot">
            <ChangeStrip diff={watchState.pending.diff} at={watchState.pending.at} tz={planTz} onApply={applyWatchUpdate} onDetails={() => setAlertsFor({ kind: "planner" })} />
          </div>
        ) : watchedHere && watchState?.appliedAt != null ? (
          <div className="strip-slot">
            <AppliedStrip at={watchState.appliedAt} tz={planTz} onDetails={() => setAlertsFor({ kind: "planner" })} onDismiss={features.watch.dismissApplied} />
          </div>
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
              heading={hasResults ? null : t("app.planTrip")}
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
          bootError={bootError ? t("app.bootError") : null}
          loading={firstLoad || plan.status === "loading"}
          slow={slow}
          error={plan.error}
          onRetry={() => submit(values)}
          onBootRetry={() => setBootNonce((n) => n + 1)}
        />

        {!hasResults && plan.status !== "loading" ? (
          <section className="how" aria-labelledby="how-title">
            <h2 id="how-title" className="section-title">
              {t("app.howTitle")}
            </h2>
            <ol>
              <li>{t("app.how1")}</li>
              <li>{t("app.how2")}</li>
              <li>{t("app.how3")}</li>
            </ol>
          </section>
        ) : null}

        {firstLoad ? <BannerSkeleton /> : null}
        {hasResults && data ? (
          <RecommendationBanner
            plan={data}
            headlineRef={headlineRef}
            onViewCheckpoints={() => setFocusRequest((f) => ({ routeId: data.recommendation.route_id, nonce: (f?.nonce ?? 0) + 1 }))}
            busy={plan.status === "loading"}
            actions={
              <WatchToggle
                watching={watchedHere}
                checking={watchedHere && features.watch.checking}
                unavailable={!features.watch.writable && !watchedHere}
                offerable={features.notify.offerable}
                onToggle={(on) => {
                  if (on && shownQuery) features.watch.start(data, shownQuery);
                  else features.watch.stop();
                }}
                onAllow={features.notify.allow}
                onDecline={features.notify.decline}
              />
            }
            meta={
              watchedHere && watchState && !watchState.pending ? (
                <p className="watch-meta">{t("watch.meta", { time: formatClockTime(watchState.lastCheckAt, planTz) })}</p>
              ) : null
            }
          />
        ) : null}

        <div className={hasResults ? "map-section map-section--results" : "map-section"}>
          {hasResults ? <MapLegend legendRef={legendRef} cellMi={heat.prepared && heat.prepared.spacingMi > 0 ? Math.round(heat.prepared.spacingMi) : null} /> : null}
          <MapView
            mapRef={mapRef}
            tileUrl={TILE_URL}
            labelsUrl={TILE_LABELS_URL}
            attributionHtml={attributionHtml()}
            reducedMotion={reduced}
            handlers={handlers}
          />
          {plan.status === "loading" ? (
            <div className="map-pill" aria-hidden="true">
              <SpinnerIcon size={14} />
              <span>{t("status.finding")}</span>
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

        <StopSuggestionsContext.Provider value={stopApi}>
        <RouteList
          plan={data}
          skeleton={firstLoad}
          replanning={plan.status === "loading"}
          selectedId={selectedId}
          openCp={openCp}
          focusRequest={focusRequest}
          onSelect={onSelect}
          onPreview={onPreview}
          onCheckpoint={onCheckpoint}
          headerActions={
            currentSnapshot && currentSnapshot.routes.length > 1 ? (
              <button type="button" className="quiet-btn" aria-label={t("compare.buttonName")} onClick={() => setCompare({ mode: "routes", plan: currentSnapshot })}>
                {t("compare.button")}
              </button>
            ) : null
          }
        />

        </StopSuggestionsContext.Provider>

        <InfoNotes notes={notes} />

        {hasResults ? <AssumptionsNote /> : null}
        <AppFooter attribution={locale === "en" ? config?.attribution ?? t("footer.attribution") : t("footer.attribution")} />
      </div>
      {hasResults && data ? <PrintSheet plan={data} routeId={selectedId} demo={Boolean(demo)} /> : null}
      {overlays}
    </>
  );
}
