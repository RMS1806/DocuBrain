"""
app/services/llm_router.py

Decides which Gemini model answers, and moves to the next one when it can't.

Each model has its own circuit breaker, so a broken main model is skipped at once instead of
being waited for on every request. The incident detector can also demote a model for a while
(see aiops_service); that decision lives in Redis so every API instance follows it.
"""

import asyncio
import logging
from collections.abc import AsyncIterator

from google.genai import types

from app.config import settings
from app.core.circuit_breaker import CircuitBreaker
from app.infrastructure.gemini_client import get_chat_client, get_gemini_client
from app.infrastructure.redis_client import get_redis
from app.services.telemetry import Trace

logger = logging.getLogger(__name__)

FIRST_WORD_TIMEOUT = 15.0  # seconds; normal is under 2, so by now the model is stuck

_breakers: dict[str, CircuitBreaker] = {}


def model_breaker(model: str) -> CircuitBreaker:
    if model not in _breakers:
        _breakers[model] = CircuitBreaker(name=model, failure_threshold=3, recovery_timeout=60.0)
    return _breakers[model]


def configured_models() -> list[str]:
    """Main model first, without repeats."""
    return list(dict.fromkeys([settings.GEMINI_CHAT_MODEL, settings.GEMINI_FALLBACK_MODEL]))


def demotion_key(model: str) -> str:
    return f"ops:demoted:{model}"


async def models_to_try() -> list[str]:
    """Demoted models go last rather than away: a poor model still beats no answer."""
    models = configured_models()
    if len(models) < 2:
        return models
    try:
        demoted = await get_redis().mget([demotion_key(m) for m in models])
    except Exception as exc:
        logger.warning("Could not read model routing (using defaults): %s", exc)
        return models
    order = dict(zip(models, demoted, strict=True))
    return sorted(models, key=lambda m: bool(order[m]))  # sorted() is stable


def _note_failure(trace: Trace, model: str, exc: Exception) -> None:
    if model == settings.GEMINI_CHAT_MODEL:
        trace.primary_failed = True
    trace.fail(exc)  # cleared again if the next model answers
    logger.warning("Model %s failed (%s)", model, trace.error_type)


def _answered(trace: Trace, model: str) -> None:
    trace.model = model
    trace.status = "ok"
    if not trace.primary_failed:
        trace.error_type = None


async def _open_stream(model: str, prompt: str):
    """Start a stream and wait for its first text, so an early failure can still be rerouted."""
    stream = await get_chat_client().aio.models.generate_content_stream(
        model=model, contents=prompt, config=types.GenerateContentConfig(temperature=0.7)
    )
    async for chunk in stream:
        if chunk.text:
            return chunk, stream
    raise ValueError("The model returned no text")


async def stream_text(prompt: str, trace: Trace) -> AsyncIterator[str]:
    """
    Stream an answer from the first model that works.

    Switching is only possible before the first word: after that the user has already seen
    part of an answer, and a second model would start a different one.
    """
    trace.models = await models_to_try()
    last_error: Exception | None = None
    for model in trace.models:
        try:
            first, stream = await model_breaker(model).call(
                lambda m=model: asyncio.wait_for(_open_stream(m, prompt), FIRST_WORD_TIMEOUT)
            )
        except Exception as exc:
            _note_failure(trace, model, exc)
            last_error = exc
            continue

        _answered(trace, model)
        trace.first_token()
        trace.usage(first.usage_metadata)
        yield first.text
        async for chunk in stream:
            trace.usage(chunk.usage_metadata)
            if chunk.text:
                yield chunk.text
        return

    raise last_error or RuntimeError("No chat model is configured")


def generate_json(prompt: str, trace: Trace | None = None) -> str:
    """Blocking, for worker threads. Returns the raw JSON text from the first model that works."""
    trace = trace or Trace(kind="other", user_id=None)
    last_error: Exception | None = None
    for model in trace.models or configured_models():
        try:
            response = get_gemini_client().models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json", temperature=0.7
                ),
            )
            if not response.text:
                raise ValueError("Gemini returned no text (blocked or cut off)")
        except Exception as exc:
            _note_failure(trace, model, exc)
            last_error = exc
            continue
        _answered(trace, model)
        trace.usage(response.usage_metadata)
        return response.text
    raise last_error or RuntimeError("No chat model is configured")
