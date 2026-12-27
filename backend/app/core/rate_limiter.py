"""
app/core/rate_limiter.py

Fixed-window limits counted in Redis, so they hold across server processes. Off in
development, where load tests and the test suite would trip over them.

  general, upload, chat and quiz limits   per signed-in user, as FastAPI dependencies
  sign-in and sign-up limits              per email address and per network, before anyone
                                          is signed in
"""

import logging

from fastapi import Depends, HTTPException, Request, status

from app.config import settings
from app.core.dependencies import client_network, get_current_user
from app.core.security import fingerprint
from app.infrastructure.redis_client import get_redis
from app.models import User

logger = logging.getLogger(__name__)

MINUTE, HOUR = 60, 3600


async def _count(key: str, window: int) -> int:
    """Add one to a counter that disappears `window` seconds after its first use."""
    async with get_redis().pipeline(transaction=True) as pipe:
        pipe.set(key, 0, ex=window, nx=True)
        pipe.incr(key)
        return (await pipe.execute())[1]


def _too_many(detail: str, window: int) -> HTTPException:
    return HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, detail, headers={"Retry-After": str(window)})


def rate_limit(name: str, limit: int, window: int):
    """A FastAPI dependency that allows each user `limit` requests per `window` seconds."""

    async def _check(current_user: User = Depends(get_current_user)) -> None:
        if not settings.is_production:
            return
        try:
            count = await _count(f"rate:{name}:{current_user.id}", window)
        except Exception as exc:
            # Losing the limiter is better than a Redis blip taking down every screen.
            logger.warning("Rate limiter unavailable (allowing request): %s", exc)
            return
        if count > limit:
            unit = {MINUTE: "minute", HOUR: "hour"}[window]
            raise _too_many(f"That's the limit of {limit} per {unit}. Please try again later.", window)

    return _check


general_rate_limit = rate_limit("all", 100, MINUTE)
upload_rate_limit = rate_limit("upload", 10, HOUR)
# These two cost money per request.
chat_rate_limit = rate_limit("chat", 20, MINUTE)
quiz_rate_limit = rate_limit("quiz", 20, HOUR)


# ── Before sign-in ────────────────────────────────────────────────────────────
# Redis trouble is not caught here: without Redis nobody can sign in anyway, and guessing
# passwords must never become free.

SIGN_IN_WINDOW = 15 * MINUTE
SIGN_IN_PAIR = 10       # wrong passwords for one account from one network
SIGN_IN_ACCOUNT = 50    # for one account from anywhere; higher, so a stranger can't lock it easily
SIGN_IN_NETWORK = 100   # for any account from one network
SIGN_UP_NETWORK = 20    # new accounts per hour from one network
SIGN_UP_ALL = 300       # new accounts per hour when the network isn't known


async def count_sign_in(request: Request, email: str) -> list[str]:
    """
    Count an attempt before checking the password, so parallel guesses can't slip through.
    Returns the counters to clear if the password turns out right.
    """
    if not settings.is_production:
        return []
    who, network = fingerprint(email.lower()), client_network(request)
    limits = {f"signin:account:{who}": SIGN_IN_ACCOUNT}
    if network:
        limits |= {f"signin:pair:{who}:{network}": SIGN_IN_PAIR, f"signin:network:{network}": SIGN_IN_NETWORK}
    for key, limit in limits.items():
        if await _count(key, SIGN_IN_WINDOW) > limit:
            logger.warning("Sign-in blocked: too many attempts (%s)", key.split(":")[1])
            raise _too_many("Too many sign-in attempts. Please wait 15 minutes and try again.", SIGN_IN_WINDOW)
    # The network's own counter stays: one good account must not buy unlimited guesses at others.
    return [key for key in limits if not key.startswith("signin:network")]


async def sign_in_succeeded(counters: list[str]) -> None:
    if counters:
        await get_redis().delete(*counters)


async def limit_sign_ups(request: Request) -> None:
    if not settings.is_production:
        return
    network = client_network(request)
    if await _count(f"signup:{network or 'unknown'}", HOUR) > (SIGN_UP_NETWORK if network else SIGN_UP_ALL):
        raise _too_many("Too many new accounts from this network. Please try again in an hour.", HOUR)
