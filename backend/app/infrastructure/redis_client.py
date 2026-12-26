"""
app/infrastructure/redis_client.py

Shared async Redis clients for the entire application.

Two clients on purpose:
  - get_redis()        : cache, rate limits, refresh tokens. Short socket timeout so a
                         sick Redis can't stall requests.
  - get_pubsub_redis() : WebSocket pub/sub. No read timeout — a subscriber legitimately
                         sits silent for hours. With the 2 s timeout above, every
                         subscription died 2 s after it was opened.
"""

from typing import Optional
from urllib.parse import urlsplit, urlunsplit

import redis.asyncio as aioredis

from app.config import settings

_redis: Optional[aioredis.Redis] = None
_pubsub_redis: Optional[aioredis.Redis] = None


def normalise_redis_url(raw: str) -> str:
    """Append /0 when the URL has no DB index, preserving any query string."""
    parts = urlsplit(raw)
    if parts.path.strip("/"):
        return raw
    return urlunsplit(parts._replace(path="/0"))


def get_redis() -> aioredis.Redis:
    """Return the singleton async Redis client, creating it on first call."""
    global _redis
    if _redis is None:
        _redis = aioredis.from_url(
            normalise_redis_url(settings.REDIS_URL),
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
        )
    return _redis


def get_pubsub_redis() -> aioredis.Redis:
    """Return the singleton client used only for long-lived subscriptions."""
    global _pubsub_redis
    if _pubsub_redis is None:
        _pubsub_redis = aioredis.from_url(
            normalise_redis_url(settings.REDIS_URL),
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=5,
            socket_timeout=None,
            socket_keepalive=True,
        )
    return _pubsub_redis


async def close_redis() -> None:
    global _redis, _pubsub_redis
    for client in (_redis, _pubsub_redis):
        if client is not None:
            await client.aclose()
    _redis = _pubsub_redis = None
