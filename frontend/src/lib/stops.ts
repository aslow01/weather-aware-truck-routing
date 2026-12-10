import type { Checkpoint, Stop } from "../api/types";
import { NBSP } from "./format";
import { formatTableEta, parseIso, zonedParts } from "./time";

/** `Rest 10 h` / `Break 30 min` */
export function stopTitle(stop: Stop): string {
  return stop.kind === "rest_10h" ? `Rest 10${NBSP}h` : `Break 30${NBSP}min`;
}

/** `Thu 8:30 PM – Fri 6:30 AM` (the end drops the weekday when the stop ends the same day). */
export function stopWhen(stop: Stop, tz: string, headerAbbr: string): string {
  const start = parseIso(stop.start_utc);
  const end = start + stop.duration_s * 1000;
  const a = zonedParts(start, tz);
  const b = zonedParts(end, tz);
  const first = formatTableEta(start, tz, headerAbbr);
  const second = formatTableEta(end, tz, headerAbbr);
  const sameDay = a.weekday === b.weekday && a.day === b.day && a.month === b.month;
  return `${first} – ${sameDay ? second.replace(`${b.weekday} `, "") : second}`;
}

export type TableRow = { kind: "cp"; checkpoint: Checkpoint } | { kind: "stop"; stop: Stop };

/** Checkpoint rows with each stop placed before the first checkpoint that lies beyond its mile. */
export function interleaveStops(checkpoints: readonly Checkpoint[], stops: readonly Stop[]): TableRow[] {
  const pending = [...stops].sort((a, b) => a.mile - b.mile);
  const rows: TableRow[] = [];
  for (const checkpoint of checkpoints) {
    while (pending.length > 0 && (pending[0] as Stop).mile < checkpoint.mile) {
      rows.push({ kind: "stop", stop: pending.shift() as Stop });
    }
    rows.push({ kind: "cp", checkpoint });
  }
  for (const stop of pending) rows.push({ kind: "stop", stop });
  return rows;
}
