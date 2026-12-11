"""Security headers on every response and the JSON error shape under /api/."""

from __future__ import annotations

import logging

from django.conf import settings
from django.core.exceptions import DisallowedHost
from django.http import HttpResponse, JsonResponse

from .errors import ApiError, MethodNotAllowed, NotFound, ValidationFailed

logger = logging.getLogger(__name__)

API_PREFIX = "/api/"


def content_security_policy() -> str:
    tiles = " ".join(settings.WTR_TILE_HOSTS)
    return (
        "default-src 'self'; "
        f"img-src 'self' data: {tiles}; "
        "style-src 'self'; script-src 'self'; "
        "connect-src 'self' https://metricas.matiasormeno.com.ar; object-src 'none'; "
        "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    )


def error_response(error: ApiError) -> JsonResponse:
    response = JsonResponse(
        error.to_json(),
        status=error.status,
        json_dumps_params={"ensure_ascii": False},
        content_type="application/json; charset=utf-8",
    )
    response["Cache-Control"] = "no-store"
    if isinstance(error, MethodNotAllowed):
        response["Allow"] = "GET, HEAD"
    retry_after = getattr(error, "retry_after_s", None)
    if retry_after:
        response["Retry-After"] = str(retry_after)
    return response


class ApiMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        try:
            request.get_host()  # SecurityMiddleware skips this check on HTTPS, so make it here
        except DisallowedHost:
            response = error_response(ValidationFailed("This host is not allowed."))
            self._add_headers(response)
            return response
        response = self.get_response(request)
        if request.path.startswith(API_PREFIX) and response.status_code >= 400 and not _is_api_json(response):
            # Django's own 404/405/400 pages (for example a bad Host) become the contract's JSON shape.
            error = {400: ValidationFailed, 404: NotFound, 405: MethodNotAllowed}.get(
                response.status_code, ApiError
            )()
            response = error_response(error)
        self._add_headers(response)
        return response

    def process_exception(self, request, exception):
        if isinstance(exception, ApiError):
            return error_response(exception)
        # Never log the query string: it holds the places the user typed.
        logger.error("Unhandled %s on %s", type(exception).__name__, request.path, exc_info=exception)
        if request.path.startswith(API_PREFIX):
            return error_response(ApiError())
        return HttpResponse("Something went wrong on our side.", status=500, content_type="text/plain")

    @staticmethod
    def _add_headers(response) -> None:
        response["Content-Security-Policy"] = content_security_policy()
        response["X-Frame-Options"] = "DENY"
        response["X-Content-Type-Options"] = "nosniff"
        response["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
        if "Set-Cookie" in response:
            del response["Set-Cookie"]


def _is_api_json(response) -> bool:
    return response.headers.get("Content-Type", "").startswith("application/json")
