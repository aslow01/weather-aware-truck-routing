import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAbort } from "../api/client";
import type { ExampleTrip, PlanResponse } from "../api/types";
import { t } from "../i18n";
import { type HistoryEntry, addEntry, createHistoryStore, removeEntry, restoreEntry } from "../lib/history";
import {
  type FleetTrip,
  acceptPending,
  addTrip,
  createFleetStore,
  newTrip,
  nextTruck,
  refreshTrip,
  removeTrip,
  type SampleSpec,
  mergeSample,
  sampleFleetSpecs,
  setWatching,
  tripWatchState,
} from "../lib/fleet";
import { notifyPermission, requestNotifyPermission, showNotification, type NotifyPermission } from "../lib/notify";
import { type PlanSnapshot, snapshotFromPlan } from "../lib/snapshot";
import { createJsonStore, isRecord } from "../lib/store";
import { planQuery } from "../lib/urlState";
import { type PlanDiff, type WatchState, applyCheck, applyPending, isDue, isWatchState, recordError, startWatch } from "../lib/watch";
import { toastLine } from "../lib/watchText";
import { useStored } from "./useStored";

/** How often the scheduler looks at the clock. A trip is checked when its own 15 minutes are over. */
const TICK_MS = 30_000;
const SAMPLE_CONCURRENCY = 2;

const historyStore = createHistoryStore();
const fleetStore = createFleetStore();
const watchStore = createJsonStore<WatchState | null>({
  key: "wtr.watch",
  version: 1,
  validate: (x): x is WatchState | null => x === null || isWatchState(x),
  fallback: () => null,
});

export type NotifyChoice = "allowed" | "later" | "denied" | null;
interface Prefs {
  notify: NotifyChoice;
}
const prefsStore = createJsonStore<Prefs>({
  key: "wtr.prefs",
  version: 1,
  validate: (x): x is Prefs => isRecord(x) && (x["notify"] === null || x["notify"] === "allowed" || x["notify"] === "later" || x["notify"] === "denied"),
  fallback: () => ({ notify: null }),
});

/** Which watched thing a change belongs to: the plan in the planner, or one trip on the fleet board. */
export type AlertSource = { kind: "planner" } | { kind: "fleet"; id: string };

export interface ToastData {
  id: number;
  line: string;
  at: number;
  /** Changes held back because a newer one replaced the toast. */
  more: number;
  source: AlertSource;
  tz: string;
}

export interface FeaturesOptions {
  /**
   * The app's clock, in ms: the server time from `/api/config`, running on from there (in the demo that is the frozen
   * recorded day). Every saved time (plans, checks, changes) and the 15-minute schedule use it, never the browser's own clock.
   */
  now(): number;
  fetchPlan(query: string, signal?: AbortSignal): Promise<PlanResponse>;
  announce(message: string): void;
  /** Opens the alerts panel (from a browser notification). */
  onReview(source: AlertSource): void;
}

export function useFeatures({ now: appNow, fetchPlan, announce, onReview }: FeaturesOptions) {
  const history = useStored(historyStore);
  const watch = useStored(watchStore);
  const fleet = useStored(fleetStore);
  const prefs = useStored(prefsStore);
  // `update` and `latest` never change; the wrapper objects do, so the callbacks below depend on these.
  const { update: updateHistory, latest: historyLatest } = history;
  const { update: updateWatch, latest: watchLatest } = watch;
  const { update: updateFleet, latest: fleetLatest } = fleet;
  const { update: updatePrefs } = prefs;

  const [toast, setToast] = useState<ToastData | null>(null);
  const toastId = useRef(0);
  const [checking, setChecking] = useState(false);
  const checkingWatch = useRef(false);
  /** Full plans of pending updates (the saved state only keeps summaries). */
  const pendingPlans = useRef(new Map<string, PlanResponse>());
  const [busyTrips, setBusyTrips] = useState<ReadonlySet<string>>(new Set());
  const [failedTrips, setFailedTrips] = useState<ReadonlySet<string>>(new Set());
  const [sampleStatus, setSampleStatus] = useState<"idle" | "loading" | "partial">("idle");
  const [refreshingAll, setRefreshingAll] = useState(false);
  const busyRef = useRef(new Set<string>());
  const callbacks = useRef({ announce, onReview, fetchPlan, now: appNow });
  callbacks.current = { announce, onReview, fetchPlan, now: appNow };
  const clock = useCallback(() => callbacks.current.now(), []);

  /* ---------------- toast ---------------- */

  const raise = useCallback((diff: PlanDiff, tz: string, source: AlertSource) => {
    const line = toastLine(diff);
    const at = clock();
    setToast((prev) => {
      const same = prev && prev.source.kind === source.kind && (source.kind === "planner" || (prev.source.kind === "fleet" && prev.source.id === source.id));
      const more = prev && same ? prev.more + 1 : 0;
      return { id: ++toastId.current, line, at, more, source, tz };
    });
    callbacks.current.announce(line);
    showNotification(t("notify.title"), line, () => callbacks.current.onReview(source));
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  /* ---------------- history ---------------- */

  const recordHistory = useCallback(
    (snapshot: PlanSnapshot) => {
      updateHistory((prev) => addEntry(prev, snapshot, snapshot.savedAt));
    },
    [updateHistory, historyLatest],
  );

  const removeHistory = useCallback(
    (id: string): { entry: HistoryEntry; index: number } | null => {
      const index = historyLatest.current.findIndex((e) => e.id === id);
      const entry = historyLatest.current[index];
      if (!entry) return null;
      updateHistory((prev) => removeEntry(prev, id));
      return { entry, index };
    },
    [updateHistory, historyLatest],
  );

  const restoreHistory = useCallback(
    (entry: HistoryEntry, index: number) => {
      updateHistory((prev) => restoreEntry(prev, entry, index));
    },
    [updateHistory, historyLatest],
  );

  const clearHistory = useCallback(() => {
    updateHistory(() => []);
  }, [updateHistory, historyLatest]);

  /* ---------------- planner watch ---------------- */

  /** A plan was shown (a new search, or an applied update). A normal search starts from what is on screen. */
  const onPlanShown = useCallback(
    (plan: PlanResponse, query: string, fromWatch: boolean) => {
      const snapshot = snapshotFromPlan(plan, query, clock());
      recordHistory(snapshot);
      const w = watchLatest.current;
      if (w && w.query === query && !fromWatch) {
        pendingPlans.current.delete(query);
        updateWatch(() => ({ ...w, baseline: snapshot, pending: null, appliedAt: null, lastCheckAt: snapshot.savedAt, lastError: null }));
      }
    },
    [recordHistory, updateWatch, watchLatest],
  );

  const startWatching = useCallback(
    (plan: PlanResponse, query: string) => {
      const snapshot = snapshotFromPlan(plan, query, clock());
      updateWatch(() => startWatch(snapshot, snapshot.savedAt));
      callbacks.current.announce(t("watch.started"));
    },
    [updateWatch, watchLatest],
  );

  const stopWatching = useCallback(() => {
    const w = watchLatest.current;
    if (w) pendingPlans.current.delete(w.query);
    updateWatch(() => null);
    callbacks.current.announce(t("watch.stopped"));
  }, [updateWatch, watchLatest]);

  const checkWatchNow = useCallback(async () => {
    const w = watchLatest.current;
    if (!w || checkingWatch.current) return;
    checkingWatch.current = true;
    setChecking(true);
    try {
      const plan = await callbacks.current.fetchPlan(w.query);
      const now = clock();
      const current = watchLatest.current;
      if (!current || current.query !== w.query) return; // stopped or replaced while the request was open
      const r = applyCheck(current, snapshotFromPlan(plan, w.query, now), now);
      if (r.state.pending) pendingPlans.current.set(w.query, plan);
      else pendingPlans.current.delete(w.query);
      updateWatch(() => r.state);
      if (r.diff) raise(r.diff, plan.request.tz, { kind: "planner" });
    } catch (e) {
      if (isAbort(e)) return;
      const current = watchLatest.current;
      if (current && current.query === w.query) updateWatch(() => recordError(current, clock()));
    } finally {
      checkingWatch.current = false;
      setChecking(false);
    }
  }, [raise, updateWatch, watchLatest]);

  /** Takes the held plan out for the screen; the saved state moves its baseline to it. Null when nothing is pending. */
  const takePendingPlan = useCallback((): { plan: PlanResponse; query: string } | null => {
    const w = watchLatest.current;
    if (!w?.pending) return null;
    const full = pendingPlans.current.get(w.query) ?? null;
    if (!full) return null;
    pendingPlans.current.delete(w.query);
    updateWatch(() => applyPending(w, clock()));
    return { plan: full, query: w.query };
  }, [updateWatch, watchLatest]);

  const dismissApplied = useCallback(() => {
    const w = watchLatest.current;
    if (w?.appliedAt != null) updateWatch(() => ({ ...w, appliedAt: null }));
  }, [updateWatch, watchLatest]);

  /* ---------------- notification offer ---------------- */

  const notifyOfferable = notifyPermission() === "default" && prefs.value.notify === null;
  const [permission, setPermission] = useState<NotifyPermission>(() => notifyPermission());

  const allowNotifications = useCallback(async (): Promise<NotifyPermission> => {
    const result = await requestNotifyPermission();
    setPermission(result);
    updatePrefs(() => ({ notify: result === "granted" ? "allowed" : result === "denied" ? "denied" : "later" }));
    return result;
  }, [updatePrefs]);

  const declineNotifications = useCallback(() => {
    updatePrefs(() => ({ notify: "later" }));
  }, [updatePrefs]);

  /* ---------------- fleet board ---------------- */

  const setBusy = useCallback((id: string, on: boolean) => {
    if (on) busyRef.current.add(id);
    else busyRef.current.delete(id);
    setBusyTrips(new Set(busyRef.current));
  }, []);

  const refreshOne = useCallback(
    async (id: string): Promise<void> => {
      const trip = fleetLatest.current.find((x) => x.id === id);
      if (!trip || busyRef.current.has(id)) return;
      setBusy(id, true);
      try {
        const plan = await callbacks.current.fetchPlan(trip.snapshot.query);
        const now = clock();
        const current = fleetLatest.current.find((x) => x.id === id);
        if (!current) return;
        const r = refreshTrip(current, snapshotFromPlan(plan, current.snapshot.query, now), now);
        updateFleet((list) => list.map((x) => (x.id === id ? r.trip : x)));
        setFailedTrips((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        if (r.diff) raise(r.diff, plan.request.tz, { kind: "fleet", id });
      } catch (e) {
        if (isAbort(e)) return;
        setFailedTrips((prev) => new Set(prev).add(id));
      } finally {
        setBusy(id, false);
      }
    },
    [updateFleet, fleetLatest, raise, setBusy],
  );

  const refreshAll = useCallback(async () => {
    setRefreshingAll(true);
    const ids = fleetLatest.current.map((x) => x.id);
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        if (id) await refreshOne(id);
      }
    };
    await Promise.all(Array.from({ length: Math.min(SAMPLE_CONCURRENCY, ids.length) }, worker));
    setRefreshingAll(false);
    callbacks.current.announce(t("fleet.refreshed"));
  }, [fleetLatest, refreshOne]);

  const loadSample = useCallback(
    async (examples: readonly ExampleTrip[], nowMs: number, interval: number) => {
      const specs = sampleFleetSpecs(examples, nowMs, interval);
      if (specs.length === 0) return;
      setSampleStatus("loading");
      let failures = 0;
      let cursor = 0;
      const results: Array<{ at: number; spec: SampleSpec; snapshot: PlanSnapshot }> = [];
      const worker = async () => {
        while (cursor < specs.length) {
          const at = cursor++;
          const spec = specs[at];
          if (!spec) break;
          try {
            const plan = await callbacks.current.fetchPlan(planQuery(spec.values));
            results.push({ at, spec, snapshot: snapshotFromPlan(plan, planQuery(spec.values), clock()) });
          } catch (e) {
            if (!isAbort(e)) failures += 1;
          }
        }
      };
      await Promise.all(Array.from({ length: SAMPLE_CONCURRENCY }, worker));
      if (results.length > 0) {
        const loaded = results.sort((a, b) => a.at - b.at);
        const now = clock();
        updateFleet((list) => mergeSample(list, loaded, now));
        callbacks.current.announce(t("fleet.sampleDone"));
      }
      setSampleStatus(failures > 0 ? "partial" : "idle");
    },
    [updateFleet, fleetLatest],
  );

  /** Adds the plan on screen to the board and returns the new trip's id. */
  const addCurrentPlan = useCallback(
    (plan: PlanResponse, query: string): string => {
      const snapshot = snapshotFromPlan(plan, query, clock());
      const trip = newTrip(snapshot, nextTruck(fleetLatest.current), t("fleet.unassigned"), false);
      updateFleet((list) => addTrip(list, trip));
      callbacks.current.announce(t("fleet.added"));
      return trip.id;
    },
    [updateFleet, fleetLatest, clock],
  );

  const removeFromFleet = useCallback(
    (id: string): { trip: FleetTrip; index: number } | null => {
      const index = fleetLatest.current.findIndex((x) => x.id === id);
      const trip = fleetLatest.current[index];
      if (!trip) return null;
      updateFleet((list) => removeTrip(list, id));
      return { trip, index };
    },
    [updateFleet, fleetLatest],
  );

  const restoreToFleet = useCallback(
    (trip: FleetTrip, index: number) => {
      updateFleet((list) => {
        if (list.some((x) => x.id === trip.id)) return list;
        return [...list.slice(0, index), trip, ...list.slice(index)];
      });
    },
    [updateFleet, fleetLatest],
  );

  const setTripWatching = useCallback(
    (id: string, on: boolean) => {
      updateFleet((list) => list.map((x) => (x.id === id ? setWatching(x, on, clock()) : x)));
      callbacks.current.announce(on ? t("watch.started") : t("watch.stopped"));
    },
    [updateFleet, fleetLatest],
  );

  const acceptTripUpdate = useCallback(
    (id: string) => {
      updateFleet((list) => list.map((x) => (x.id === id ? acceptPending(x, clock()) : x)));
    },
    [updateFleet, fleetLatest],
  );

  /* ---------------- scheduler: every watched thing is checked each 15 minutes while the tab is open ---------------- */

  const checkDue = useCallback(() => {
    const now = clock();
    const w = watchLatest.current;
    if (w && isDue(w, now)) void checkWatchNow();
    for (const trip of fleetLatest.current) {
      const s = tripWatchState(trip);
      if (s && isDue(s, now)) void refreshOne(trip.id);
    }
  }, [checkWatchNow, fleetLatest, refreshOne, watchLatest]);

  useEffect(() => {
    const timer = window.setInterval(checkDue, TICK_MS);
    const onVisible = () => {
      if (!document.hidden) checkDue();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [checkDue]);

  return useMemo(
    () => ({
      history: {
        entries: history.value,
        writable: history.writable,
        record: recordHistory,
        remove: removeHistory,
        restore: restoreHistory,
        clear: clearHistory,
      },
      watch: {
        state: watch.value,
        writable: watch.writable,
        checking,
        start: startWatching,
        stop: stopWatching,
        checkNow: checkWatchNow,
        takePending: takePendingPlan,
        dismissApplied,
      },
      notify: { offerable: notifyOfferable, permission, allow: allowNotifications, decline: declineNotifications },
      fleet: {
        trips: fleet.value,
        writable: fleet.writable,
        busy: busyTrips,
        failed: failedTrips,
        sampleStatus,
        refreshingAll,
        loadSample,
        addCurrent: addCurrentPlan,
        remove: removeFromFleet,
        restore: restoreToFleet,
        setWatching: setTripWatching,
        accept: acceptTripUpdate,
        refreshOne,
        refreshAll,
      },
      toast,
      dismissToast,
      onPlanShown,
    }),
    [
      acceptTripUpdate,
      addCurrentPlan,
      allowNotifications,
      busyTrips,
      checkWatchNow,
      checking,
      clearHistory,
      declineNotifications,
      dismissApplied,
      dismissToast,
      failedTrips,
      fleet.value,
      fleet.writable,
      history.value,
      history.writable,
      loadSample,
      notifyOfferable,
      onPlanShown,
      permission,
      recordHistory,
      refreshAll,
      refreshOne,
      refreshingAll,
      removeFromFleet,
      removeHistory,
      restoreHistory,
      restoreToFleet,
      sampleStatus,
      setTripWatching,
      startWatching,
      stopWatching,
      takePendingPlan,
      toast,
      watch.value,
      watch.writable,
    ],
  );
}

export type Features = ReturnType<typeof useFeatures>;
