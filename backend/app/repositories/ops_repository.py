from datetime import datetime

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AIIncident, LLMTrace

T = LLMTrace


def _percentile(q: float, column, *conditions):
    return func.percentile_cont(q).within_group(column).filter(column.is_not(None), *conditions)


async def summary(db: AsyncSession, since: datetime) -> dict:
    ok = T.status == "ok"
    generated = (ok, T.kind == "chat")
    row = (await db.execute(
        select(
            func.count().label("requests"),
            func.count().filter(T.status == "error").label("errors"),
            func.count().filter(T.primary_failed, ok).label("rerouted"),
            func.count().filter(T.retrieval_mode == "keyword").label("degraded_searches"),
            _percentile(0.5, T.ttft_ms, *generated).label("ttft_p50"),
            _percentile(0.95, T.ttft_ms, *generated).label("ttft_p95"),
            _percentile(0.5, T.retrieval_ms).label("retrieval_p50"),
            _percentile(0.95, T.retrieval_ms).label("retrieval_p95"),
            func.coalesce(func.sum(T.input_tokens), 0).label("input_tokens"),
            func.coalesce(func.sum(T.output_tokens), 0).label("output_tokens"),
            func.coalesce(func.sum(T.cost_usd), 0.0).label("cost_usd"),
        ).where(T.created_at > since, T.status != "cancelled")
    )).one()
    return dict(row._mapping)


async def hourly(db: AsyncSession, since: datetime) -> list[dict]:
    hour = func.date_trunc("hour", T.created_at).label("hour")
    rows = await db.execute(
        select(
            hour,
            func.count().label("requests"),
            func.sum(case((T.status == "error", 1), else_=0)).label("errors"),
        ).where(T.created_at > since, T.status != "cancelled").group_by(hour).order_by(hour)
    )
    return [dict(r._mapping) for r in rows]


async def by_model(db: AsyncSession, since: datetime) -> list[dict]:
    rows = await db.execute(
        select(
            T.model, func.count().label("requests"),
            _percentile(0.5, T.ttft_ms).label("ttft_p50"),
            func.coalesce(func.sum(T.cost_usd), 0.0).label("cost_usd"),
        ).where(T.created_at > since, T.model.is_not(None)).group_by(T.model).order_by(func.count().desc())
    )
    return [dict(r._mapping) for r in rows]


async def recent_incidents(db: AsyncSession, limit: int = 20) -> list[AIIncident]:
    result = await db.scalars(
        select(AIIncident)
        .order_by(AIIncident.resolved_at.is_not(None), AIIncident.opened_at.desc())
        .limit(limit)
    )
    return list(result)


async def get_incident(db: AsyncSession, incident_id: int) -> AIIncident | None:
    return await db.get(AIIncident, incident_id)
