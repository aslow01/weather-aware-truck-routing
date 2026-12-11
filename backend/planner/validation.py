"""Query parameters -> frozen dataclasses, with every field error returned together."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache
from typing import Any, Literal
from zoneinfo import ZoneInfo, available_timezones

from .errors import FieldMessage, ValidationFailed

Endpoint = Literal["plan", "heatmap"]

INTERVALS_MI = (10, 25, 50)
DEFAULT_INTERVAL_MI = 25
WEIGHT_MAX_LB = 150_000
MAX_DAYS_AHEAD = 5
PLAN_LOWER_HOURS = 1
HEATMAP_LOWER_HOURS = 3

_COORDINATES = re.compile(
    r"^([+-]?[0-9]{1,3}(?:\.[0-9]{1,10})?)\s*,\s*([+-]?[0-9]{1,3}(?:\.[0-9]{1,10})?)$", re.ASCII
)
_DEPARTURE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$")
_WEIGHT = re.compile(r"^[0-9]{1,6}$")
_WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
_TOO_LONG = FieldMessage("too_long", "Use 200 characters or fewer.", max=200)
_FIELD_ORDER = ("origin", "destination", "departure", "tz", "weight_lb", "interval_mi", "scenario")


@dataclass(frozen=True)
class LocationInput:
    """A cleaned place text; `coords` is (lat, lon) when the text was a coordinate pair."""

    query: str
    coords: tuple[float, float] | None = None

    @property
    def label(self) -> str:
        assert self.coords is not None
        return f"{self.coords[0]:.5f}, {self.coords[1]:.5f}"


@dataclass(frozen=True)
class TripRequest:
    """A validated request. Without `tz` the departure time cannot be placed on the clock yet: `tz` and
    `departure_utc` stay None until the service knows the origin's zone and calls `resolve_departure`."""

    origin: LocationInput
    destination: LocationInput
    departure_local: str  # "YYYY-MM-DDTHH:MM" in `tz`, normalized (DST gaps moved forward)
    tz: str | None
    departure_utc: datetime | None
    weight_lb: int
    interval_mi: int
    scenario: Literal["live", "demo"]
    endpoint: Endpoint
    tz_source: Literal["request", "origin", "estimated"] = "request"


@lru_cache(maxsize=1)
def _time_zones() -> frozenset[str]:
    return frozenset(available_timezones())


def clean_text(raw: str) -> str:
    """Steps 2-5 of the text cleaning rule (the length checks happen in the caller)."""
    text = unicodedata.normalize("NFC", raw).replace("\u2212", "-")
    text = "".join(ch for ch in text if unicodedata.category(ch) not in ("Cc", "Cf"))
    return " ".join(text.split())


def format_local(moment: datetime) -> str:
    """`Thu, Dec 10, 7:00 AM MST`, built from fields: no locale, no platform-specific strftime flags."""
    hour12 = moment.hour % 12 or 12
    suffix = "AM" if moment.hour < 12 else "PM"
    return (
        f"{_WEEKDAYS[moment.weekday()]}, {_MONTHS[moment.month - 1]} {moment.day}, "
        f"{hour12}:{moment.minute:02d} {suffix} {moment.tzname()}"
    )


def departure_bounds(now_utc: datetime, endpoint: Endpoint) -> tuple[datetime, datetime]:
    hours = HEATMAP_LOWER_HOURS if endpoint == "heatmap" else PLAN_LOWER_HOURS
    return now_utc - timedelta(hours=hours), now_utc + timedelta(days=MAX_DAYS_AHEAD)


def _present(value: Any) -> str | None:
    return value if isinstance(value, str) else None


def _parse_place(raw: str | None, missing_message: str) -> tuple[LocationInput | None, str | None]:
    if raw is None:
        return None, missing_message
    if len(raw) > 1000:
        return None, _TOO_LONG
    text = clean_text(raw)
    if not text:
        return None, missing_message
    if len(text) > 200:
        return None, _TOO_LONG
    match = _COORDINATES.match(text)
    if match:
        lat, lon = Decimal(match.group(1)), Decimal(match.group(2))
        if abs(lat) > 90:
            return None, FieldMessage(
                "latitude_range", "Latitude must be between -90 and 90. Use the order lat, lon."
            )
        if abs(lon) > 180:
            return None, FieldMessage("longitude_range", "Longitude must be between -180 and 180.")
        quant = Decimal("0.00001")
        return LocationInput(
            text, (float(lat.quantize(quant, ROUND_HALF_UP)), float(lon.quantize(quant, ROUND_HALF_UP)))
        ), None
    if len(text) < 2:
        return None, FieldMessage("too_short", "Enter at least 2 characters.", min=2)
    return LocationInput(text), None


def _parse_departure(raw: str | None, zone: ZoneInfo | None, now_utc: datetime, endpoint: Endpoint):
    if raw is None or not raw.strip():
        return None, FieldMessage("required", "Enter a departure date and time.")
    if not _DEPARTURE.fullmatch(raw):
        return None, FieldMessage("bad_format", "Use the format YYYY-MM-DDTHH:MM.")
    try:
        naive = datetime(int(raw[0:4]), int(raw[5:7]), int(raw[8:10]), int(raw[11:13]), int(raw[14:16]))
    except ValueError:
        return None, FieldMessage("nonexistent_datetime", "This date or time does not exist.")
    if zone is None:
        return None, None  # no zone yet (or an invalid one, reported on `tz`): the date itself is fine
    lower, upper = departure_bounds(now_utc, endpoint)
    try:
        departure_utc = naive.replace(tzinfo=zone, fold=0).astimezone(UTC)
    except OverflowError:
        if naive.year <= 1:
            return None, _past_message(lower, zone)
        return None, _ahead_message(upper, zone)
    if departure_utc < lower:
        return None, _past_message(lower, zone)
    if departure_utc > upper:
        return None, _ahead_message(upper, zone)
    return departure_utc, None


def _past_message(lower: datetime, zone: ZoneInfo) -> str:
    rounded = lower.replace(second=0, microsecond=0)
    if rounded < lower:
        rounded += timedelta(minutes=1)
    return FieldMessage(
        "departure_in_past",
        f"Departure is in the past. Choose {format_local(rounded.astimezone(zone))} or later.",
        earliest_utc=rounded.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        tz=zone.key,
    )


def _ahead_message(upper: datetime, zone: ZoneInfo) -> str:
    rounded = upper.replace(second=0, microsecond=0)
    return FieldMessage(
        "departure_too_far",
        f"Departure can be at most 5 days ahead ({format_local(rounded.astimezone(zone))} or earlier).",
        latest_utc=rounded.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        tz=zone.key,
        max_days=MAX_DAYS_AHEAD,
    )


def parse_trip_request(query: Any, now_utc: datetime, endpoint: Endpoint) -> TripRequest:
    """Validate a query mapping. Raises `ValidationFailed` with every field error, in a fixed order."""
    errors: dict[str, str] = {}

    origin, errors_o = _parse_place(
        _present(query.get("origin")), FieldMessage("required", "Enter an origin.")
    )
    destination, errors_d = _parse_place(
        _present(query.get("destination")), FieldMessage("required", "Enter a destination.")
    )
    if errors_o:
        errors["origin"] = errors_o
    if errors_d:
        errors["destination"] = errors_d

    # `tz` is optional: without it the departure is read in the zone of the origin, which the service finds
    # in the forecast data once the origin is geocoded (`resolve_departure`).
    tz_raw = _present(query.get("tz"))
    zone: ZoneInfo | None = None
    if tz_raw is not None and tz_raw.strip():
        if len(tz_raw) > 64 or tz_raw not in _time_zones():
            errors["tz"] = FieldMessage("invalid_time_zone", "Choose a valid time zone.")
        else:
            zone = ZoneInfo(tz_raw)
    else:
        tz_raw = None

    departure_utc, departure_error = _parse_departure(
        _present(query.get("departure")), zone, now_utc, endpoint
    )
    if departure_error:
        errors["departure"] = departure_error

    weight_raw = _present(query.get("weight_lb"))
    weight_lb = 0
    if weight_raw is None or not weight_raw.strip():
        errors["weight_lb"] = FieldMessage("required", "Enter the load weight.")
    else:
        text = weight_raw.strip()
        if not _WEIGHT.fullmatch(text) or int(text) > WEIGHT_MAX_LB:
            errors["weight_lb"] = FieldMessage(
                "weight_range", "Enter a whole number from 0 to 150,000.", min=0, max=WEIGHT_MAX_LB
            )
        else:
            weight_lb = int(text)

    interval_mi = DEFAULT_INTERVAL_MI
    if endpoint == "plan":
        interval_raw = _present(query.get("interval_mi"))
        if interval_raw is not None and interval_raw.strip():
            if interval_raw in ("10", "25", "50"):
                interval_mi = int(interval_raw)
            else:
                errors["interval_mi"] = FieldMessage(
                    "interval_choice", "Choose 10, 25 or 50 miles.", allowed=list(INTERVALS_MI)
                )

    scenario_raw = _present(query.get("scenario"))
    scenario = "live"
    if scenario_raw is not None and scenario_raw != "":
        if scenario_raw in ("live", "demo"):
            scenario = scenario_raw
        else:
            errors["scenario"] = FieldMessage(
                "scenario_choice", "Choose live or demo weather.", allowed=["live", "demo"]
            )

    if errors:
        ordered = {name: errors[name] for name in _FIELD_ORDER if name in errors}
        raise ValidationFailed(fields=ordered)

    assert origin and destination  # narrowed by the empty `errors`
    if zone is not None:
        assert departure_utc is not None
        departure_local = departure_utc.astimezone(zone).strftime("%Y-%m-%dT%H:%M")
    else:
        departure_local = (_present(query.get("departure")) or "").strip()  # checked above: well formed
    return TripRequest(
        origin=origin,
        destination=destination,
        departure_local=departure_local,
        tz=tz_raw,
        departure_utc=departure_utc,
        weight_lb=weight_lb,
        interval_mi=interval_mi,
        scenario=scenario,  # type: ignore[arg-type]
        endpoint=endpoint,
    )


def resolve_departure(
    trip: TripRequest, tz: str, source: Literal["request", "origin", "estimated"], now_utc: datetime
) -> TripRequest:
    """The trip with its departure placed on the clock of `tz` (the origin's zone when none was asked for).

    Raises `ValidationFailed` on `departure` when the time is in the past or too far ahead in that zone,
    with the same messages as when the zone comes with the request.
    """
    zone = ZoneInfo(tz)
    departure_utc, error = _parse_departure(trip.departure_local, zone, now_utc, trip.endpoint)
    if error:
        raise ValidationFailed(fields={"departure": error})
    assert departure_utc is not None
    return replace(
        trip,
        tz=tz,
        departure_utc=departure_utc,
        departure_local=departure_utc.astimezone(zone).strftime("%Y-%m-%dT%H:%M"),
        tz_source=source,
    )


# --- /api/stops -------------------------------------------------------------------------------------

STOPS_RADIUS_DEFAULT_MI = 10
STOPS_RADIUS_MAX_MI = 25
STOPS_LIMIT_DEFAULT = 12
STOPS_LIMIT_MAX = 25
STOPS_NEEDS = ("any", "rest", "fuel")
_DECIMAL = re.compile(r"^[+-]?[0-9]{1,3}(?:\.[0-9]{1,10})?$", re.ASCII)
_COUNT = re.compile(r"^[0-9]{1,3}$", re.ASCII)


@dataclass(frozen=True)
class StopsRequest:
    lat: float
    lon: float
    radius_mi: int
    limit: int
    need: str


def _parse_degrees(raw: str | None, name: str, bound: int) -> tuple[float | None, str | None]:
    label = "Latitude" if name == "lat" else "Longitude"
    if raw is None or not raw.strip():
        return None, FieldMessage("required", f"Enter a {label.lower()}.")
    text = raw.strip().replace("\u2212", "-")
    if not _DECIMAL.fullmatch(text):
        return None, FieldMessage("not_a_number", f"{label} must be a decimal number such as 39.7392.")
    value = Decimal(text)
    if abs(value) > bound:
        return None, FieldMessage(
            f"{'latitude' if name == 'lat' else 'longitude'}_range",
            f"{label} must be between -{bound} and {bound}.",
        )
    return float(value.quantize(Decimal("0.00001"), ROUND_HALF_UP)), None


def _parse_count(raw: str | None, default: int, high: int, message: str) -> tuple[int, str | None]:
    if raw is None or not raw.strip():
        return default, None
    text = raw.strip()
    if not _COUNT.fullmatch(text) or not 1 <= int(text) <= high:
        return default, FieldMessage("count_range", message, min=1, max=high)
    return int(text), None


def parse_stops_request(query: Any) -> StopsRequest:
    """Validate the `/api/stops` query. Raises `ValidationFailed` with every field error, in a fixed order."""
    errors: dict[str, str] = {}
    lat, error = _parse_degrees(_present(query.get("lat")), "lat", 90)
    if error:
        errors["lat"] = error
    lon, error = _parse_degrees(_present(query.get("lon")), "lon", 180)
    if error:
        errors["lon"] = error
    radius, error = _parse_count(
        _present(query.get("radius_mi")),
        STOPS_RADIUS_DEFAULT_MI,
        STOPS_RADIUS_MAX_MI,
        f"Choose a whole number of miles from 1 to {STOPS_RADIUS_MAX_MI}.",
    )
    if error:
        errors["radius_mi"] = error
    limit, error = _parse_count(
        _present(query.get("limit")),
        STOPS_LIMIT_DEFAULT,
        STOPS_LIMIT_MAX,
        f"Choose a whole number of places from 1 to {STOPS_LIMIT_MAX}.",
    )
    if error:
        errors["limit"] = error
    need = _present(query.get("need")) or "any"
    if need not in STOPS_NEEDS:
        errors["need"] = FieldMessage("need_choice", "Choose any, rest or fuel.", allowed=list(STOPS_NEEDS))
    if errors:
        order = ("lat", "lon", "radius_mi", "limit", "need")
        raise ValidationFailed(fields={name: errors[name] for name in order if name in errors})
    assert lat is not None and lon is not None
    return StopsRequest(lat=lat, lon=lon, radius_mi=radius, limit=limit, need=need)
