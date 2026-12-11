"""Django settings. Everything comes from environment variables (see .env.example)."""

from __future__ import annotations

import os
import re
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BASE_DIR.parent


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


def _env_list(name: str, default: str) -> list[str]:
    return [part.strip() for part in _env(name, default).split(",") if part.strip()]


DEBUG = _env("DJANGO_DEBUG", "0") == "1"

SECRET_KEY = _env("DJANGO_SECRET_KEY")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY is required when DJANGO_DEBUG is not 1.")
    SECRET_KEY = "dev-only-insecure-key-do-not-use-in-production"  # noqa: S105 (development only)

ALLOWED_HOSTS = _env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")

INSTALLED_APPS = ["planner"]

MIDDLEWARE = [
    "planner.middleware.ApiMiddleware",  # outermost: headers and JSON errors on every response
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.middleware.gzip.GZipMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
DATABASES: dict = {}
USE_TZ = True
TIME_ZONE = "UTC"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- Weather-aware truck routing settings -------------------------------------------------------
WTR_MODE = _env("WTR_MODE", "live")
if WTR_MODE not in ("live", "fixture"):
    raise ImproperlyConfigured("WTR_MODE must be 'live' or 'fixture'.")
WTR_FIXED_NOW = _env("WTR_FIXED_NOW", "2026-12-10T15:00:00Z" if WTR_MODE == "fixture" else "")
WTR_USER_AGENT = _env("WTR_USER_AGENT", "weather-aware-truck-routing/1.1")
# Forecast host. The hosted demo points it at a small relay (infra/weather-proxy) because the free
# tier limits requests per IP address and a shared cloud IP can exhaust the daily limit.
WTR_OPEN_METEO_URL = _env("WTR_OPEN_METEO_URL", "https://api.open-meteo.com")
# The National Weather Service asks API clients to identify themselves; a contact URL is enough. Never put
# an e-mail address here: it would be sent to a third party on every request.
WTR_NWS_USER_AGENT = _env(
    "WTR_NWS_USER_AGENT",
    "(rutas.matiasormeno.com.ar, https://github.com/aslow01/weather-aware-truck-routing)",
)
WTR_NWS_URL = _env("WTR_NWS_URL", "https://api.weather.gov")
# Routing. Without WTR_ORS_API_KEY the public OSRM server (car profile) draws every route. With a free
# OpenRouteService key, trips are routed as a heavy goods vehicle and OSRM stands in whenever ORS cannot
# answer. The key is read here and sent only in an Authorization header; it is never logged.
WTR_ORS_API_KEY = _env("WTR_ORS_API_KEY")
WTR_ORS_URL = _env("WTR_ORS_URL", "https://api.openrouteservice.org")
# Another OSRM server (your own) and its gap between requests: the public one asks for at most one a second.
WTR_OSRM_URL = _env("WTR_OSRM_URL", "https://router.project-osrm.org")
WTR_OSRM_MIN_INTERVAL_S = float(_env("WTR_OSRM_MIN_INTERVAL_S", "1.0"))
WTR_GEOCODE_COUNTRIES = _env("WTR_GEOCODE_COUNTRIES", "us,ca")
# Overpass (OpenStreetMap) servers for /api/stops, tried in order; a separate, shorter deadline because
# stops are an extra on top of the plan and the page works without them.
WTR_OVERPASS_URLS = _env_list(
    "WTR_OVERPASS_URLS",
    "https://overpass-api.de,https://overpass.openstreetmap.fr,https://maps.mail.ru/osm/tools/overpass",
)
WTR_STOPS_DEADLINE_S = float(_env("WTR_STOPS_DEADLINE_S", "20"))
WTR_TRUCK_MAX_SPEED_MPH = float(_env("WTR_TRUCK_MAX_SPEED_MPH", "65"))
WTR_TILE_HOSTS = _env_list("WTR_TILE_HOSTS", "https://tile.openstreetmap.org")
WTR_FRONTEND_DIST = Path(_env("WTR_FRONTEND_DIST", str(REPO_DIR / "frontend" / "dist")))
# Plans built at once, process-wide (stream and plain endpoint together). Render free runs one gunicorn worker
# with 8 threads (Dockerfile) and every stream holds one of them for its whole length: 6 leaves two for the
# quick requests (config, place suggestions, health, the page itself) while the planner is saturated.
WTR_STREAM_MAX_CONCURRENT = max(1, int(_env("WTR_STREAM_MAX_CONCURRENT", "6")))
WTR_REQUEST_DEADLINE_S = float(_env("WTR_REQUEST_DEADLINE_S", "50"))
# Most time a plan gives the elevation lookups (profile, passes); past it the plan goes on without them.
WTR_ELEVATION_BUDGET_S = float(_env("WTR_ELEVATION_BUDGET_S", "12"))
# Different trips planned at the same time; one more is answered "busy" (the server is one small process).
WTR_MAX_PLAN_BUILDS = int(_env("WTR_MAX_PLAN_BUILDS", "4"))
WTR_FIXTURES_DIR = BASE_DIR / "fixtures"

# One in-process cache shared by every request thread (gunicorn runs a single worker process).
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "wtr",
        "OPTIONS": {"MAX_ENTRIES": 5000},
    }
}

# --- Security and static files ------------------------------------------------------------------
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_SSL_REDIRECT = not DEBUG
SECURE_REDIRECT_EXEMPT = [r"^api/health$"]  # the host's health check calls over plain HTTP
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "strict-origin-when-cross-origin"  # tiles need the origin
if not DEBUG:
    SECURE_HSTS_SECONDS = 31_536_000  # one year; no subdomains, no preload

if WTR_FRONTEND_DIST.is_dir():
    WHITENOISE_ROOT = str(WTR_FRONTEND_DIST)
WHITENOISE_INDEX_FILE = True
# The places list is tab-separated text; the Docker build gzips it next to the scripts.
WHITENOISE_MIMETYPES = {".tsv": "text/tab-separated-values"}
WHITENOISE_ALLOW_ALL_ORIGINS = False  # same-origin app: no CORS header on static files
_HASHED_ASSET = re.compile(r"^/assets/.+-[A-Za-z0-9_-]{8}\.\w+$")


def _is_immutable(path: str, url: str) -> bool:
    return bool(_HASHED_ASSET.match(url))


WHITENOISE_IMMUTABLE_FILE_TEST = _is_immutable

# Logs never carry query strings or place names (gunicorn omits them; the dev server log is silenced).
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
    "loggers": {
        "django.request": {"level": "ERROR"},
        "django.server": {"level": "CRITICAL"},  # the dev server's access log prints query strings
        "django.security.DisallowedHost": {"level": "CRITICAL"},  # a bad Host is answered, not a traceback
    },
}
