/**
 * Loading stages. The server answers once, with everything, so the stages are timed on the page from the typical cold
 * times measured on 11 Dec 2026 (places 1-2.4 s, routes 1.8-7.4 s, weather 0.2-1.1 s plus elevation, alerts 0.3-3.2 s).
 * They say what is being done, never a percentage; and they stop moving at the last one rather than pretend to finish.
 */
export type StageId = "places" | "routes" | "weather" | "alerts";

export const STAGES: ReadonlyArray<{ id: StageId; startsAtMs: number }> = [
  { id: "places", startsAtMs: 0 },
  { id: "routes", startsAtMs: 2_000 },
  { id: "weather", startsAtMs: 8_000 },
  { id: "alerts", startsAtMs: 11_000 },
];

export function stageAt(elapsedMs: number): StageId {
  let current: StageId = "places";
  for (const s of STAGES) if (elapsedMs >= s.startsAtMs) current = s.id;
  return current;
}

/** Past this a plan is "taking longer than usual" and the page says so and offers to keep waiting or retry. */
export const SLOW_AFTER_MS = 20_000;
