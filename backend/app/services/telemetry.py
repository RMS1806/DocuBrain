"""
app/services/telemetry.py

One trace per AI request: how long each stage took, which model answered, tokens, cost and
outcome. The AI Ops screen and the incident detector both read these rows.

Never store questions, answers or raw exception text here — operators can read traces, and
exception text can hold user content and key hints.
"""

import logging
import time
from contextvars import ContextVar
from dataclasses import dataclass, field

import anyio

from app.core.logging import correlation_id
from app.database import AsyncSessionLocal
from app.infrastructure.redis_client import get_redis
from app.models import LLMTrace

logger = logging.getLogger(__name__)

# USD per million tokens (input, output), from ai.google.dev/gemini-api/docs/pricing on
# 2026-12-27. The free tier costs nothing: this is what the same traffic would cost when paid.
PRICES: dict[str, tuple[float, float]] = {
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "gemini-3.1-flash-lite": (0.25, 1.50),
}

CHECK_INTERVAL_SECONDS = 60


def estimate_cost(model: str | None, input_tokens: int | None, output_tokens: int | None) -> float | None:
    price = PRICES.get(model or "")
    if price is None or input_tokens is None:
        return None  # unknown is better than a made-up number
    return (input_tokens * price[0] + (output_tokens or 0) * price[1]) / 1_000_000


def error_label(exc: BaseException) -> str:
    """'ClientError 429' — enough to diagnose with, nothing private."""
    code = getattr(exc, "code", None)
    return f"{type(exc).__name__} {code}" if isinstance(code, int) else type(exc).__name__


@dataclass
class Trace:
    kind: str
    user_id: int | None
    status: str = "ok"
    model: str | None = None
    models: list[str] = field(default_factory=list)  # models to try, in order
    primary_failed: bool = False
    retrieval_mode: str | None = None
    retrieval_ms: int | None = None
    ttft_ms: int | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    error_type: str | None = None
    started: float = field(default_factory=time.perf_counter)

    def elapsed_ms(self) -> int:
        return round((time.perf_counter() - self.started) * 1000)

    def first_token(self) -> None:
        if self.ttft_ms is None:
            self.ttft_ms = self.elapsed_ms()

    def usage(self, metadata) -> None:
        if metadata is None:
            return
        self.input_tokens = metadata.prompt_token_count
        # Thinking tokens are billed as output.
        self.output_tokens = (metadata.candidates_token_count or 0) + (metadata.thoughts_token_count or 0)

    def fail(self, exc: BaseException) -> None:
        self.status = "error"
        self.error_type = error_label(exc)


# Lets code deep in the call chain (including worker threads) add to the current request's trace.
current_trace: ContextVar[Trace | None] = ContextVar("llm_trace", default=None)


async def save(trace: Trace) -> None:
    """Store the trace, then ask the worker to look for trouble. Never raises."""
    total_ms = trace.elapsed_ms()
    try:
        async with AsyncSessionLocal() as db:
            db.add(LLMTrace(
                user_id=trace.user_id,
                correlation_id=correlation_id.get(),
                kind=trace.kind,
                status=trace.status,
                model=trace.model,
                primary_failed=trace.primary_failed,
                retrieval_mode=trace.retrieval_mode,
                retrieval_ms=trace.retrieval_ms,
                ttft_ms=trace.ttft_ms,
                total_ms=total_ms,
                input_tokens=trace.input_tokens,
                output_tokens=trace.output_tokens,
                cost_usd=estimate_cost(trace.model, trace.input_tokens, trace.output_tokens),
                error_type=trace.error_type,
            ))
            await db.commit()
    except Exception as exc:
        logger.error("Could not save AI trace: %s", exc)
        return
    await request_health_check()


async def request_health_check() -> None:
    """
    Queue an incident check, at most once a minute across every API instance.

    Driven by traffic rather than a timer: with no requests there is nothing new to detect,
    and an idle free-tier server would burn its Redis quota on an empty schedule.
    """
    from app.workers.ops_tasks import check_ai_health  # imports Celery; avoid a cycle

    try:
        if await get_redis().set("ops:check_lock", "1", nx=True, ex=CHECK_INTERVAL_SECONDS):
            await anyio.to_thread.run_sync(lambda: check_ai_health.apply_async(retry=False))
    except Exception as exc:
        logger.warning("Could not queue the AI health check: %s", exc)
