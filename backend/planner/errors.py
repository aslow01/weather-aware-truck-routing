"""API error hierarchy and the single JSON error shape. No Django imports."""

from __future__ import annotations

from typing import Any


class ApiError(Exception):
    status = 500
    code = "internal_error"
    default_message = "Something went wrong on our side."

    def __init__(
        self, message: str | None = None, *, fields: dict[str, str] | None = None, service: str | None = None
    ) -> None:
        self.message = message or self.default_message
        self.fields = fields
        self.service = service
        super().__init__(self.message)

    def to_json(self) -> dict[str, Any]:
        body: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.fields:
            body["fields"] = self.fields
        if self.service:
            body["service"] = self.service
        return {"error": body}


class ValidationFailed(ApiError):
    status = 400
    code = "validation_error"
    default_message = "Some fields are not valid."


class MethodNotAllowed(ApiError):
    status = 405
    code = "method_not_allowed"
    default_message = "Only GET is allowed."


class NotFound(ApiError):
    status = 404
    code = "not_found"
    default_message = "Not found."


class LocationNotFound(ApiError):
    status = 422
    code = "location_not_found"
    default_message = "We could not find one or more places."

    def __init__(self, missing: dict[str, str]) -> None:
        """`missing` maps a field name to the text the user typed."""
        fields = {
            name: f'We could not find "{query}". Try "City, ST" or "lat, lon".'
            for name, query in missing.items()
        }
        message = next(iter(fields.values())) if len(fields) == 1 else self.default_message
        super().__init__(message, fields=fields)


class NoRoadNear(ApiError):
    """The router snapped a point farther than 5 miles from a road (code location_not_found)."""

    status = 422
    code = "location_not_found"

    def __init__(self, missing: dict[str, tuple[str, bool]]) -> None:
        """`missing` maps a field to (query text, input was coordinates)."""
        fields = {}
        for name, (query, was_coordinates) in missing.items():
            text = f'There is no road within 5 miles of "{query}".'
            fields[name] = text + (" Check the order: lat, lon." if was_coordinates else "")
        message = (
            next(iter(fields.values())) if len(fields) == 1 else "There is no road near one or more places."
        )
        super().__init__(message, fields=fields)


class SameLocation(ApiError):
    status = 422
    code = "same_location"
    default_message = "Origin and destination are the same place."

    def __init__(self) -> None:
        super().__init__(
            self.default_message,
            fields={"origin": self.default_message, "destination": self.default_message},
        )


class RouteNotFound(ApiError):
    status = 422
    code = "route_not_found"
    default_message = "No road route connects these places."


class RouteTooLong(ApiError):
    status = 422
    code = "route_too_long"
    default_message = "This trip is longer than 3,000 miles. Please choose a shorter trip."


class TooManyCheckpoints(ApiError):
    status = 422
    code = "too_many_checkpoints"

    def __init__(self, interval_mi: int, allowed: list[int]) -> None:
        if allowed:
            options = " or ".join(str(v) for v in allowed)
            message = (
                f"Checkpoints every {interval_mi} miles are too many for this trip. Choose {options} miles."
            )
        else:
            message = (
                f"Checkpoints every {interval_mi} miles are too many for this trip. Choose a shorter trip."
            )
        super().__init__(message, fields={"interval_mi": message})


class BeyondForecast(ApiError):
    status = 422
    code = "beyond_forecast"
    default_message = "The weather forecast does not reach the end of this trip. Choose an earlier departure."


class UpstreamError(ApiError):
    status = 502
    code = "upstream_error"

    def __init__(self, service: str) -> None:
        super().__init__(
            f"The {service} service is not available right now. Please try again later.", service=service
        )


class UpstreamTimeout(ApiError):
    status = 504
    code = "upstream_timeout"

    def __init__(self, service: str) -> None:
        super().__init__(f"The {service} service took too long. Please try again.", service=service)


class FixtureMissing(ApiError):
    status = 503
    code = "fixture_missing"
    default_message = (
        "Demo mode only has recorded trips: Denver, CO → Salt Lake City, UT "
        "and Chicago, IL → Minneapolis, MN."
    )
