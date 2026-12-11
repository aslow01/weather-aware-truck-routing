"""Pure domain logic: no Django, no network, no clock (time is passed in).

Public API by module (instants are integer unix seconds in UTC; weather values are ``Decimal``):

- ``units``: ``rhu(x, step)``, ``trunc(x, step)`` (half-up / toward zero, return ``Decimal``),
  ``round_half_up(x, n)`` (float for output), ``sanitize(raw)`` (provider value -> ``Decimal | None``),
  ``kmh_to_mph``, ``mm_to_in_hr(rain, showers)``, ``cm_to_in_hr``, ``display_wind``, ``display_precip``,
  ``to_x1000``, ``c_to_f``, ``m_to_ft``, ``m_to_mi``, ``sanitize_signed``.
- ``risk``: ``LEVELS``, ``SCORE``,
  ``classify_checkpoint(wind_mph, rain_in_hr, snow_in_hr, weight_lb, gust_mph=None)`` -> ``Classification``
  (levels, load_rule, level, score, reasons and the truncated values to show).
- ``weather_time``: ``conditions_for_slot(series, ts)`` -> ``RawConditions`` (raises ``BeyondForecast`` /
  ``WeatherIncomplete``), ``classify_slot(raw, weight_lb)``,
  ``evaluate_checkpoint(point, series, weight_lb)`` -> ``Checkpoint``, ``floor_hour(ts)``.
- ``sampling``: ``parse_route(raw_route, max_speed_mph=65.0, source=...)`` -> ``RouteGeometry``;
  ``sample_route(route, interval_mi, departure_ts, profile=None, high_points=())`` -> ``list[SamplePoint]``;
  ``route_stops(route, departure_ts)``; ``arrival_ts(route, departure_ts)``; ``checkpoint_positions``;
  ``represented_miles``; ``merge_high_points``; ``after_dark_minutes(route, departure_ts)``.
- ``conditions``: ``condition_key(wmo_code)``, ``severity_rank(key)``, ``ICE_CODES``.
- ``solar``: ``is_day(lat, lon, ts)``, ``sun_elevation_deg``.
- ``advisories``: ``ice_possible``, ``high_gusts``, ``stretches``, ``advisory_runs``.
- ``elevation``: ``ElevationProfile``, ``find_candidates``, ``refine_high_point``, ``profile_miles``.
- ``passes``: ``parse_passes(overpass_body)``, ``match_names(points, passes)``.
- ``states``: ``state_at(lat, lon)``, ``states_along(route)`` -> ``list[StateSpan]``, ``distinct_states``,
  ``ROAD_INFO_URL``.
- ``hos``: ``elapsed_s(driving_s)``, ``planned_stops(total_driving_s)``.
- ``recommend``: ``summarize_route(checkpoints, distance_mi)`` / ``summarize_levels`` -> ``RouteSummary``;
  ``metrics_from_summary(route_id, summary, duration_s, distance_mi)`` -> ``RouteMetrics``;
  ``recommend(list_of_metrics)`` -> ``Recommendation`` (route_id, reason_code, reason, avoids_no_travel,
  ranking, warnings, ``rank_of``).
- ``geometry``: ``haversine_mi``, ``locate``, ``interpolate``, ``bearing_deg``, ``destination_point``,
  ``encode_polyline``, ``decode_polyline``, ``detour_waypoint``; spur filter
  ``revisit_fraction(coords, cum_mi)`` and distinctness filter ``corridor_cells(coords, cum_mi)`` +
  ``shared_fraction(coords, cum_mi, index)``.
- ``heatmap``: ``build_lattice(routes)`` -> ``Lattice``; ``pack_frames(series_per_node, start_ts, weight_lb)``
  -> ``HeatmapFrames``; ``heatmap_start(departure_ts)``.
"""
