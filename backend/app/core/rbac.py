"""
app/core/rbac.py

Role-Based Access Control (RBAC) policy layer.

All role → permission mappings live here. No other file should hard-code a role string
check: routes ask for a permission with require_permission(), so changing who may do what
is one edit to ROLE_PERMISSIONS.

"admin" is never stored in the database. It comes from the ADMIN_EMAILS setting, so nobody
can become one through the app, and removing an address takes effect on the next restart.
"""

from fastapi import Depends, HTTPException, status

from app.config import settings
from app.core.dependencies import get_current_user
from app.models import User

_STUDY = {"documents:read", "documents:write", "chat:read", "chat:write", "quiz:use"}

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "client": _STUDY,
    "professional": _STUDY,  # accounts from before the app became single-user
    "admin": _STUDY | {"ops:read", "ops:manage"},
}


def role_of(user: User) -> str:
    if (user.email or "").lower() in settings.ADMIN_EMAILS:
        return "admin"
    # Unknown or empty roles in old rows get the ordinary one, never more.
    return user.role if user.role in ("client", "professional") else "client"


def permissions_of(user: User) -> set[str]:
    return ROLE_PERMISSIONS[role_of(user)]


def require_permission(permission: str):
    """FastAPI dependency: returns the user, or answers 403 if their role lacks the permission."""

    async def _enforce(current_user: User = Depends(get_current_user)) -> User:
        if permission not in permissions_of(current_user):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You don't have permission to do that.",
            )
        return current_user

    return _enforce
