"""Recorded geocodes and OSRM answers for fixture mode, and the recorder for `record_fixtures` (3.8)."""

from __future__ import annotations

import gzip
import hashlib
import json
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ..errors import FixtureMissing
from . import cache as wtr_cache
from .base import Deadline
from .demo_alerts import demo_alerts_body
from .nominatim import GeocodeTransport
from .overpass import OverpassTransport, PassKey, StopsKey

GEOCODE_DIR = "geocode"
OSRM_DIR = "osrm"
OVERPASS_DIR = "overpass"
ELEVATION_DIR = "elevation"
NWS_DIR = "nws"


def geocode_file(root: Path, key: str) -> Path:
    return root / GEOCODE_DIR / f"{hashlib.sha256(key.encode('utf-8')).hexdigest()[:16]}.json"


def osrm_file(root: Path, path: str, params: dict[str, str]) -> Path:
    return root / OSRM_DIR / f"{wtr_cache.request_digest(path, params)[:16]}.json.gz"


def overpass_file(root: Path, key: StopsKey | PassKey) -> Path:
    return root / OVERPASS_DIR / f"{hashlib.sha256(key.text.encode('utf-8')).hexdigest()[:16]}.json.gz"


def elevation_file(root: Path, params: dict[str, str]) -> Path:
    return root / ELEVATION_DIR / f"{wtr_cache.request_digest('/v1/elevation', params)[:16]}.json.gz"


def nws_alerts_file(root: Path, areas: Sequence[str]) -> Path:
    digest = hashlib.sha256(",".join(areas).encode("utf-8")).hexdigest()[:16]
    return root / NWS_DIR / f"alerts-{digest}.json.gz"


def nws_zone_file(root: Path, zone_id: str) -> Path:
    return root / NWS_DIR / f"zone-{zone_id}.json.gz"


def _write_gz(file: Path, body: Any) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    with gzip.GzipFile(file, "wb", mtime=0) as handle:  # mtime 0: byte-identical re-recordings
        handle.write(json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8"))


def _read_gz(file: Path) -> Any:
    if not file.is_file():
        raise FixtureMissing()
    with gzip.open(file, "rb") as handle:
        return json.loads(handle.read())


_ALERT_TIME_FIELDS = ("sent", "effective", "onset", "expires", "ends")


def shift_alert_times(body: dict[str, Any], delta: timedelta) -> dict[str, Any]:
    """The `/alerts/active` body with every alert time moved by `delta`, each keeping its own UTC offset."""

    def moved(value: Any) -> Any:
        if not isinstance(value, str):
            return value
        try:
            return (datetime.fromisoformat(value) + delta).isoformat()
        except ValueError:
            return value

    features = []
    for feature in body.get("features", []):
        props = feature.get("properties") if isinstance(feature, dict) else None
        if isinstance(props, dict):
            props = {**props, **{k: moved(props.get(k)) for k in _ALERT_TIME_FIELDS if k in props}}
            feature = {**feature, "properties": props}
        features.append(feature)
    shifted = {**body, "features": features}
    if "updated" in body:
        shifted["updated"] = moved(body["updated"])
    return shifted


def write_json(file: Path, payload: Any) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def read_geocode(file: Path) -> dict[str, Any] | None:
    return json.loads(file.read_text(encoding="utf-8"))["result"]


class FixtureGeocodeTransport:
    """Serves recorded geocodes; an unknown key is `fixture_missing`."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def search(self, key: str, text: str, countries: str, deadline: Deadline) -> dict[str, Any] | None:
        file = geocode_file(self._root, key)
        if not file.is_file():
            raise FixtureMissing()
        return read_geocode(file)


class FixtureOsrmTransport:
    def __init__(self, root: Path) -> None:
        self._root = root

    def fetch(self, path: str, params: dict[str, str], deadline: Deadline) -> dict[str, Any]:
        file = osrm_file(self._root, path, params)
        if not file.is_file():
            raise FixtureMissing()
        with gzip.open(file, "rb") as handle:
            return json.loads(handle.read())


class FixtureOverpassTransport:
    """Serves recorded Overpass answers; a search that was not recorded is `fixture_missing`."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        return _read_gz(overpass_file(self._root, key))

    def fetch_passes(self, key: PassKey, deadline: Deadline) -> dict[str, Any]:
        return _read_gz(overpass_file(self._root, key))


class FixtureElevationTransport:
    """Serves recorded elevation answers; a chunk of points that was not recorded is `fixture_missing`."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def fetch(self, params: dict[str, str], deadline: Deadline) -> Any:
        return _read_gz(elevation_file(self._root, params))


class RecordingElevationTransport:
    def __init__(self, inner: Any, root: Path) -> None:
        self._inner = inner
        self._root = root

    def fetch(self, params: dict[str, str], deadline: Deadline) -> Any:
        file = elevation_file(self._root, params)
        if file.is_file():  # the ground does not move, and the free tier counts every point: record once
            return _read_gz(file)
        body = self._inner.fetch(params, deadline)
        _write_gz(file, body)
        return body


class RecordingOverpassTransport:
    def __init__(self, inner: OverpassTransport, root: Path) -> None:
        self._inner = inner
        self._root = root

    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        body = self._inner.fetch(key, deadline)
        _write_gz(overpass_file(self._root, key), body)
        return body

    def fetch_passes(self, key: PassKey, deadline: Deadline) -> dict[str, Any]:
        file = overpass_file(self._root, key)
        if file.is_file():  # a recorded pass search is kept: run again after deleting it to refresh
            return _read_gz(file)
        body = self._inner.fetch_passes(key, deadline)
        _write_gz(file, body)
        return body


class RecordingGeocodeTransport:
    def __init__(self, inner: GeocodeTransport, root: Path) -> None:
        self._inner = inner
        self._root = root

    def search(self, key: str, text: str, countries: str, deadline: Deadline) -> dict[str, Any] | None:
        result = self._inner.search(key, text, countries, deadline)
        write_json(geocode_file(self._root, key), {"key": key, "result": result})
        return result


class RecordingOsrmTransport:
    def __init__(self, inner: Any, root: Path) -> None:
        self._inner = inner
        self._root = root

    def fetch(self, path: str, params: dict[str, str], deadline: Deadline) -> dict[str, Any]:
        body = self._inner.fetch(path, params, deadline)
        file = osrm_file(self._root, path, params)
        file.parent.mkdir(parents=True, exist_ok=True)
        with gzip.GzipFile(file, "wb", mtime=0) as handle:  # mtime 0: byte-identical re-recordings
            handle.write(json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8"))
        return body


class FixtureNwsTransport:
    """Serves recorded NWS answers as if they had been recorded at the frozen "now".

    The alerts of the day they were recorded would all be over (or not started) on a clock frozen at another
    moment, so the recorded times are moved by the gap between the recording and `now`: an alert that was
    in force when it was recorded is in force at the frozen "now", with the same hours left. A file that was
    not recorded is a failure like any other (the plan goes on without alerts); it is never a network call.
    """

    def __init__(self, root: Path, now: datetime) -> None:
        self._root = root
        self._now = now

    def alerts(self, areas: Sequence[str], deadline: Deadline) -> dict[str, Any]:
        file = nws_alerts_file(self._root, areas)
        if not file.is_file():
            raise FixtureMissing()
        recorded = _read_gz(file)
        recorded_at = datetime.fromisoformat(recorded["recorded_at"].replace("Z", "+00:00"))
        body = shift_alert_times(recorded["body"], self._now - recorded_at)
        # The recorded alerts are real but none of them touches the two example routes on the day they
        # were recorded; the made-up ones match the made-up storms, so the page has something to show.
        demo = demo_alerts_body(self._now.replace(minute=0, second=0, microsecond=0))
        return {**body, "features": [*body.get("features", []), *demo["features"]]}

    def zone(self, zone_id: str, deadline: Deadline) -> dict[str, Any] | None:
        file = nws_zone_file(self._root, zone_id)
        if not file.is_file():
            raise FixtureMissing()
        recorded = _read_gz(file)
        return {"geometry": recorded.get("geometry")} if recorded else None

    def stations(self, lat: float, lon: float, deadline: Deadline) -> dict[str, Any] | None:
        """No stations: the weather of fixture mode is made up, and a real thermometer would contradict it."""
        return None

    def observation(self, station: str, deadline: Deadline) -> dict[str, Any] | None:
        return None


class RecordingNwsTransport:
    def __init__(self, inner: Any, root: Path, recorded_at: datetime | None = None) -> None:
        self._inner = inner
        self._root = root
        self._recorded_at = recorded_at

    def alerts(self, areas: Sequence[str], deadline: Deadline) -> dict[str, Any]:
        body = self._inner.alerts(areas, deadline)
        moment = (self._recorded_at or datetime.now(UTC)).astimezone(UTC)
        _write_gz(
            nws_alerts_file(self._root, areas),
            {"recorded_at": moment.strftime("%Y-%m-%dT%H:%M:%SZ"), "body": body},
        )
        return body

    def stations(self, lat: float, lon: float, deadline: Deadline) -> dict[str, Any] | None:
        return self._inner.stations(lat, lon, deadline)

    def observation(self, station: str, deadline: Deadline) -> dict[str, Any] | None:
        return self._inner.observation(station, deadline)

    def zone(self, zone_id: str, deadline: Deadline) -> dict[str, Any] | None:
        from .nws import keep_border_only

        body = self._inner.zone(zone_id, deadline)
        _write_gz(nws_zone_file(self._root, zone_id), keep_border_only(body) if body else {})
        return body


def load_seeds(root: Path) -> dict[str, dict[str, Any]]:
    """Recorded geocodes keyed by their normalized key: the example places resolve without Nominatim."""
    seeds: dict[str, dict[str, Any]] = {}
    for file in sorted((root / GEOCODE_DIR).glob("*.json")):
        payload = json.loads(file.read_text(encoding="utf-8"))
        if payload.get("result"):
            seeds[payload["key"]] = payload["result"]
    return seeds
