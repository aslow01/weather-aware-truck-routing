import math

import pytest

from planner.domain import geometry as g


def test_haversine_denver_to_salt_lake_city():
    miles = g.haversine_mi(39.73924, -104.98486, 40.76078, -111.89105)
    assert 365 < miles < 378


def test_haversine_zero():
    assert g.haversine_mi(10, 10, 10, 10) == 0


def test_interpolate():
    assert g.interpolate((0, 0), (10, 20), 0.5) == (5, 10)
    assert g.interpolate((0, 0), (10, 20), 0) == (0, 0)
    assert g.interpolate((0, 0), (10, 20), 1) == (10, 20)


def test_bearing_cardinals():
    assert round(g.bearing_deg(0, 0, 1, 0)) == 0
    assert round(g.bearing_deg(0, 0, 0, 1)) == 90
    assert round(g.bearing_deg(0, 0, -1, 0)) == 180
    assert round(g.bearing_deg(0, 0, 0, -1)) == 270


def test_destination_point_round_trip():
    lat, lon = g.destination_point(40.0, -105.0, 73.0, 50.0)
    assert math.isclose(g.haversine_mi(40.0, -105.0, lat, lon), 50.0, rel_tol=1e-6)
    assert abs(g.bearing_deg(40.0, -105.0, lat, lon) - 73.0) < 0.5


def test_polyline_google_reference_example():
    points = [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]
    encoded = g.encode_polyline(points)
    assert encoded == "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
    decoded = g.decode_polyline(encoded)
    assert all(
        abs(a - b) < 1e-5 for p, q in zip(points, decoded, strict=True) for a, b in zip(p, q, strict=True)
    )


# A straight line along the equator: 1 degree of longitude is about 69.17 miles.
COORDS = ((0.0, 0.0), (0.0, 1.0), (0.0, 2.0))
CUM = (0.0, 69.0, 138.0)


def test_locate_at_start_middle_and_end():
    assert g.locate(COORDS, CUM, 0.0) == (0.0, 0.0, 0, 0.0)
    lat, lon, j, f = g.locate(COORDS, CUM, 34.5)
    assert (lat, lon, j, f) == (0.0, 0.5, 0, 0.5)
    lat, lon, j, f = g.locate(COORDS, CUM, 138.0)
    assert (lat, lon, j, f) == (0.0, 2.0, 1, 1.0)


def test_locate_skips_zero_length_segments():
    coords = ((0.0, 0.0), (0.0, 1.0), (0.0, 1.0), (0.0, 2.0))
    cum = (0.0, 10.0, 10.0, 20.0)
    lat, lon, j, f = g.locate(coords, cum, 10.0)
    assert (lat, lon) == (0.0, 1.0)
    assert j == 2 and f == 0.0
    lat, lon, _, _ = g.locate(coords, cum, 15.0)
    assert lon == 1.5


def test_sample_miles_steps():
    assert g.sample_miles(10.0, 2.5) == [0.0, 2.5, 5.0, 7.5, 10.0]
    assert g.sample_miles(10.0, 4.0) == [0.0, 4.0, 8.0, 10.0]


def straight(lat_offset=0.0, n=60, step=0.05):
    """A west-east polyline ~ (n-1)*step*69.17 miles long."""
    coords = tuple((lat_offset, i * step) for i in range(n))
    cum = [0.0]
    for a, b in zip(coords, coords[1:], strict=False):
        cum.append(cum[-1] + g.haversine_mi(*a, *b))
    return coords, tuple(cum)


def test_shared_fraction_identical_and_disjoint():
    a = straight()
    b = straight(lat_offset=2.0)
    cells_a = g.corridor_cells(*a)
    assert g.shared_fraction(*a, cells_a) == 1.0
    assert g.shared_fraction(*b, cells_a) == 0.0


def test_shared_fraction_nearby_parallel_counts_as_shared():
    a = straight()
    near = straight(lat_offset=0.01)
    assert g.shared_fraction(*near, g.corridor_cells(*a)) > 0.9


def test_revisit_fraction_detects_spur():
    out = [(0.0, i * 0.05) for i in range(60)]
    back = [(0.0, (59 - i) * 0.05) for i in range(1, 60)]
    coords = tuple(out + back)
    cum = [0.0]
    for a, b in zip(coords, coords[1:], strict=False):
        cum.append(cum[-1] + g.haversine_mi(*a, *b))
    assert g.revisit_fraction(coords, tuple(cum)) > 0.3
    clean = straight()
    assert g.revisit_fraction(*clean) == 0.0


# --- Polyline, detour waypoints and neighbor search -----------------------------------------------


def test_haversine_reference():
    assert abs(g.haversine_mi(39.7392, -104.9903, 40.7608, -111.8910) - 371) < 1


def test_interpolation_on_a_ten_mile_segment():
    a, b = (40.0, -105.0), g.destination_point(40.0, -105.0, 90.0, 10.0)
    coords, cum = (a, b), (0.0, 10.0)
    for d, f in [(0.0, 0.0), (5.0, 0.5), (10.0, 1.0)]:
        lat, lon, _, frac = g.locate(coords, cum, d)
        elat, elon = g.interpolate(a, b, f)
        assert frac == f and abs(lat - elat) < 1e-6 and abs(lon - elon) < 1e-6


def test_zero_length_segment_has_no_division_by_zero():
    coords = ((0.0, 0.0), (0.0, 0.0), (0.0, 1.0))
    cum = (0.0, 0.0, 10.0)
    assert g.locate(coords, cum, 0.0)[:2] == (0.0, 0.0)
    assert g.locate(coords, cum, 5.0)[:2] == (0.0, 0.5)
    # A trailing duplicate: the end of the route skips back to the last real segment.
    coords2 = ((0.0, 0.0), (0.0, 1.0), (0.0, 1.0))
    lat, lon, j, f = g.locate(coords2, (0.0, 10.0, 10.0), 10.0)
    assert (lat, lon, j, f) == (0.0, 1.0, 0, 1.0)
    # Everything the same point: still defined.
    assert g.locate(((1.0, 1.0), (1.0, 1.0)), (0.0, 0.0), 0.0) == (1.0, 1.0, 0, 0.0)


def test_destination_point_100_miles_west():
    lat, lon = g.destination_point(40.0, -100.0, 270.0, 100.0)
    assert abs(g.haversine_mi(40.0, -100.0, lat, lon) - 100.0) < 0.01


@pytest.mark.parametrize("lat", [30.0, 60.0])
def test_one_mile_rule_is_true_distance_at_any_latitude(lat):
    """A parallel road 0.9 mi apart is shared / revisited; 1.1 mi apart is not (F4 and F5)."""

    def ew_line(lat_deg, miles=40.0, step=0.5):
        n = int(miles / step)
        dlon = step / (g.DEG_MI * math.cos(math.radians(lat_deg)))  # constant latitude
        pts = [(lat_deg, -105.0 + i * dlon) for i in range(n + 1)]
        cum = [i * step for i in range(n + 1)]
        return tuple(pts), tuple(cum)

    base = ew_line(lat)
    index = g.corridor_cells(*base)
    for gap, shared in [(0.9, True), (1.1, False)]:
        north = lat + gap / g.DEG_MI
        cand = ew_line(north)
        assert (g.shared_fraction(*cand, index) > 0.9) is shared, gap
    # F4: out along one road, back along a parallel road 0.9 / 1.1 mi away.
    for gap, spur in [(0.9, True), (1.1, False)]:
        north = lat + gap / g.DEG_MI
        out, _ = ew_line(lat)
        back = tuple((north, p[1]) for p in reversed(out))
        coords = out + back
        cum = [0.0]
        for a, b in zip(coords, coords[1:], strict=False):
            cum.append(cum[-1] + g.haversine_mi(*a, *b))
        assert (g.revisit_fraction(coords, tuple(cum)) > 0.3) is spur, gap


def test_sample_index_decides_on_haversine_not_on_cells():
    idx = g.SampleIndex([(40.0, -105.0)])
    near = g.destination_point(40.0, -105.0, 45.0, 0.99)
    far = g.destination_point(40.0, -105.0, 45.0, 1.01)
    assert idx.has_within(*near) and not idx.has_within(*far)


def test_detour_offsets_are_clamped_and_waypoints_have_four_decimals():
    coords = ((40.0, -105.0), (40.0, -104.0))
    cum = (0.0, g.haversine_mi(40.0, -105.0, 40.0, -104.0))
    mid = g.locate(coords, cum, cum[1] / 2)[:2]
    # 20 mi straight line, factor 0.12 -> 2.4 mi, clamped up to 5 mi.
    wlat, wlon = g.detour_waypoint(coords, cum, 20.0, 0.5, "left", 0.12)
    assert abs(g.haversine_mi(*mid, wlat, wlon) - 5.0) < 0.05
    assert wlat > mid[0]  # heading east, left is north
    # 1,500 mi straight line, factor 0.25 -> 375 mi, clamped down to 120 mi.
    wlat, wlon = g.detour_waypoint(coords, cum, 1500.0, 0.5, "right", 0.25)
    assert abs(g.haversine_mi(*mid, wlat, wlon) - 120.0) < 0.5
    assert wlat < mid[0]
    for v in (wlat, wlon):
        assert round(v, 4) == v


def test_waypoint_rounding_is_half_up_on_the_decimal_repr():
    assert g.detour_waypoint(((0.0, 0.0), (0.0, 0.5)), (0.0, 34.5), 69.0, 0.5, "left", 0.12)[0] > 0
    from planner.domain.units import rhu

    assert float(rhu(40.12345, "0.0001")) == 40.1235  # not 40.1234
