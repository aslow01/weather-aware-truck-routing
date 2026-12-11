import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import "../i18n/testLocales";
import { withLocale } from "../i18n/locale";
import { errorMessage, fieldErrorTexts, fieldMessage } from "./apiText";

const err = (code: ApiError["code"], extra: Partial<{ fields: Record<string, string>; data: Record<string, { code: string; params: Record<string, unknown> }>; service: string }> = {}) =>
  new ApiError(code, "ENGLISH FROM THE API", 422, extra.fields ?? {}, extra.service, extra.data ?? {});

describe("errorMessage", () => {
  it("writes each code in English like the server did", () => {
    expect(errorMessage(err("route_not_found"))).toBe("No road route connects these places.");
    expect(errorMessage(err("route_too_long"))).toBe("This trip is longer than 3,000 miles. Please choose a shorter trip.");
    expect(errorMessage(err("beyond_forecast"))).toBe("The weather forecast does not reach the end of this trip. Choose an earlier departure.");
    expect(errorMessage(err("internal_error"))).toBe("Something went wrong on our side.");
    expect(errorMessage(err("network"))).toBe("Cannot reach the server. Check your connection and try again.");
    expect(errorMessage(err("upstream_error", { service: "weather" }))).toBe("The weather service is not available right now. Please try again later.");
    expect(errorMessage(err("upstream_timeout", { service: "geocoding" }))).toBe("The geocoding service took too long. Please try again.");
    expect(errorMessage(err("fixture_missing"))).toContain("Demo mode only has recorded trips");
    expect(errorMessage(err("busy"))).toBe("The server is busy planning other trips. Please try again in a few seconds.");
  });

  it("writes them in the other languages", () => {
    withLocale("es", () => expect(errorMessage(err("route_not_found"))).toBe("Ninguna ruta por carretera conecta estos lugares."));
    withLocale("fr", () => expect(errorMessage(err("upstream_error", { service: "routing" }))).toBe("Le service d’itinéraires n’est pas disponible pour le moment. Veuillez réessayer plus tard."));
    withLocale("pt", () => expect(errorMessage(err("upstream_timeout", { service: "weather" }))).toBe("O serviço de clima demorou demais. Tente novamente."));
  });

  it("says the planner is busy in every language, without naming a service", () => {
    expect(errorMessage(err("busy"))).toBe("The server is busy planning other trips. Please try again in a few seconds.");
    withLocale("es", () => expect(errorMessage(err("busy"))).toBe("El servidor está ocupado planificando otros viajes. Inténtalo de nuevo en unos segundos."));
    withLocale("fr", () => expect(errorMessage(err("busy"))).toBe("Le serveur est occupé à planifier d'autres trajets. Veuillez réessayer dans quelques secondes."));
    withLocale("pt", () => expect(errorMessage(err("busy"))).toBe("O servidor está ocupado planejando outras viagens. Tente novamente em alguns segundos."));
  });

  it("shows the API's own text for a code it does not know", () => {
    expect(errorMessage(err("brand_new" as never))).toBe("ENGLISH FROM THE API");
  });

  it("too many checkpoints names the intervals that fit", () => {
    const e = err("too_many_checkpoints", { data: { interval_mi: { code: "too_many_checkpoints", params: { interval_mi: 10, allowed: [25, 50] } } } });
    expect(errorMessage(e)).toBe("Checkpoints every 10 miles are too many for this trip. Choose 25 or 50 miles.");
    withLocale("pt", () => expect(errorMessage(e)).toContain("25 ou 50 milhas"));
  });
});

describe("fieldMessage", () => {
  it("translates a required field by its name", () => {
    expect(fieldMessage("origin", { code: "required", params: {} }, "x")).toBe("Enter an origin.");
    withLocale("es", () => expect(fieldMessage("weight_lb", { code: "required", params: {} }, "x")).toBe("Ingresa el peso de la carga."));
  });

  it("builds the place messages from the query", () => {
    expect(fieldMessage("origin", { code: "place_not_found", params: { query: "Atlantis" } }, "x")).toBe('We could not find "Atlantis". Try "City, ST" or "lat, lon".');
    expect(fieldMessage("origin", { code: "no_road_near", params: { query: "1, 2", coordinates: true } }, "x")).toBe(
      'There is no road within 5 miles of "1, 2". Check the order: lat, lon.',
    );
    withLocale("fr", () => expect(fieldMessage("origin", { code: "place_not_found", params: { query: "Atlantis" } }, "x")).toContain("«\u00A0Atlantis\u00A0»"));
  });

  it("writes the departure window in the trip's zone and language", () => {
    const data = { code: "departure_in_past", params: { earliest_utc: "2026-12-10T14:00:00Z", tz: "America/Denver" } };
    expect(fieldMessage("departure", data, "x")).toBe("Departure is in the past. Choose Thu, Dec 10, 7:00 AM MST or later.");
    withLocale("es", () => expect(fieldMessage("departure", data, "x")).toContain("07:00"));
  });

  it("falls back to the API text for an unknown code or no data", () => {
    expect(fieldMessage("origin", { code: "future_code", params: {} }, "API text")).toBe("API text");
    expect(fieldMessage("origin", undefined, "API text")).toBe("API text");
  });

  it("fieldErrorTexts maps every field of an error", () => {
    const e = err("validation_error", {
      fields: { origin: "API origin", weight_lb: "API weight" },
      data: { origin: { code: "required", params: {} } },
    });
    expect(fieldErrorTexts(e)).toEqual({ origin: "Enter an origin.", weight_lb: "API weight" });
  });
});
