"""
app/services/aiops_service.py

Watches the AI traces, opens an incident when something is wrong, takes the one safe action
it is allowed to take (send traffic to the other model for a while), and closes the incident
once things are normal again. Runs in the Celery worker; see workers/ops_tasks.py.

Detection is plain statistics, on purpose. A language model only writes the explanation
afterwards: it is slow, can be wrong, and is often the very thing that is broken.
"""

import json
import logging
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from statistics import median

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AIIncident, AuditLog, LLMTrace

logger = logging.getLogger(__name__)

SLO_TARGET = 0.99                      # share of AI requests that must get an answer
FAST_WINDOW = timedelta(minutes=15)
SLOW_WINDOW = timedelta(hours=1)
BASELINE_WINDOW = timedelta(days=7)
BURN_RATE_LIMIT = 10                   # spending the error budget 10x too fast
MIN_EVENTS = 3                         # one or two bad requests are not an incident
MIN_RECENT = 5
MIN_BASELINE = 20
Z_LIMIT = 3.5                          # usual cut-off for the modified z-score
DEMOTE_SECONDS = 600
TRACE_RETENTION = timedelta(days=30)


# ── Statistics ────────────────────────────────────────────────────────────────

def burn_rate(errors: int, total: int, target: float = SLO_TARGET) -> float:
    """1.0 = using the error budget exactly as fast as the target allows."""
    return (errors / total) / (1 - target) if total else 0.0


def robust_z(recent: list[float], baseline: list[float]) -> float:
    """
    How unusual the recent median is, in modified z-scores. Median and MAD instead of mean
    and standard deviation: a few slow requests last week must not hide a problem today.
    """
    centre = median(baseline)
    mad = median(abs(x - centre) for x in baseline)
    spread = max(1.4826 * mad, 0.05 * abs(centre), 1e-9)  # a flat baseline has a MAD of 0
    return (median(recent) - centre) / spread


# ── Detectors ─────────────────────────────────────────────────────────────────

@dataclass
class Finding:
    kind: str
    severity: str
    summary: str
    evidence: dict
    cause: str              # what the rule itself can say, if the AI explanation is unavailable
    demote: str | None = None


def _errors(traces: list[LLMTrace]) -> dict[str, int]:
    return dict(Counter(t.error_type for t in traces if t.error_type).most_common(5))


def detect(traces: list[LLMTrace], now: datetime) -> list[Finding]:
    """`traces` covers the baseline window. Pure function: no database, no clock, no network."""
    # Someone closing the tab says nothing about our health.
    traces = [t for t in traces if t.status != "cancelled"]
    fast = [t for t in traces if t.created_at > now - FAST_WINDOW]
    slow = [t for t in traces if t.created_at > now - SLOW_WINDOW]
    older = [t for t in traces if t.created_at <= now - SLOW_WINDOW]
    main = settings.GEMINI_CHAT_MODEL
    findings: list[Finding] = []

    # 1. Users aren't getting answers. Both windows must burn: the long one proves it isn't a
    #    blip, the short one proves it is still happening.
    failed = [t for t in fast if t.status == "error"]
    fast_burn = burn_rate(len(failed), len(fast))
    slow_burn = burn_rate(sum(t.status == "error" for t in slow), len(slow))
    if len(failed) >= MIN_EVENTS and min(fast_burn, slow_burn) >= BURN_RATE_LIMIT:
        findings.append(Finding(
            "availability", "critical",
            f"{len(failed)} of {len(fast)} AI requests failed in the last 15 minutes.",
            {"failed": len(failed), "total": len(fast), "burn_rate_15m": round(fast_burn, 1),
             "burn_rate_1h": round(slow_burn, 1), "slo_target": SLO_TARGET, "errors": _errors(failed)},
            "Requests failed on every model, so the cause is shared: the Gemini account, its "
            "quota, the network, or search.",
        ))

    # 2. The main model is failing but the backup is hiding it from users.
    rerouted = [t for t in fast if t.primary_failed and t.status == "ok"]
    if len(rerouted) >= MIN_EVENTS and len(rerouted) >= 0.3 * len(fast):
        findings.append(Finding(
            "main_model_failing", "warning",
            f"{main} failed {len(rerouted)} times in 15 minutes; the backup model answered instead.",
            {"rerouted": len(rerouted), "total": len(fast), "main_model": main, "errors": _errors(rerouted)},
            f"{main} is unavailable, over its limit, or retired. Users are still getting answers.",
            demote=main,
        ))

    # 3. Slower or dearer than its own past. Only the main model is compared, because the
    #    backup's normal speed and price are different.
    def series(rows: list[LLMTrace], value: Callable[[LLMTrace], float | None]) -> list[float]:
        return [
            v for t in rows
            if t.kind == "chat" and t.status == "ok" and t.model == main
            and (v := value(t)) is not None
        ]

    checks = [
        ("slow_answers", "Time to first word", "ms", 1.5, lambda t: t.ttft_ms, main,
         "The model or search has slowed down; the size of the requests has its own check."),
        ("high_cost", "Cost per answer", "USD", 2.0, lambda t: t.cost_usd, None,
         "Prompts or answers have grown. Check passage size, chat history length and thinking tokens."),
    ]
    for kind, label, unit, min_ratio, value, demote, cause in checks:
        recent, baseline = series(fast, value), series(older, value)
        if len(recent) < MIN_RECENT or len(baseline) < MIN_BASELINE:
            continue
        z, was, is_now = robust_z(recent, baseline), median(baseline), median(recent)
        # The ratio stops a tiny but consistent change from counting as an incident.
        if z >= Z_LIMIT and is_now >= min_ratio * was:
            findings.append(Finding(
                kind, "warning",
                f"{label} is {is_now / was:.1f}x its normal level.",
                {"recent_median": round(is_now, 6), "normal_median": round(was, 6), "unit": unit,
                 "z_score": round(z, 1), "recent_samples": len(recent), "baseline_samples": len(baseline)},
                cause, demote=demote,
            ))

    # 4. Semantic search is down. Answers still come, but from the weaker standby.
    searched = [t for t in fast if t.retrieval_mode]
    degraded = [t for t in searched if t.retrieval_mode == "keyword"]
    if len(degraded) >= MIN_EVENTS and len(degraded) >= 0.3 * len(searched):
        findings.append(Finding(
            "search_degraded", "warning",
            f"{len(degraded)} of {len(searched)} answers used standby keyword search.",
            {"degraded": len(degraded), "total": len(searched)},
            "Pinecone or the Gemini embedding model is failing or too slow.",
        ))
    return findings


# ── Acting on findings ────────────────────────────────────────────────────────

def _demote(redis, finding: Finding) -> str | None:
    from app.services.llm_router import configured_models, demotion_key

    others = [m for m in configured_models() if m != finding.demote]
    if finding.demote is None or not others:
        return None
    redis.set(demotion_key(finding.demote), finding.kind, ex=DEMOTE_SECONDS)
    return f"Sent traffic to {others[0]} first for {DEMOTE_SECONDS // 60} minutes."


def run_check(db: Session, redis, now: datetime | None = None) -> dict[str, list]:
    """One pass: open, refresh and close incidents. Returns what changed."""
    now = now or datetime.utcnow()
    db.execute(delete(LLMTrace).where(LLMTrace.created_at < now - TRACE_RETENTION))
    db.commit()

    traces = list(db.scalars(select(LLMTrace).where(LLMTrace.created_at > now - BASELINE_WINDOW)))
    findings = {f.kind: f for f in detect(traces, now)}
    open_now = {i.kind: i for i in db.scalars(select(AIIncident).where(AIIncident.resolved_at.is_(None)))}
    opened: list[tuple[int, Finding]] = []
    resolved: list[int] = []

    for kind, finding in findings.items():
        action = _demote(redis, finding)  # repeated while it lasts, so the pause keeps extending
        if incident := open_now.get(kind):
            incident.summary, incident.evidence = finding.summary, finding.evidence
            continue
        incident = AIIncident(
            kind=kind, severity=finding.severity, opened_at=now, summary=finding.summary,
            evidence=finding.evidence, analysis=finding.cause, analysis_by="rules", remediation=action,
        )
        try:
            with db.begin_nested():
                db.add(incident)
        except IntegrityError:
            continue  # another worker opened it first
        if action:
            db.add(AuditLog(action="aiops.reroute", resource_id=incident.id, metadata_={"kind": kind}))
        opened.append((incident.id, finding))
        logger.error("AI incident opened: %s — %s", kind, finding.summary)

    for kind, incident in open_now.items():
        if kind not in findings:
            incident.resolved_at = now
            resolved.append(incident.id)
            logger.info("AI incident resolved: %s", kind)

    db.commit()
    return {"opened": opened, "resolved": resolved}


# ── Explanation ───────────────────────────────────────────────────────────────

def explain(db: Session, incident_id: int, finding: Finding, generate: Callable[[str], tuple[str, str]]) -> None:
    """
    Replace the rule's one-line cause with a fuller explanation. The model sees measurements
    only, never user content, and changes nothing but this text. If it fails, the rule's
    line stays.
    """
    prompt = (
        "You are the on-call engineer for a study app that answers questions with Google Gemini, "
        "Pinecone search and Postgres search. Explain this automatically detected incident in at "
        "most 70 words: the most likely cause, then the first thing to check. Use only the evidence "
        "given and say so if it is not enough. Plain sentences.\n\n"
        f"Problem: {finding.summary}\nEvidence: {json.dumps(finding.evidence)}\n"
        f"What the detection rule suggests: {finding.cause}"
    )
    try:
        text, model = generate(prompt)
    except Exception as exc:
        logger.warning("No AI explanation for incident %d: %s", incident_id, type(exc).__name__)
        return
    incident = db.get(AIIncident, incident_id)
    if incident and text.strip():
        incident.analysis, incident.analysis_by = text.strip()[:1000], model
        db.commit()
