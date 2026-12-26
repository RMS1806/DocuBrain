from typing import Optional

from pydantic import BaseModel, ConfigDict

from app.schemas.common import UTCDateTime


class HourPoint(BaseModel):
    hour: UTCDateTime
    requests: int
    errors: int


class ModelUsage(BaseModel):
    model: str
    requests: int
    ttft_p50: Optional[float]
    cost_usd: float


class ModelRoute(BaseModel):
    model: str
    breaker: str           # closed | open | half_open, as seen by the server that answered
    demoted_for: Optional[str]  # the incident kind that demoted it


class Incident(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: str
    severity: str
    opened_at: UTCDateTime
    resolved_at: Optional[UTCDateTime]
    summary: str
    evidence: dict
    analysis: Optional[str]
    analysis_by: Optional[str]
    remediation: Optional[str]


class OpsOverview(BaseModel):
    hours: int
    slo_target_pct: float
    success_pct: Optional[float]      # None when there were no requests
    error_budget_left_pct: Optional[float]
    requests: int
    errors: int
    rerouted: int
    degraded_searches: int
    ttft_p50: Optional[float]
    ttft_p95: Optional[float]
    retrieval_p50: Optional[float]
    retrieval_p95: Optional[float]
    input_tokens: int
    output_tokens: int
    cost_usd: float
    timeline: list[HourPoint]
    models: list[ModelUsage]
    routing: list[ModelRoute]
    incidents: list[Incident]


class Me(BaseModel):
    email: str
    role: str
    permissions: list[str]
