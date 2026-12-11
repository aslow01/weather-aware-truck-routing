"""Validation of every request field, with all errors returned together."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.errors import ValidationFailed
from planner.validation import parse_trip_request, resolve_departure

NOW = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)  # 08:00 in Denver (MST)


def good(**overrides):
    query = {
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "departure": "2026-12-10T16:00",
        "tz": "America/Denver",
        "weight_lb": "35000",
    }
    query.update(overrides)
    return {k: v for k, v in query.items() if v is not None}


def parse(endpoint="plan", now=NOW, **overrides):
    return parse_trip_request(good(**overrides), now, endpoint)


def fields(endpoint="plan", now=NOW, **overrides) -> dict[str, str]:
    with pytest.raises(ValidationFailed) as info:
        parse(endpoint, now, **overrides)
    assert info.value.status == 400
    assert info.value.message == "Some fields are not valid."
    return info.value.fields


def test_origin_missing():
    assert fields(origin=None)["origin"] == "Enter an origin."


def test_origin_blank():
    assert fields(origin="   ")["origin"] == "Enter an origin."


def test_origin_length():
    assert fields(origin="A")["origin"] == "Enter at least 2 characters."
    assert parse(origin="NY").origin.query == "NY"


def test_origin_code_points():
    assert parse(origin="é" * 200).origin.query == "é" * 200
    assert fields(origin="é" * 201)["origin"] == "Use 200 characters or fewer."
    assert fields(origin="a" * 1001)["origin"] == "Use 200 characters or fewer."


@pytest.mark.parametrize("raw", ["Denver\u0000, CO\u0007", "Denver\u202e, CO"])
def test_control_characters_removed(raw):
    assert parse(origin=raw).origin.query == "Denver, CO"


def test_coordinates():
    for raw in ("39.7392, -104.9903", "39.7392,-104.9903"):
        place = parse(origin=raw).origin
        assert place.coords == (39.7392, -104.9903)
        assert place.label == "39.73920, -104.99030"


def test_coordinates_round_half_up_to_five_decimals():
    assert parse(origin="39.123455, -104.000005").origin.coords == (39.12346, -104.00001)


def test_unicode_minus_is_a_minus():
    assert parse(origin="39.5, \u22121.25").origin.coords == (39.5, -1.25)


@pytest.mark.parametrize("raw", ["90, 0", "-90, -180"])
def test_valid_extremes(raw):
    assert parse(origin=raw).origin.coords is not None


@pytest.mark.parametrize("raw", ["90.00001, 0", "91, 10", "-104.9903, 39.7392"])
def test_latitude(raw):
    assert fields(origin=raw)["origin"] == "Latitude must be between -90 and 90. Use the order lat, lon."


def test_longitude():
    assert fields(origin="0, 180.1")["origin"] == "Longitude must be between -180 and 180."


@pytest.mark.parametrize(
    "raw",
    ["NaN, 5", "inf, 0", "1e1, 2e1", "39,7392, -104,9903", "\uff13\uff19.\uff17, -\uff11\uff10\uff14.\uff19"],
)
def test_not_coordinates(raw):
    assert parse(origin=raw).origin.coords is None


def test_markup_is_accepted_as_text():
    assert parse(origin="<img src=x onerror=alert(1)>").origin.query == "<img src=x onerror=alert(1)>"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("35000", 35000), ("0", 0), ("150000", 150000), ("035000", 35000), (" 35000 ", 35000)],
)
def test_weight_valid(raw, expected):
    assert parse(weight_lb=raw).weight_lb == expected


@pytest.mark.parametrize(
    "raw",
    [
        "-1",
        "150001",
        "35000.5",
        "30_001",
        "\uff13\uff15\uff10\uff10\uff10",
        "1e4",
        "0x10",
        "35,000",
        "99999999999999999999",
        "35.000",
    ],
)
def test_weight_invalid(raw):
    assert fields(weight_lb=raw)["weight_lb"] == "Enter a whole number from 0 to 150,000."


def test_weight_missing():
    assert fields(weight_lb="")["weight_lb"] == "Enter the load weight."
    assert fields(weight_lb=None)["weight_lb"] == "Enter the load weight."


def test_interval():
    assert parse().interval_mi == 25
    assert parse(interval_mi="").interval_mi == 25
    assert [parse(interval_mi=v).interval_mi for v in ("10", "25", "50")] == [10, 25, 50]
    for bad in ("15", "25.0", "\uff12\uff15", "-25"):
        assert fields(interval_mi=bad)["interval_mi"] == "Choose 10, 25 or 50 miles."


def test_interval_ignored_on_heatmap():
    assert parse("heatmap", interval_mi="999").interval_mi == 25


def test_lower_bound():
    assert parse(departure="2026-12-10T07:00").departure_utc == datetime(2026, 12, 10, 14, 0, tzinfo=UTC)
    message = fields(departure="2026-12-10T06:59")["departure"]
    assert message == "Departure is in the past. Choose Thu, Dec 10, 7:00 AM MST or later."


def test_upper_bound():
    assert parse(departure="2026-12-15T08:00").departure_utc == datetime(2026, 12, 15, 15, 0, tzinfo=UTC)
    message = fields(departure="2026-12-15T08:01")["departure"]
    assert message == "Departure can be at most 5 days ahead (Tue, Dec 15, 8:00 AM MST or earlier)."


def test_heatmap_lower_bound_is_three_hours():
    assert parse("heatmap", departure="2026-12-10T05:00").departure_local == "2026-12-10T05:00"
    assert "past" in fields("heatmap", departure="2026-12-10T04:59")["departure"]
    assert "past" in fields("plan", departure="2026-12-10T05:00")["departure"]


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        ("2026-02-30T10:00", "This date or time does not exist."),
        ("2026-12-10T24:00", "This date or time does not exist."),
        ("0000-01-01T00:00", "This date or time does not exist."),
        ("2026-12-10 16:00", "Use the format YYYY-MM-DDTHH:MM."),
        ("2026-12-10T16:00:00", "Use the format YYYY-MM-DDTHH:MM."),
        ("2026-12-10T16:00Z", "Use the format YYYY-MM-DDTHH:MM."),
        ("10/12/2026 16:00", "Use the format YYYY-MM-DDTHH:MM."),
        ("2026-12-10T16:00\n", "Use the format YYYY-MM-DDTHH:MM."),
        ("", "Enter a departure date and time."),
    ],
)
def test_departure_format(raw, message):
    assert fields(departure=raw)["departure"] == message


def test_dst_gap_moves_forward():
    now = datetime(2027, 3, 13, 12, 0, tzinfo=UTC)
    trip = parse(now=now, departure="2027-03-14T02:30")
    assert trip.departure_utc == datetime(2027, 3, 14, 9, 30, tzinfo=UTC)
    assert trip.departure_local == "2027-03-14T03:30"


def test_dst_overlap_takes_first_occurrence():
    now = datetime(2026, 10, 31, 12, 0, tzinfo=UTC)
    assert parse(now=now, departure="2026-11-01T01:30").departure_utc == datetime(
        2026, 11, 1, 7, 30, tzinfo=UTC
    )


@pytest.mark.parametrize("raw", ["america/denver", "Mars/Olympus", "../../etc/passwd", "x" * 65])
def test_invalid_zone(raw):
    assert fields(tz=raw)["tz"] == "Choose a valid time zone."


def test_a_missing_zone_is_not_an_error_the_origin_decides_later():
    for blank in (None, "", "  "):
        trip = parse(tz=blank)
        assert trip.tz is None and trip.departure_utc is None
        assert trip.departure_local == "2026-12-10T16:00"
        assert trip.tz_source == "request"


def test_the_departure_is_still_checked_for_shape_without_a_zone():
    assert fields(tz=None, departure="2026-12-10 16:00")["departure"] == "Use the format YYYY-MM-DDTHH:MM."
    assert fields(tz=None, departure="2026-02-30T10:00")["departure"] == "This date or time does not exist."
    assert fields(tz=None, departure="")["departure"] == "Enter a departure date and time."


def test_etc_zone():
    assert parse(tz="Etc/GMT+5").departure_utc == datetime(2026, 12, 10, 21, 0, tzinfo=UTC)


def test_half_hour_zone():
    now = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    assert parse(now=now, tz="America/St_Johns").departure_utc == datetime(2026, 12, 10, 19, 30, tzinfo=UTC)


def test_no_parameters_lists_four_fields_in_order():
    with pytest.raises(ValidationFailed) as info:
        parse_trip_request({}, NOW, "plan")
    assert list(info.value.fields) == ["origin", "destination", "departure", "weight_lb"]


def test_all_errors_are_reported_together_in_order():
    with pytest.raises(ValidationFailed) as info:
        parse_trip_request(
            good(weight_lb="x", origin="", scenario="x", tz="nope", interval_mi="3"), NOW, "plan"
        )
    assert list(info.value.fields) == ["origin", "tz", "weight_lb", "interval_mi", "scenario"]


def test_last_repeated_value_wins():
    from django.http import QueryDict

    query = QueryDict(
        "origin=Denver&destination=Salt+Lake+City&departure=2026-12-10T16:00&tz=America/Denver"
        "&weight_lb=1&weight_lb=99999"
    )
    assert parse_trip_request(query, NOW, "plan").weight_lb == 99999


def test_unknown_keys_ignored():
    assert parse(foo="bar").origin.query == "Denver, CO"


def test_overflow_dates_do_not_crash():
    assert "5 days ahead" in fields(departure="9999-12-31T23:59")["departure"]
    assert "past" in fields(departure="0001-01-01T00:00", tz="Asia/Tokyo")["departure"]


def test_vs1_scenario():
    assert parse().scenario == "live"
    assert parse(scenario="demo").scenario == "demo"
    assert fields(scenario="x")["scenario"] == "Choose live or demo weather."


def test_departure_error_when_zone_invalid_reports_only_the_zone():
    assert list(fields(tz="nope")) == ["tz"]


# --- the zone of the origin, applied after geocoding -----------------------------------------------


def test_resolve_departure_places_the_time_on_the_origin_clock():
    trip = parse(tz=None)
    resolved = resolve_departure(trip, "America/Denver", "origin", NOW)
    assert resolved.tz == "America/Denver" and resolved.tz_source == "origin"
    assert resolved.departure_utc == datetime(2026, 12, 10, 23, 0, tzinfo=UTC)
    assert resolved.departure_local == "2026-12-10T16:00"
    # The same wall-clock time an hour later in the east is an hour earlier in UTC.
    east = resolve_departure(trip, "America/New_York", "estimated", NOW)
    assert east.departure_utc == datetime(2026, 12, 10, 21, 0, tzinfo=UTC) and east.tz_source == "estimated"


def test_resolve_departure_reports_the_past_and_the_far_future_like_a_request_with_a_zone():
    past = parse(tz=None, departure="2026-12-10T07:00")  # 07:00 Denver is 14:00Z: inside the hour of grace
    assert resolve_departure(past, "America/Denver", "origin", NOW).departure_utc.hour == 14
    late = parse(tz=None, departure="2026-12-10T05:00")
    with pytest.raises(ValidationFailed) as info:
        resolve_departure(late, "America/Denver", "origin", NOW)
    assert list(info.value.fields) == ["departure"] and "past" in info.value.fields["departure"]
    far = parse(tz=None, departure="2026-12-20T05:00")
    with pytest.raises(ValidationFailed) as info:
        resolve_departure(far, "America/Denver", "origin", NOW)
    assert info.value.fields["departure"].code == "departure_too_far"
