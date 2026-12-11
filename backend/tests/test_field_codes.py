"""Every field error carries a `code` and `params` next to its English text (`fields_data`), so the front end
can translate it. The text and the top-level error codes do not change."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.errors import (
    LocationNotFound,
    NoRoadNear,
    SameLocation,
    TooManyCheckpoints,
    ValidationFailed,
)
from planner.validation import parse_trip_request

NOW = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
GOOD = {
    "origin": "Denver, CO",
    "destination": "Salt Lake City, UT",
    "departure": "2026-12-10T09:00",
    "tz": "America/Denver",
    "weight_lb": "35000",
}


def failure(**changes) -> dict:
    query = {**GOOD, **changes}
    query = {k: v for k, v in query.items() if v is not None}
    with pytest.raises(ValidationFailed) as caught:
        parse_trip_request(query, NOW, "plan")
    return caught.value.to_json()["error"]


def data_of(error: dict, field: str) -> dict:
    return error["fields_data"][field]


def test_required_fields():
    error = failure(origin=None, destination="", tz=None, weight_lb=None, departure=None)
    assert "tz" not in error["fields"]  # optional since the zone comes from the origin
    for name in ("origin", "destination", "weight_lb", "departure"):
        assert data_of(error, name) == {"code": "required", "params": {}}
    assert error["fields"]["origin"] == "Enter an origin."  # the text is unchanged


def test_place_errors():
    assert data_of(failure(origin="x" * 201), "origin") == {"code": "too_long", "params": {"max": 200}}
    assert data_of(failure(origin="a"), "origin") == {"code": "too_short", "params": {"min": 2}}
    assert data_of(failure(origin="95.0, 10.0"), "origin")["code"] == "latitude_range"
    assert data_of(failure(origin="45.0, 190.0"), "origin")["code"] == "longitude_range"


def test_departure_errors_carry_the_limit_as_utc():
    past = data_of(failure(departure="2026-12-10T05:00"), "departure")
    assert past["code"] == "departure_in_past"
    assert past["params"] == {"earliest_utc": "2026-12-10T14:00:00Z", "tz": "America/Denver"}
    far = data_of(failure(departure="2026-12-20T09:00"), "departure")
    assert far["code"] == "departure_too_far"
    assert far["params"] == {"latest_utc": "2026-12-15T15:00:00Z", "tz": "America/Denver", "max_days": 5}
    assert data_of(failure(departure="soon"), "departure")["code"] == "bad_format"
    assert data_of(failure(departure="2026-02-30T09:00"), "departure")["code"] == "nonexistent_datetime"


def test_other_fields():
    assert data_of(failure(weight_lb="200000"), "weight_lb") == {
        "code": "weight_range",
        "params": {"min": 0, "max": 150000},
    }
    assert data_of(failure(tz="Mars/Base"), "tz")["code"] == "invalid_time_zone"
    assert data_of(failure(interval_mi="7"), "interval_mi") == {
        "code": "interval_choice",
        "params": {"allowed": [10, 25, 50]},
    }
    assert data_of(failure(scenario="rain"), "scenario")["code"] == "scenario_choice"


def test_every_failing_field_has_its_data():
    error = failure(origin="", weight_lb="x", tz="Mars/Base")
    assert set(error["fields"]) == set(error["fields_data"])


def test_location_not_found_variants():
    error = LocationNotFound({"origin": "Atlantis"}).to_json()["error"]
    assert error["code"] == "location_not_found"
    assert error["fields_data"]["origin"] == {"code": "place_not_found", "params": {"query": "Atlantis"}}
    road = NoRoadNear({"destination": ("1.0, 2.0", True)}).to_json()["error"]
    assert road["code"] == "location_not_found"
    assert road["fields_data"]["destination"] == {
        "code": "no_road_near",
        "params": {"query": "1.0, 2.0", "coordinates": True},
    }


def test_same_location_and_checkpoint_budget():
    same = SameLocation().to_json()["error"]
    assert (
        same["fields_data"]["origin"]
        == same["fields_data"]["destination"]
        == {
            "code": "same_location",
            "params": {},
        }
    )
    many = TooManyCheckpoints(10, [25, 50]).to_json()["error"]
    assert many["fields_data"]["interval_mi"] == {
        "code": "too_many_checkpoints",
        "params": {"interval_mi": 10, "allowed": [25, 50]},
    }
    assert many["fields"]["interval_mi"].startswith("Checkpoints every 10 miles")


def test_errors_without_fields_have_no_fields_data():
    from planner.errors import BeyondForecast, UpstreamError

    assert "fields_data" not in BeyondForecast().to_json()["error"]
    assert UpstreamError("weather").to_json()["error"] == {
        "code": "upstream_error",
        "message": "The weather service is not available right now. Please try again later.",
        "service": "weather",
    }
