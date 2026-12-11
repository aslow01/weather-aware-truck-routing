import { ApiError } from "../api/client";
import type { FieldData } from "../api/types";
import { type MessageKey, t } from "../i18n";
import { formatInteger } from "./format";
import { formatDateTime } from "./time";

/**
 * Error texts by code. The API sends an English message and, for every field, the same message as data
 * (`fields_data`); the interface writes the sentence itself in the active language. A code it does not know
 * (the API grew) shows the API's English text as plain text.
 */

const FIELD_KEYS: Readonly<Record<string, MessageKey>> = {
  too_long: "validation.tooLong",
  too_short: "validation.tooShort",
  latitude_range: "validation.latRange",
  longitude_range: "validation.lonRange",
  bad_format: "validation.departureFormat",
  nonexistent_datetime: "validation.departureInvalid",
  invalid_time_zone: "validation.tzInvalid",
  interval_choice: "validation.interval",
  scenario_choice: "api.scenarioChoice",
  same_location: "api.sameLocation",
};

const REQUIRED_KEYS: Readonly<Record<string, MessageKey>> = {
  origin: "validation.originRequired",
  destination: "validation.destinationRequired",
  departure: "validation.departureRequired",
  tz: "validation.tzRequired",
  weight_lb: "validation.weightRequired",
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The message of one field, in the active language; `fallback` (the API's English text) when it cannot be built. */
export function fieldMessage(field: string, data: FieldData | undefined, fallback: string): string {
  if (!data) return fallback;
  const p = data.params;
  switch (data.code) {
    case "required": {
      const key = REQUIRED_KEYS[field];
      return key ? t(key) : fallback;
    }
    case "departure_in_past": {
      const ms = Date.parse(str(p["earliest_utc"]));
      return Number.isNaN(ms) ? fallback : t("validation.departurePast", { when: formatDateTime(ms, str(p["tz"]) || "UTC") });
    }
    case "departure_too_far": {
      const ms = Date.parse(str(p["latest_utc"]));
      return Number.isNaN(ms) ? fallback : t("validation.departureFar", { when: formatDateTime(ms, str(p["tz"]) || "UTC") });
    }
    case "weight_range":
      return t("validation.weight", { max: formatInteger(150000) });
    case "place_not_found":
      return t("api.placeNotFound", { query: str(p["query"]) });
    case "no_road_near":
      return p["coordinates"] === true
        ? t("api.noRoadNearCoordinates", { query: str(p["query"]) })
        : t("api.noRoadNear", { query: str(p["query"]) });
    case "too_many_checkpoints":
      return tooManyCheckpoints(p["interval_mi"], p["allowed"]) ?? fallback;
    default: {
      const key = FIELD_KEYS[data.code];
      return key ? t(key) : fallback;
    }
  }
}

function tooManyCheckpoints(interval: unknown, allowed: unknown): string | null {
  if (typeof interval !== "number" || !Array.isArray(allowed)) return null;
  const options = allowed.filter((n): n is number => typeof n === "number");
  return options.length > 0
    ? t("api.tooManyCheckpoints", { interval, options: options.join(` ${t("api.or")} `) })
    : t("api.tooManyCheckpointsNone", { interval });
}

const SERVICE_KEYS: Readonly<Record<string, MessageKey>> = {
  geocoding: "api.service.geocoding",
  routing: "api.service.routing",
  weather: "api.service.weather",
  stops: "api.service.stops",
};

/** The message of a whole error (not of one field), in the active language. */
export function errorMessage(err: ApiError): string {
  const service = SERVICE_KEYS[err.service ?? ""];
  switch (err.code) {
    case "network":
      return t("api.network");
    case "internal_error":
      return t("api.internal");
    case "not_found":
      return t("api.notFound");
    case "method_not_allowed":
      return t("api.methodNotAllowed");
    case "validation_error":
      return t("api.validation");
    case "location_not_found":
      return t("api.locationNotFound");
    case "same_location":
      return t("api.sameLocation");
    case "route_not_found":
      return t("api.routeNotFound");
    case "route_too_long":
      return t("api.routeTooLong");
    case "too_many_checkpoints": {
      const data = err.fieldsData["interval_mi"];
      return (data && tooManyCheckpoints(data.params["interval_mi"], data.params["allowed"])) || err.message;
    }
    case "beyond_forecast":
      return t("api.beyondForecast");
    case "upstream_error":
      return t("api.upstreamError", { service: service ? t(service) : t("api.service.generic") });
    case "upstream_limited":
      return t("api.upstreamLimited", { service: service ? t(service) : t("api.service.generic") });
    case "upstream_timeout":
      return t("api.upstreamTimeout", { service: service ? t(service) : t("api.service.generic") });
    case "busy":
      return t("api.busy");
    case "fixture_missing":
      return t("api.fixtureMissing");
    default:
      return err.message;
  }
}

/** Field errors of an API error, keyed by field, in the active language. */
export function fieldErrorTexts(err: ApiError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, fallback] of Object.entries(err.fields)) out[field] = fieldMessage(field, err.fieldsData[field], fallback);
  return out;
}

