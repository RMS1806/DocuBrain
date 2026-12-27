"""
app/main.py

FastAPI application factory.
This file's only job: create the app, attach middleware, register routers.
All business logic has moved into api/v1/, services/, repositories/.
"""

import logging
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from app.config import settings
from app.core.logging import configure_logging
from app.core.middleware import (
    BodyLimitMiddleware,
    CorrelationIDMiddleware,
    SecurityHeadersMiddleware,
    UnhandledErrorMiddleware,
)
from app.core.rate_limiter import general_rate_limit
from app.database import async_engine, replica_engine, wait_for_db
from app.infrastructure.redis_client import close_redis
from app.infrastructure.s3 import ensure_bucket, get_s3_client
from app.api.v1 import auth, documents, chat, quiz, progress, ws, analytics, ops

configure_logging()
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # ── Startup ───────────────────────────────────────────────────────────────
    settings.validate()
    logger.info("DocuBrain starting up…")

    await wait_for_db()
    # Schema is managed by Alembic — entrypoint.sh runs "alembic upgrade head"
    # before uvicorn starts, so the DB is always up to date by the time we get here.

    # Storage trouble only breaks uploads and quizzes, so it must not stop sign-in and chat.
    # A key limited to object access is also refused this check while uploads still work.
    try:
        ensure_bucket(get_s3_client(), settings.S3_BUCKET_NAME)
        logger.info("Storage bucket ready: %s", settings.S3_BUCKET_NAME)
    except Exception as exc:
        logger.error("Storage check failed for bucket %s: %s", settings.S3_BUCKET_NAME, exc)

    yield

    # ── Shutdown ──────────────────────────────────────────────────────────────
    logger.info("Shutting down…")
    await async_engine.dispose()
    if replica_engine is not async_engine:
        await replica_engine.dispose()
    await close_redis()


app = FastAPI(
    title="DocuBrain API",
    version="2.0.0",
    description="AI Study Workspace — enterprise async backend.",
    lifespan=lifespan,
    # A map of every endpoint helps developers here and attackers there.
    openapi_url=None if settings.is_production else "/openapi.json",
)

# Middleware executes in reverse registration order (last added = outermost).
# CorrelationIDMiddleware is added last so it runs first on every request —
# the UUID must exist before CORS headers or rate limiting touch the request.
# UnhandledErrorMiddleware is added first (innermost) so its 500s still get CORS headers.
app.add_middleware(UnhandledErrorMiddleware)
app.add_middleware(BodyLimitMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(CorrelationIDMiddleware)

app.include_router(auth.router)
# general_rate_limit applies 100 req/min per authenticated user to every route on these routers.
# Auth router is excluded — users aren't authenticated there yet (login/register are open).
app.include_router(documents.router, dependencies=[Depends(general_rate_limit)])
app.include_router(chat.router, dependencies=[Depends(general_rate_limit)])
app.include_router(quiz.router, dependencies=[Depends(general_rate_limit)])
app.include_router(progress.router, dependencies=[Depends(general_rate_limit)])
app.include_router(analytics.router, dependencies=[Depends(general_rate_limit)])
app.include_router(ops.router, dependencies=[Depends(general_rate_limit)])
# WebSocket router: no rate limit dependency — WS handshakes don't carry Bearer tokens
app.include_router(ws.router)


@app.get("/health")
async def health():
    return {"status": "ok", "timestamp": datetime.now(timezone.utc).isoformat()}


@app.get("/metrics", include_in_schema=False)
async def metrics(request: Request):
    # Traffic numbers are nobody else's business: outside development Prometheus must send
    # "Authorization: Bearer <METRICS_TOKEN>". 404 rather than 401, so the page isn't advertised.
    if settings.is_production:
        given = request.headers.get("authorization", "").encode()
        wanted = f"Bearer {settings.METRICS_TOKEN}".encode()
        if not settings.METRICS_TOKEN or not secrets.compare_digest(given, wanted):
            raise HTTPException(status_code=404)
    return PlainTextResponse(generate_latest(), media_type=CONTENT_TYPE_LATEST)
