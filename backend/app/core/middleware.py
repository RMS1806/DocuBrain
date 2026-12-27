"""
HTTP middleware.

CorrelationIDMiddleware — for every inbound request:
  1. Read X-Correlation-ID (set by an upstream gateway/load balancer) or generate a UUID.
  2. Store it in the correlation_id ContextVar — all log calls within this request's async
     context automatically pick it up via the JSONFormatter.
  3. Echo it back in the response header so clients/gateways can trace end-to-end.

UnhandledErrorMiddleware — turns an unexpected exception into a JSON 500 *inside* the
CORS middleware. Starlette's own handler sits outside it, so its 500s carry no CORS
headers and the browser reports them as "connection failed" instead of a server error.

SecurityHeadersMiddleware — tells browsers to treat every answer as plain data.

BodyLimitMiddleware — refuses oversized requests before they are read into memory.
"""

import logging
import re
import time
import uuid

from fastapi import HTTPException
from starlette.datastructures import MutableHeaders
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import settings
from app.core.logging import correlation_id
from app.core.metrics import REQUEST_COUNT, REQUEST_LATENCY, REQUESTS_IN_FLIGHT

logger = logging.getLogger(__name__)

_CORRELATION_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}
_PRODUCTION_HEADERS = {
    # Not in development: this would stop /docs from loading, and localhost has no HTTPS.
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
}

_MAX_BODY = 1024 * 1024
_MAX_UPLOAD = 21 * 1024 * 1024  # the 20 MB file plus its form wrapping


def _route_path(request: Request) -> str:
    """
    Return the matched route template (e.g. '/documents/{doc_id}') rather than the real
    URL path ('/documents/42'). Unmatched URLs share one label — otherwise a bot scanning
    random paths would create a new Prometheus time series per URL.
    """
    route = request.scope.get("route")
    return getattr(route, "path", None) or "unmatched"


class UnhandledErrorMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = False

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception:
            logger.exception("Unhandled error: %s %s", scope["method"], scope["path"])
            if started:
                raise  # headers are already on the wire — nothing left to rewrite
            response = JSONResponse(
                {"detail": "Something went wrong on our side. Please try again."},
                status_code=500,
            )
            await response(scope, receive, send)


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.update(_SECURITY_HEADERS)
                if settings.is_production:
                    headers.update(_PRODUCTION_HEADERS)
                headers.setdefault("Cache-Control", "no-store")  # answers are private
            await send(message)

        await self.app(scope, receive, send_with_headers)


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        limit = _MAX_UPLOAD if scope["path"] == "/upload/" else _MAX_BODY
        declared = dict(scope["headers"]).get(b"content-length", b"0")
        if not declared.isdigit() or int(declared) > limit:
            await JSONResponse({"detail": "That request is too large."}, status_code=413)(scope, receive, send)
            return

        received = 0

        async def counting_receive() -> Message:  # the declared size can be missing or a lie
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise HTTPException(status_code=413, detail="That request is too large.")
            return message

        await self.app(scope, counting_receive, send)


class CorrelationIDMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        incoming = request.headers.get("X-Correlation-ID", "")
        req_id = incoming if _CORRELATION_ID.fullmatch(incoming) else str(uuid.uuid4())
        token = correlation_id.set(req_id)

        method = request.method
        start = time.perf_counter()
        status_code = 500
        in_flight = REQUESTS_IN_FLIGHT.labels(method=method)
        in_flight.inc()
        try:
            response = await call_next(request)
            status_code = response.status_code
            response.headers["X-Correlation-ID"] = req_id
            return response
        finally:
            in_flight.dec()
            duration_s = time.perf_counter() - start
            # Route matching happens inside call_next, so the template is known only now.
            path = _route_path(request)
            REQUEST_COUNT.labels(method=method, path=path, status_code=status_code).inc()
            REQUEST_LATENCY.labels(method=method, path=path).observe(duration_s)
            logger.info(
                "request completed",
                extra={
                    "method": method,
                    "path": path,
                    "status_code": status_code,
                    "duration_ms": round(duration_s * 1000, 1),
                },
            )
            correlation_id.reset(token)
