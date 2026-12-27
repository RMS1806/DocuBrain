"""
app/core/security.py

Password hashing, access tokens (JWT) and refresh tokens.
"""

import base64
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt

from app.config import settings

# bcrypt only looks at the first 72 bytes, so hashes made today run the password through
# SHA-256 first and carry this mark. Older ones are plain bcrypt, replaced at the next sign-in.
_MARK = "sha256:"


def _digest(password: str) -> bytes:
    return base64.b64encode(hashlib.sha256(password.encode()).digest())


def hash_password(password: str) -> str:
    return _MARK + bcrypt.hashpw(_digest(password), bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    if hashed.startswith(_MARK):
        return bcrypt.checkpw(_digest(plain), hashed.removeprefix(_MARK).encode())
    return bcrypt.checkpw(plain.encode()[:72], hashed.encode())


def needs_rehash(hashed: str) -> bool:
    return not hashed.startswith(_MARK)


# Checked when the email is unknown, so that answer takes as long as a wrong password does.
UNKNOWN_USER_HASH = hash_password(secrets.token_urlsafe(32))


def create_access_token(data: dict, expires_delta: timedelta | None = None) -> str:
    lifetime = expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    claims = {**data, "exp": datetime.now(timezone.utc) + lifetime}
    return jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def read_access_token(token: str) -> tuple[int, float] | None:
    """(user id, expiry as a Unix time), or None if the token is forged, expired or malformed."""
    try:
        claims = jwt.decode(
            token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM],
            options={"require": ["exp", "user_id"]},
        )
    except jwt.InvalidTokenError:
        return None
    user_id = claims["user_id"]
    return (user_id, claims["exp"]) if isinstance(user_id, int) else None


def create_refresh_token() -> str:
    """
    A random lookup key (512 bits), not a JWT: its record in Redis can be deleted, which is
    what makes signing out real.
    """
    return secrets.token_urlsafe(64)


def fingerprint(value: str) -> str:
    """For storing or logging a secret without storing the secret."""
    return hashlib.sha256(value.encode()).hexdigest()
