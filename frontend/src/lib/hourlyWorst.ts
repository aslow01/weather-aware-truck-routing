import type { RiskLevel } from "../api/types";
import { LEVELS } from "./risk";

/**
 * The worst risk level in the corridor at each forecast hour (Risk layer), `null` where an hour has no data.
 * It feeds the colored track of the forecast dock: one cell per hour.
 */
export function hourlyWorst(worstByHour: ArrayLike<number>): (RiskLevel | null)[] {
  const out: (RiskLevel | null)[] = [];
  for (let h = 0; h < worstByHour.length; h++) {
    const score = worstByHour[h] ?? -1;
    out.push(score < 0 ? null : (LEVELS[Math.min(score, LEVELS.length - 1)] ?? null));
  }
  return out;
}
