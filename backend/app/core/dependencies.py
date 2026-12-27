"""FastAPI dependencies for who is asking, and from where."""

import ipaddress

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.security import read_access_token
from app.database import get_db
from app.models import User
from app.repositories import user_repository

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="auth/login")


async def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    """The user a Bearer token belongs to. 401 if the token is invalid or they no longer exist."""
    claims = read_access_token(token)
    user = await user_repository.get_by_id(db, claims[0]) if claims else None
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def client_ip(request: Request) -> str | None:
    """The visitor's address, as far as it can be trusted (see CLIENT_IP_HEADER)."""
    header = settings.CLIENT_IP_HEADER
    return (request.headers.get(header) if header else None) or (
        request.client.host if request.client else None
    )


def client_network(request: Request) -> str | None:
    """
    What to count sign-in attempts by: the address, or for IPv6 the /64 block one customer
    gets. None for private addresses, which belong to a proxy and stand for everyone.
    """
    try:
        ip = ipaddress.ip_address(client_ip(request) or "")
    except ValueError:
        return None
    if not ip.is_global:
        return None
    return str(ip) if ip.version == 4 else str(ipaddress.ip_network((ip, 64), strict=False))


async def own_site_only(request: Request) -> None:
    """
    Refuse sign-in, refresh and sign-out requests sent by a page on another website. The
    browser attaches our cookie to those too, and CORS only stops it reading the answer.
    """
    origin = request.headers.get("origin")
    if origin and origin not in settings.ALLOWED_ORIGINS:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Requests from this website aren't allowed.")
