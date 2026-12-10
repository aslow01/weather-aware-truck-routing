"""Heatmap lattice and frames."""

import math
import time
from datetime import UTC, datetime

import pytest

from planner.domain import heatmap as hm
from planner.domain.geometry import DEG_MI, haversine_mi, locate, sample_miles
from planner.domain.models import WeatherSeries
from planner.errors import ApiError

D0 = int(datetime(2026, 12, 10, 23, 45, tzinfo=UTC).timestamp())  # 16:45 MST
START = int(datetime(2026, 12, 10, 23, 0, tzinfo=UTC).timestamp())


class Route:
    def __init__(self, coords, cum_mi):
        self.coords, self.cum_mi = tuple(coords), tuple(cum_mi)


def line(lat0, lon0, miles, bearing_lat=0.0, step=5.0):
    """A route of ``miles`` heading east at constant latitude (optionally drifting north)."""
    n = max(int(miles / step), 1)
    dlon = step / (DEG_MI * math.cos(math.radians(lat0)))
    coords = [(lat0 + i * bearing_lat, lon0 + i * dlon) for i in range(n + 1)]
    cum = [0.0]
    for a, b in zip(coords, coords[1:], strict=False):
        cum.append(cum[-1] + haversine_mi(*a, *b))
    return Route(coords, cum)


# --- Spacing and half-width ----------------------------------------------------------


@pytest.mark.parametrize(("lmax", "s"), [(200, 8.0), (520, 13.0), (3000, 50.0), (320, 8.0), (1000, 25.0)])
def test_initial_spacing_is_clamped(lmax, s):
    assert hm.initial_spacing_mi(lmax) == s


def test_half_width_rule():
    assert hm.half_width_mi(8.0) == 16.0
    assert hm.half_width_mi(25.0) == 50.0
    assert hm.half_width_mi(25.1) == 25.1
    assert hm.half_width_mi(50.0) == 50.0


def test_short_trip_keeps_the_minimum_spacing():
    lat = hm.build_lattice([line(40.0, -105.0, 100.0)])
    assert (lat.spacing_mi, lat.half_width_mi) == (8.0, 16.0)
    assert lat.count <= hm.MAX_NODES


# --- Node cap --------------------------------------------------------------


def test_three_disjoint_3000_mile_routes_fit_in_200_nodes():
    routes = [line(30.0, -150.0, 3000.0), line(40.0, -150.0, 3000.0), line(48.0, -150.0, 3000.0)]
    lat = hm.build_lattice(routes)
    assert lat.count <= 200
    assert lat.spacing_mi > 25 and lat.half_width_mi == lat.spacing_mi  # W = s when s > 25


def test_spacing_grows_by_one_point_one_until_it_fits():
    routes = [line(35.0, -110.0, 520.0), line(40.0, -110.0, 520.0), line(45.0, -110.0, 520.0)]
    lat = hm.build_lattice(routes)
    assert lat.count <= 200
    steps = math.log(lat.spacing_mi / hm.initial_spacing_mi(max(r.cum_mi[-1] for r in routes)), 1.1)
    assert steps == pytest.approx(round(steps), abs=1e-6) and round(steps) >= 1


def test_fanned_out_routes_end_within_the_guard():
    routes = [line(25.0 + 7 * k, -110.0, 800.0, bearing_lat=0.02 * (k - 1)) for k in range(3)]
    assert hm.build_lattice(routes).count <= 200


def test_forty_iteration_guard(monkeypatch):
    monkeypatch.setattr(hm, "MAX_NODES", 0)
    with pytest.raises(ApiError) as err:
        hm.build_lattice([line(40.0, -105.0, 100.0)])
    assert err.value.status == 500


def test_every_route_sample_is_inside_the_corridor_of_a_node():
    routes = [line(39.7, -105.0, 380.0, bearing_lat=0.01), line(41.0, -105.0, 420.0)]
    lat = hm.build_lattice(routes)
    w = lat.half_width_mi
    for r in routes:
        for mile in sample_miles(r.cum_mi[-1], lat.spacing_mi / 2):
            p = locate(r.coords, r.cum_mi, mile)[:2]
            nearest = min(haversine_mi(*p, a, b) for a, b in zip(lat.lats, lat.lons, strict=True))
            assert nearest <= w + 0.5  # node centers are rounded to 4 decimals


def test_deterministic_and_sorted_by_i_j():
    routes = [line(39.7, -105.0, 380.0), line(41.0, -105.0, 420.0)]
    a, b = hm.build_lattice(routes), hm.build_lattice(routes)
    assert a == b
    assert list(a.nodes) == sorted(a.nodes)


def test_lattice_coordinates_are_four_decimals_and_cell_json_matches():
    lat = hm.build_lattice([line(39.7, -105.0, 520.0)])
    assert all(round(v, 4) == v for v in (*lat.lats, *lat.lons))
    cell = lat.cell_json()
    assert set(cell) == {"dlat", "dlon", "spacing_mi", "half_width_mi"}
    assert cell["spacing_mi"] == round(lat.spacing_mi, 1)
    assert cell["dlon"] > cell["dlat"]  # a degree of longitude is shorter than one of latitude


# --- Frames --------------------------------------------------


def hourly(wind=0.0, rain=0.0, snow=0.0, hours=60, overrides=None):
    """A series from START with constant values; ``overrides`` maps hour offset -> dict of values."""
    overrides = overrides or {}
    cols = {k: [] for k in ("wind", "gust", "rain", "showers", "snow")}
    for h in range(hours):
        o = overrides.get(h, {})
        cols["wind"].append(o.get("wind", wind))
        cols["gust"].append(o.get("gust", wind))
        cols["rain"].append(o.get("rain", rain))
        cols["showers"].append(o.get("showers", 0.0))
        cols["snow"].append(o.get("snow", snow))
    return WeatherSeries(
        times=tuple(START + h * 3600 for h in range(hours)),
        **{k: tuple(v) for k, v in cols.items()},
    )


def test_frames_start_at_the_departure_hour():
    assert hm.heatmap_start(D0) == START


def test_node_major_layout_and_lengths():
    # node 0: wind 0; node 1: wind 90 km/h (55.9 mph, No Travel) only at slot 5; node 2 calm.
    s0 = hourly()
    s1 = hourly(overrides={5: {"wind": 90.0}, 6: {"wind": 90.0}})  # slot 5 uses records 5 and 6
    s2 = hourly()
    f = hm.pack_frames([s0, s1, s2], START, 0)
    assert (f.count, f.hours) == (3, 49)
    for arr in (f.risk, f.wind_mph, f.rain_in_hr_x1000, f.snow_in_hr_x1000):
        assert len(arr) == 147
    assert f.risk[1 * 49 + 5] == 4 and f.risk[1 * 49 + 4] == 4  # slot 4 reads records 4 and 5 (max)
    assert f.risk[1 * 49 + 3] == 0 and f.risk[0 * 49 + 5] == 0 and f.risk[2 * 49 + 5] == 0
    assert f.wind_mph[1 * 49 + 5] == 55  # 90 km/h = 55.92 mph, truncated


def test_missing_data_is_minus_one_in_all_four_arrays():
    short = hourly(hours=20)  # slots 19..48 are outside the series
    f = hm.pack_frames([short, None], START, 0)
    for arr in (f.risk, f.wind_mph, f.rain_in_hr_x1000, f.snow_in_hr_x1000):
        assert arr[0] == 0 or arr[0] >= 0
        assert arr[19] == -1 and arr[48] == -1  # beyond the series
        assert set(arr[49:]) == {-1}  # a node without a series
    assert f.risk[18] == 0  # the last usable slot uses record 19


def test_w3_gap_with_nothing_to_fill_is_minus_one_not_an_error():
    s = hourly(overrides={h: {"rain": None, "showers": None} for h in range(0, 60)})
    f = hm.pack_frames([s], START, 0)
    assert set(f.risk) == {-1}


def test_load_changes_the_risk_of_a_50_mph_node():
    s = hourly(overrides={3: {"wind": 80.5}, 4: {"wind": 80.5}})  # 50.02 mph
    at_30k = hm.pack_frames([s], START, 30_000)
    over = hm.pack_frames([s], START, 30_001)
    assert at_30k.risk[3] == 3 and over.risk[3] == 4


def test_and_tc914_x1000_arrays_at_the_strict_bounds():
    s = hourly(overrides={
        1: {"rain": 6.35, "snow": 3.048},  # slot 0 reads the 1:00 record: 0.25 in/hr, 1.2 in/hr
        3: {"rain": 25.5, "snow": 7.63},  # 1.0039, 3.0039
        4: {"rain": 25.4, "snow": 7.62},  # 1.0000, 3.0000
    })  # fmt: skip
    f = hm.pack_frames([s], START, 0)
    assert (f.rain_in_hr_x1000[0], f.snow_in_hr_x1000[0]) == (250, 1200)
    assert (f.rain_in_hr_x1000[2], f.snow_in_hr_x1000[2], f.risk[2]) == (1003, 3003, 4)
    assert (f.rain_in_hr_x1000[3], f.snow_in_hr_x1000[3], f.risk[3]) == (1000, 3000, 3)


def test_always_49_frames():
    s = hourly(hours=200)
    assert hm.pack_frames([s], START, 0).hours == 49
    assert len(hm.pack_frames([s], START, 0).risk) == 49


def test_a_frame_equals_the_checkpoint_slot_rule():
    from planner.domain.weather_time import classify_slot, conditions_for_slot

    s = hourly(overrides={7: {"wind": 70.0, "rain": 5.0, "snow": 1.0}, 8: {"wind": 60.0, "rain": 2.0}})
    f = hm.pack_frames([s], START, 41_000)
    for h in range(10):
        c = classify_slot(conditions_for_slot(s, START + h * 3600 + 1234), 41_000)
        assert f.risk[h] == c.score and f.wind_mph[h] == c.wind_mph


def test_frames_for_a_full_lattice_are_fast_enough():
    s = hourly(hours=60, overrides={h: {"wind": 30.0 + h % 40, "rain": (h % 7) * 1.5} for h in range(60)})
    began = time.perf_counter()
    f = hm.pack_frames([s] * 200, START, 35_000)
    assert len(f.risk) == 9800
    assert time.perf_counter() - began < 3.0
