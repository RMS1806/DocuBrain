from datetime import datetime, timedelta

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rbac import require_permission
from app.database import get_db, get_read_db
from app.infrastructure.redis_client import get_redis
from app.models import User
from app.repositories import ops_repository
from app.schemas.common import RowId
from app.schemas.ops import Incident, OpsOverview
from app.services import audit_service, llm_router, telemetry
from app.services.aiops_service import SLO_TARGET

router = APIRouter(prefix="/ops", tags=["ops"])


async def _routing() -> list[dict]:
    models = await llm_router.models_to_try()
    try:
        reasons = await get_redis().mget([llm_router.demotion_key(m) for m in models])
    except Exception:
        reasons = [None] * len(models)
    return [
        {"model": m, "breaker": llm_router.model_breaker(m).state.value, "demoted_for": reason}
        for m, reason in zip(models, reasons, strict=True)
    ]


@router.get("/overview", response_model=OpsOverview)
async def overview(
    background_tasks: BackgroundTasks,
    hours: int = Query(24, ge=1, le=168),
    _: User = Depends(require_permission("ops:read")),
    db: AsyncSession = Depends(get_read_db),
):
    since = datetime.utcnow() - timedelta(hours=hours)
    stats = await ops_repository.summary(db, since)
    total, errors = stats["requests"], stats["errors"]
    error_rate = errors / total if total else None
    # Incidents close when a check finds them gone; without traffic, looking is what triggers one.
    background_tasks.add_task(telemetry.request_health_check)
    return {
        **stats,
        "hours": hours,
        "slo_target_pct": SLO_TARGET * 100,
        "success_pct": None if error_rate is None else round((1 - error_rate) * 100, 2),
        "error_budget_left_pct": (
            None if error_rate is None else round(max(0.0, 1 - error_rate / (1 - SLO_TARGET)) * 100, 1)
        ),
        "timeline": await ops_repository.hourly(db, since),
        "models": await ops_repository.by_model(db, since),
        "routing": await _routing(),
        "incidents": await ops_repository.recent_incidents(db),
    }


@router.post("/incidents/{incident_id}/resolve", response_model=Incident)
async def resolve_incident(
    incident_id: RowId,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permission("ops:manage")),
    db: AsyncSession = Depends(get_db),
):
    """Close an incident by hand. The detector opens a new one if the problem is still there."""
    incident = await ops_repository.get_incident(db, incident_id)
    if incident is None:
        raise HTTPException(status_code=404, detail="Incident not found")
    if incident.resolved_at is None:
        incident.resolved_at = datetime.utcnow()
        await db.commit()
        background_tasks.add_task(
            audit_service.log, user_id=current_user.id,
            action=audit_service.Action.INCIDENT_RESOLVE, resource_id=incident_id,
        )
    return incident
