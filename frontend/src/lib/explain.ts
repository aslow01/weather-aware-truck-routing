import type { Checkpoint, RiskLevel, RiskScore } from "../api/types";
import { BAND_EDGES, LOAD_LIMIT_LB, levelFromScore, rainScore, snowScore, windTableScore, windWithLoad } from "./risk";

/**
 * "Why this level?": which variable decided a checkpoint's level and where its value sits among the bands.
 * Pure. It uses the front mirror of the server rules (lib/risk.ts) and refuses to explain (returns null)
 * if that mirror disagrees with the level the server sent, so the screen can never contradict the API.
 */

export type Variable = "wind" | "rain" | "snow";
/** Short word for the Level column; `windLoad` is wind raised by the load rule. */
export type DecidingWord = Variable | "windLoad";

const ORDER: readonly Variable[] = ["wind", "rain", "snow"];
const TABLE_SCORE: Record<Variable, (v: number) => RiskScore> = { wind: windTableScore, rain: rainScore, snow: snowScore };

export interface Ruler {
  variable: Variable;
  value: number;
  /** Band of the raw value (wind: before the load rule), 0 Low .. 4 No Travel. */
  band: number;
  /** Band after the load rule when it raised this wind value, else null. */
  raisedBand: number | null;
  /** Lower edge of bands 1..4. */
  edges: readonly number[];
  /** 0..1 along five equal bands. */
  position: number;
}

export interface VariableReading {
  variable: Variable;
  value: number;
  level: RiskLevel;
}

export interface LevelExplanation {
  kind: "all-low" | "decided";
  level: RiskLevel;
  /** Variables whose level equals the checkpoint level (empty when all Low). */
  deciding: Variable[];
  /** True when the wind level is the load rule's doing. */
  viaLoad: boolean;
  load: { limitLb: number; tableLevel: RiskLevel; raisedTo: RiskLevel } | null;
  rulers: Ruler[];
  /** The variables that did not decide, with their own level. */
  others: VariableReading[];
}

/** Position 0..1 of a value on a ruler of five equal bands; the open top band is drawn up to 1.5 times its lower edge. */
export function rulerPosition(variable: Variable, value: number): number {
  const edges = BAND_EDGES[variable];
  const band = TABLE_SCORE[variable](value);
  const lo = band === 0 ? 0 : (edges[band - 1] as number);
  const hi = band === 4 ? lo * 1.5 : (edges[band] as number);
  const frac = hi === lo ? 0 : Math.min(1, Math.max(0, (value - lo) / (hi - lo)));
  return (band + frac) / 5;
}

function valueOf(cp: Checkpoint, v: Variable): number {
  return v === "wind" ? cp.weather.wind_mph : v === "rain" ? cp.weather.rain_in_hr : cp.weather.snow_in_hr;
}

export function explainCheckpoint(cp: Checkpoint, weightLb: number): LevelExplanation | null {
  const wind = windWithLoad(cp.weather.wind_mph, weightLb);
  const mirror: Record<Variable, RiskScore> = {
    wind: wind.score,
    rain: rainScore(cp.weather.rain_in_hr),
    snow: snowScore(cp.weather.snow_in_hr),
  };
  const worst = Math.max(mirror.wind, mirror.rain, mirror.snow) as RiskScore;
  const agrees =
    levelFromScore(worst) === cp.level &&
    cp.levels.wind === levelFromScore(mirror.wind) &&
    cp.levels.rain === levelFromScore(mirror.rain) &&
    cp.levels.snow === levelFromScore(mirror.snow) &&
    cp.levels.wind_table === levelFromScore(windTableScore(cp.weather.wind_mph));
  if (!agrees) return null;

  const level = cp.level;
  const readings = (list: Variable[]): VariableReading[] =>
    list.map((variable) => ({ variable, value: valueOf(cp, variable), level: levelFromScore(mirror[variable]) }));
  if (worst === 0) {
    return { kind: "all-low", level, deciding: [], viaLoad: false, load: null, rulers: [], others: readings([...ORDER]) };
  }

  const deciding = ORDER.filter((v) => mirror[v] === worst);
  const raised = wind.rule !== "none";
  const viaLoad = raised && deciding.includes("wind");
  const load =
    wind.rule === "none"
      ? null
      : { limitLb: LOAD_LIMIT_LB[wind.rule], tableLevel: levelFromScore(windTableScore(cp.weather.wind_mph)), raisedTo: levelFromScore(wind.score) };
  const rulers: Ruler[] = deciding.map((variable) => {
    const value = valueOf(cp, variable);
    return {
      variable,
      value,
      band: TABLE_SCORE[variable](value),
      raisedBand: variable === "wind" && raised ? wind.score : null,
      edges: BAND_EDGES[variable],
      position: rulerPosition(variable, value),
    };
  });
  return {
    kind: "decided",
    level,
    deciding,
    viaLoad,
    load: viaLoad ? load : null,
    rulers,
    others: readings(ORDER.filter((v) => !deciding.includes(v))),
  };
}

/** The words of the Level column: `snow`, `wind + load`, or several for a tie. */
export function decidingVariables(e: LevelExplanation): DecidingWord[] {
  return e.deciding.map((v) => (v === "wind" && e.viaLoad ? "windLoad" : v));
}
