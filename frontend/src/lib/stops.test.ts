import { describe, expect, it } from "vitest";
import type { Checkpoint, Stop } from "../api/types";
import { interleaveStops, stopTitle, stopWhen } from "./stops";

const rest: Stop = { kind: "rest_10h", mile: 540.8, start_utc: "2026-12-11T03:30:00Z", duration_s: 36000, lat: 40, lon: -105 };
const brk: Stop = { kind: "break_30min", mile: 120, start_utc: "2026-12-10T22:00:00Z", duration_s: 1800, lat: 40, lon: -105 };
const cp = (mile: number) => ({ index: Math.round(mile / 25), mile }) as Checkpoint;

describe("stops", () => {
  it("titles", () => {
    expect(stopTitle(rest)).toBe("Rest 10\u00A0h");
    expect(stopTitle(brk)).toBe("Break 30\u00A0min");
  });

  it("says when the stop starts and ends, in the trip zone", () => {
    expect(stopWhen(rest, "America/Denver", "MST")).toBe("Thu 8:30 PM – Fri 6:30 AM");
    expect(stopWhen(brk, "America/Denver", "MST")).toBe("Thu 3:00 PM – 3:30 PM");
  });

  it("puts each stop between the checkpoints it falls between", () => {
    const rows = interleaveStops([cp(100), cp(125), cp(525), cp(550)], [rest, brk]);
    expect(rows.map((r) => (r.kind === "stop" ? `stop@${r.stop.mile}` : `cp@${r.checkpoint.mile}`))).toEqual([
      "cp@100",
      "stop@120",
      "cp@125",
      "cp@525",
      "stop@540.8",
      "cp@550",
    ]);
  });

  it("puts a stop after the last checkpoint at the end", () => {
    const rows = interleaveStops([cp(100)], [brk]);
    expect(rows.map((r) => r.kind)).toEqual(["cp", "stop"]);
  });
});
