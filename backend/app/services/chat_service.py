"""
app/services/chat_service.py

Chat session business logic: create, list, delete sessions; send messages; SSE streaming.
"""

import asyncio
import json
import logging
from collections.abc import AsyncIterator

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.circuit_breaker import CircuitOpenError
from app.infrastructure.redis_client import get_redis
from app.models import User
from app.repositories import chat_repository
from app.schemas.chat import ChatSessionResponse
from app.services import rag_service, telemetry

logger = logging.getLogger(__name__)

HISTORY_MESSAGES = 10


def _sessions_cache_key(user_id: int) -> str:
    return f"chat_sessions:{user_id}"


async def _invalidate_sessions_cache(user_id: int) -> None:
    try:
        await get_redis().delete(_sessions_cache_key(user_id))
    except Exception as exc:
        logger.warning("Cache invalidation failed (non-fatal): %s", exc)


async def create_session(db: AsyncSession, current_user: User) -> object:
    session = await chat_repository.create_session(db, current_user.id)
    await _invalidate_sessions_cache(current_user.id)
    return session


async def list_sessions(db: AsyncSession, current_user: User) -> list:
    cache_key = _sessions_cache_key(current_user.id)
    try:
        cached = await get_redis().get(cache_key)
        if cached:
            return [ChatSessionResponse(**s) for s in json.loads(cached)]
    except Exception as exc:
        logger.warning("Redis read failed (non-fatal): %s", exc)

    sessions = await chat_repository.list_sessions(db, current_user.id)

    try:
        payload = json.dumps(
            [ChatSessionResponse.model_validate(s).model_dump(mode="json") for s in sessions]
        )
        await get_redis().set(cache_key, payload, ex=60)
    except Exception as exc:
        logger.warning("Redis write failed (non-fatal): %s", exc)

    return sessions


async def delete_session(db: AsyncSession, session_id: int, current_user: User) -> None:
    session = await chat_repository.get_session(db, session_id, current_user.id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    await chat_repository.delete_session(db, session)
    await _invalidate_sessions_cache(current_user.id)


async def get_messages(db: AsyncSession, session_id: int, current_user: User) -> list:
    session = await chat_repository.get_session(db, session_id, current_user.id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")
    return await chat_repository.get_messages(db, session_id)


_background: set[asyncio.Task] = set()


def _keep(task: asyncio.Task) -> None:
    """asyncio only holds weak references to tasks; without this one could vanish mid-write."""
    _background.add(task)
    task.add_done_callback(_background.discard)


def _sse(event: dict) -> str:
    """
    One Server-Sent Event. The payload is JSON so newlines, spaces and backslashes in the
    answer survive intact — escaping newlines by hand turned LaTeX such as \\nabla into a
    line break.
    """
    return f"data: {json.dumps(event)}\n\n"


async def stream_response(
    db: AsyncSession,
    session_id: int,
    content: str,
    current_user: User,
) -> AsyncIterator[str]:
    session = await chat_repository.get_session(db, session_id, current_user.id)
    if not session:
        raise HTTPException(status_code=404, detail="Chat session not found")

    history = [
        {"role": m.role, "content": m.content}
        for m in (await chat_repository.get_messages(db, session_id))[-HISTORY_MESSAGES:]
    ]

    titled = session.title == "New Chat"
    if titled:
        session.title = content[:60].strip()
    await chat_repository.add_message(db, session_id, "user", content)
    await db.commit()
    if titled:
        await _invalidate_sessions_cache(current_user.id)

    user_id = current_user.id

    async def _generate() -> AsyncIterator[str]:
        answer = ""
        sources: list[str] = []
        trace = telemetry.Trace(kind="chat", user_id=user_id)
        try:
            async for event in rag_service.stream_rag_response(content, history, user_id, trace):
                if event["type"] == "token":
                    answer += event["value"]
                else:
                    sources = event["value"]
                yield _sse(event)

            if answer:
                await chat_repository.add_message(db, session_id, "assistant", answer, sources)
                await db.commit()
            else:
                yield _sse({"type": "error", "value": "The AI returned an empty answer. Please try rephrasing."})
        except (asyncio.CancelledError, GeneratorExit):
            trace.status = "cancelled"  # the user closed the tab
            raise
        except CircuitOpenError as exc:
            trace.fail(exc)
            yield _sse({"type": "error", "value": str(exc)})
        except Exception as exc:
            trace.fail(exc)
            # Log the cause; the raw text can contain internal hostnames and key hints.
            logger.exception("SSE stream error for session %d", session_id)
            yield _sse({"type": "error", "value": "The AI service couldn't answer just now. Please try again."})
        finally:
            # A task of its own: this must also finish when the request is being cancelled.
            _keep(asyncio.create_task(telemetry.save(trace)))
        # Not in a `finally`: yielding after the client disconnects raises RuntimeError.
        yield _sse({"type": "done"})

    return _generate()
