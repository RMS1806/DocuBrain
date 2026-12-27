from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.dependencies import client_ip, get_current_user, own_site_only
from app.core.rate_limiter import count_sign_in, limit_sign_ups, sign_in_succeeded
from app.core.rbac import permissions_of, role_of
from app.database import get_db
from app.models import User
from app.schemas.auth import Token, UserCreate
from app.schemas.ops import Me
from app.services import audit_service, auth_service

router = APIRouter(prefix="/auth", tags=["auth"], dependencies=[Depends(own_site_only)])

_REFRESH_COOKIE = "refresh_token"
_REFRESH_MAX_AGE = settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60


def _set_refresh_cookie(response: Response, token: str) -> None:
    """
    Attach the refresh token as an httpOnly cookie.
    - httponly=True  : JS cannot read it (XSS protection)
    - secure=True    : only sent over HTTPS (False in dev so localhost works)
    - samesite       : "none" for cross-origin prod; "lax" for same-origin dev
    - path="/auth"   : browser only sends this cookie to /auth/* routes
    """
    is_prod = settings.is_production
    response.set_cookie(
        key=_REFRESH_COOKIE,
        value=token,
        httponly=True,
        secure=is_prod,
        samesite="none" if is_prod else "lax",
        max_age=_REFRESH_MAX_AGE,
        path="/auth",
    )


@router.post("/register", response_model=Token, status_code=status.HTTP_201_CREATED)
async def register(
    request: Request,
    user: UserCreate,
    response: Response,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(limit_sign_ups),
):
    access_token, refresh_token, user_id = await auth_service.register_user(
        db, user.email, user.password
    )
    _set_refresh_cookie(response, refresh_token)
    background_tasks.add_task(
        audit_service.log,
        user_id=user_id,
        action=audit_service.Action.AUTH_LOGIN,
        metadata={"event": "register"},
        ip_address=client_ip(request),
    )
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/login", response_model=Token)
async def login(
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: AsyncSession = Depends(get_db),
):
    counters = await count_sign_in(request, form_data.username)
    access_token, refresh_token, user_id = await auth_service.login_user(
        db, form_data.username, form_data.password
    )
    await sign_in_succeeded(counters)
    _set_refresh_cookie(response, refresh_token)
    background_tasks.add_task(
        audit_service.log,
        user_id=user_id,
        action=audit_service.Action.AUTH_LOGIN,
        ip_address=client_ip(request),
    )
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/refresh", response_model=Token)
async def refresh(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    """
    Silently exchange an expiring access token for a fresh one.
    The browser sends the httpOnly cookie automatically — no JS involvement.
    """
    old_token = request.cookies.get(_REFRESH_COOKIE)
    if not old_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No refresh token present",
        )

    access_token, new_refresh_token = await auth_service.refresh_tokens(
        db, old_token
    )
    _set_refresh_cookie(response, new_refresh_token)
    return {"access_token": access_token, "token_type": "bearer"}


@router.get("/me", response_model=Me)
async def me(current_user: User = Depends(get_current_user)):
    """Who is signed in and what they may do, so the app only shows screens they can use."""
    return {
        "email": current_user.email,
        "role": role_of(current_user),
        "permissions": sorted(permissions_of(current_user)),
    }


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(request: Request, response: Response, background_tasks: BackgroundTasks):
    """
    Revoke the refresh token immediately (deletes from Redis) and clear the cookie.
    The access token remains valid until its 15-min expiry — acceptable trade-off.
    """
    token = request.cookies.get(_REFRESH_COOKIE)
    if token:
        user_id = await auth_service.logout(token)
        if user_id is not None:
            background_tasks.add_task(
                audit_service.log,
                user_id=user_id,
                action=audit_service.Action.AUTH_LOGOUT,
                ip_address=client_ip(request),
            )
    # Must repeat the attributes it was set with: browsers ignore a cross-site cookie
    # change that isn't SameSite=None; Secure.
    is_prod = settings.is_production
    response.delete_cookie(
        _REFRESH_COOKIE,
        path="/auth",
        httponly=True,
        secure=is_prod,
        samesite="none" if is_prod else "lax",
    )
