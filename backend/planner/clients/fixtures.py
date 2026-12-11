"""Recorded geocodes and OSRM answers for fixture mode, and the recorder for `record_fixtures` (3.8)."""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path
from typing import Any

from ..errors import FixtureMissing
from . import cache as wtr_cache
from .base import Deadline
from .nominatim import GeocodeTransport
from .overpass import OverpassTransport, StopsKey

GEOCODE_DIR = "geocode"
OSRM_DIR = "osrm"
OVERPASS_DIR = "overpass"


def geocode_file(root: Path, key: str) -> Path:
    return root / GEOCODE_DIR / f"{hashlib.sha256(key.encode('utf-8')).hexdigest()[:16]}.json"


def osrm_file(root: Path, path: str, params: dict[str, str]) -> Path:
    return root / OSRM_DIR / f"{wtr_cache.request_digest(path, params)[:16]}.json.gz"


def overpass_file(root: Path, key: StopsKey) -> Path:
    return root / OVERPASS_DIR / f"{hashlib.sha256(key.text.encode('utf-8')).hexdigest()[:16]}.json.gz"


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
        file = overpass_file(self._root, key)
        if not file.is_file():
            raise FixtureMissing()
        with gzip.open(file, "rb") as handle:
            return json.loads(handle.read())


class RecordingOverpassTransport:
    def __init__(self, inner: OverpassTransport, root: Path) -> None:
        self._inner = inner
        self._root = root

    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        body = self._inner.fetch(key, deadline)
        file = overpass_file(self._root, key)
        file.parent.mkdir(parents=True, exist_ok=True)
        with gzip.GzipFile(file, "wb", mtime=0) as handle:  # mtime 0: byte-identical re-recordings
            handle.write(json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8"))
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


def load_seeds(root: Path) -> dict[str, dict[str, Any]]:
    """Recorded geocodes keyed by their normalized key: the example places resolve without Nominatim."""
    seeds: dict[str, dict[str, Any]] = {}
    for file in sorted((root / GEOCODE_DIR).glob("*.json")):
        payload = json.loads(file.read_text(encoding="utf-8"))
        if payload.get("result"):
            seeds[payload["key"]] = payload["result"]
    return seeds
