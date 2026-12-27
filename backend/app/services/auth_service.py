"""
app/services/auth_service.py

Authentication business logic: registration, login, token refresh, logout.
The HTTP layer (api/v1/auth.py) calls these functions.

Two-token pattern:
  - Access token  : 15-min JWT, returned in response body
  - Refresh token : 7-day random key, sent via httpOnly cookie. Redis holds only its
                    fingerprint, so a copy of Redis can't be used to sign in.

A refresh token works once and is exchanged for the next one. All tokens that descend from
one sign-in form a family. If a used token turns up again later, two people hold the cookie,
so the family's current token is withdrawn and both have to sign in.
"""

import logging
import secrets
import time

import anyio
from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.security import (
    hash_password,
    verify_password,
    create_access_token,
    create_refresh_token,
    fingerprint,
    needs_rehash,
    UNKNOWN_USER_HASH,
)
from app.infrastructure.redis_client import get_redis
from app.repositories import user_repository

logger = logging.getLogger(__name__)

_REFRESH_TTL = settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60  # seconds
_REUSE_GRACE = 30  # seconds in which a repeat is just a lost answer or a second tab
_MAX_PASSWORD = 128

# The most used passwords of at least 8 characters, which is what guessers try first.
_COMMON_PASSWORDS = set("""
    12345678 123456789 1234567890 12345678910 87654321 11111111 00000000 88888888 123123123 12341234
    password password1 password12 password123 passw0rd p@ssw0rd p@ssword qwertyui qwertyuiop qwerty123
    qwerty12 1q2w3e4r 1q2w3e4r5t 1qaz2wsx zaq12wsx asdfghjk asdfghjkl abcd1234 abc12345 a1b2c3d4 iloveyou
    iloveyou1 sunshine princess football baseball superman trustno1 welcome1 welcome123 letmein1 letmein123
    admin123 admin1234 administrator changeme computer internet whatever starwars michelle jennifer
    docubrain docubrain1 docubrain123
""".split())


def _make_claims(user) -> dict:
    return {"sub": user.email, "user_id": user.id}


async def _new_refresh_token(user_id: int, family: str | None = None) -> str:
    token, family = create_refresh_token(), family or secrets.token_hex(16)
    key = f"refresh:{fingerprint(token)}"
    async with get_redis().pipeline(transaction=True) as pipe:
        pipe.set(key, f"{user_id}:{family}", ex=_REFRESH_TTL)
        pipe.set(f"refresh_family:{family}", key, ex=_REFRESH_TTL)
        await pipe.execute()
    return token


async def _redeem_refresh_token(token: str) -> tuple[int, str | None] | None:
    """Use up a refresh token. Returns (user id, family), or None if it isn't valid."""
    redis, mark = get_redis(), fingerprint(token)
    # GETDEL is one command, so two simultaneous requests can't both redeem the token.
    if value := await redis.getdel(f"refresh:{mark}"):
        user_id, family = value.split(":")
        await redis.set(f"refresh_used:{mark}", f"{family}:{int(time.time())}", ex=_REFRESH_TTL)
        return int(user_id), family

    # Tokens issued before fingerprints were stored. Delete this after January 2027.
    if value := await redis.getdel(f"refresh_token:{token}"):
        return int(value), None

    if used := await redis.get(f"refresh_used:{mark}"):
        family, used_at = used.split(":")
        if time.time() - int(used_at) > _REUSE_GRACE:
            if current := await redis.getdel(f"refresh_family:{family}"):
                await redis.delete(current)
                logger.warning("A used refresh token was presented again: that sign-in has been ended")
    return None


async def register_user(
    db: AsyncSession, email: str, password: str
) -> tuple[str, str, int]:
    email = email.lower()
    if password.lower() == email or password.lower() in _COMMON_PASSWORDS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="That password is too easy to guess. Please choose another."
        )
    # Sign-up doesn't prove an address is yours, so the ones with admin rights can't be claimed.
    if email in settings.ADMIN_EMAILS:
        logger.warning("Sign-up refused for an address listed in ADMIN_EMAILS")
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="This address can't be registered here.")
    already_registered = HTTPException(
        status_code=status.HTTP_409_CONFLICT, detail="Email already registered"
    )
    if await user_repository.get_by_email(db, email):
        raise already_registered

    # bcrypt takes ~¼ s of pure CPU — run it off the event loop so it can't stall everyone.
    hashed = await anyio.to_thread.run_sync(hash_password, password)
    try:
        user = await user_repository.create_user(db, email, hashed)
    except IntegrityError as exc:
        # Same email registered between the check above and this insert.
        await db.rollback()
        raise already_registered from exc

    access_token = create_access_token(_make_claims(user))
    refresh_token = await _new_refresh_token(user.id)

    return access_token, refresh_token, user.id


async def login_user(
    db: AsyncSession, email: str, password: str
) -> tuple[str, str, int]:
    user = await user_repository.get_by_email(db, email)
    # An unknown address is checked against a stand-in, so both answers take equally long.
    stored = user.password if user else UNKNOWN_USER_HASH
    correct = len(password) <= _MAX_PASSWORD and await anyio.to_thread.run_sync(
        verify_password, password, stored
    )
    if not user or not correct:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if needs_rehash(stored):
        user.password = await anyio.to_thread.run_sync(hash_password, password)
        await db.commit()

    access_token = create_access_token(_make_claims(user))
    refresh_token = await _new_refresh_token(user.id)

    return access_token, refresh_token, user.id


async def refresh_tokens(
    db: AsyncSession, old_refresh_token: str
) -> tuple[str, str]:
    """Exchange a refresh token for a fresh access token and the next refresh token."""
    redeemed = await _redeem_refresh_token(old_refresh_token)
    if redeemed is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token is invalid or has already been used",
        )

    user_id, family = redeemed
    user = await user_repository.get_by_id(db, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")

    return create_access_token(_make_claims(user)), await _new_refresh_token(user.id, family)


async def logout(refresh_token: str) -> int | None:
    """Revoke the refresh token immediately. Returns whose it was, for the audit log."""
    redeemed = await _redeem_refresh_token(refresh_token)
    return redeemed[0] if redeemed else None
