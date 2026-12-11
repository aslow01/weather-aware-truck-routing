/**
 * The sky and the rate side by side, honestly. The label ("Heavy snow") comes from the weather model's WMO code;
 * the risk level comes from the measured rate. They can disagree, so a precipitation label carries its rate
 * (`Heavy snow (1.25 in/hr)`) and an intensity word that the rate contradicts is replaced by the one it implies.
 * Pure; the cut-offs are the ones of the risk rules (`BAND_EDGES`), never a second table. Nothing here touches a
 * level or a score.
 */
import type { ConditionKey, CheckpointWeather } from "../api/types";
import { BAND_EDGES } from "./risk";

export type PrecipKind = "rain" | "snow";
export type PrecipBand = "light" | "moderate" | "heavy";
export type Rates = Partial<Pick<CheckpointWeather, "rain_in_hr" | "snow_in_hr">>;

/** The key of each intensity, by kind: the WMO code names the same three. */
const BY_BAND: Record<PrecipKind, Record<PrecipBand, ConditionKey>> = {
  rain: { light: "rain_light", moderate: "rain", heavy: "rain_heavy" },
  snow: { light: "snow_light", moderate: "snow", heavy: "snow_heavy" },
};

const KIND_OF: Partial<Record<ConditionKey, PrecipKind>> = {
  drizzle: "rain",
  freezing_drizzle: "rain",
  rain_light: "rain",
  rain: "rain",
  rain_heavy: "rain",
  freezing_rain: "rain",
  thunderstorm: "rain",
  snow_light: "snow",
  snow: "snow",
  snow_heavy: "snow",
};

/** A rate that rounds to `0.00` says nothing; below this it is left out. */
const SHOWN_MIN_IN_HR = 0.005;

export function precipKind(key: ConditionKey): PrecipKind | null {
  return KIND_OF[key] ?? null;
}

/**
 * Light below the Moderate edge of the risk table, moderate up to the High edge, heavy from there: so "heavy"
 * means the variable alone puts the checkpoint at High or worse.
 */
export function precipBand(kind: PrecipKind, inHr: number): PrecipBand {
  const [moderate, high] = BAND_EDGES[kind];
  return inHr < moderate ? "light" : inHr < high ? "moderate" : "heavy";
}

/** The measured rate for this kind, or null when it is missing or would show as 0.00. */
export function precipRate(kind: PrecipKind, rates: Rates): number | null {
  const value = kind === "snow" ? rates.snow_in_hr : rates.rain_in_hr;
  return typeof value === "number" && Number.isFinite(value) && value >= SHOWN_MIN_IN_HR ? value : null;
}

const hasIntensity = (key: ConditionKey): boolean => key.endsWith("_light") || key.endsWith("_heavy") || key === "rain" || key === "snow";

/**
 * The condition key whose intensity agrees with the measured rate. Only the three keys per kind have an intensity
 * (drizzle, freezing rain and thunderstorm keep their name). Without a rate the key is returned as it came.
 */
export function softenedCondition(key: ConditionKey, rates: Rates): ConditionKey {
  const kind = precipKind(key);
  if (!kind || !hasIntensity(key)) return key;
  const value = kind === "snow" ? rates.snow_in_hr : rates.rain_in_hr;
  if (typeof value !== "number" || !Number.isFinite(value)) return key;
  return BY_BAND[kind][precipBand(kind, value)];
}
