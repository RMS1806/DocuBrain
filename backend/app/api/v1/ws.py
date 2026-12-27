"""
app/api/v1/ws.py

WebSocket endpoint for real-time push notifications.

Auth: the first message must be the access token (browsers can't set an Authorization
      header here, and a token in the address would end up in server logs). The connection
      ends when that token expires; the browser then reconnects with a fresh one.

Pattern:
  Two concurrent asyncio tasks run for each connected client:
    1. forward_messages — subscribes to Redis pub/sub channel for this user,
       pushes every arriving message to the WebSocket.
    2. watch_disconnect — reads incoming frames to detect client-side close.

  asyncio.wait(FIRST_COMPLETED) means whichever task ends first (client
  disconnects OR Redis fails) tears down the other and cleans up — no zombies.

Redis channel format:  "doc:ready:{user_id}"
Message payload:
  {"type": "document.ready", "document_id": 5, "filename": "notes.pdf", "status": "ready", "detail": null}
  "document.failed" has the same shape, with the reason in "detail".
"""

import asyncio
import logging
import time
from collections import Counter

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from app.config import settings
from app.core.security import read_access_token
from app.infrastructure.redis_client import get_pubsub_redis

logger = logging.getLogger(__name__)
router = APIRouter(tags=["websocket"])


TOKEN_WAIT = 10         # seconds to send the token in
MAX_PER_USER = 10       # open connections: tabs and devices of one person
_open: Counter[int] = Counter()


@router.websocket("/ws/notifications")
async def websocket_notifications(websocket: WebSocket):
    # ── 1. Who is this? ───────────────────────────────────────────────────────
    origin = websocket.headers.get("origin")
    if origin and origin not in settings.ALLOWED_ORIGINS:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    await websocket.accept()
    try:
        claims = read_access_token(await asyncio.wait_for(websocket.receive_text(), TOKEN_WAIT))
    except (TimeoutError, KeyError):  # silence, or a binary frame
        claims = None
    except WebSocketDisconnect:
        return
    if claims is None or _open[claims[0]] >= MAX_PER_USER:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    user_id, expires_at = claims
    _open[user_id] += 1
    try:
        await _serve(websocket, user_id, expires_at)
    finally:
        _open[user_id] -= 1
        if not _open[user_id]:
            del _open[user_id]


async def _serve(websocket: WebSocket, user_id: int, expires_at: float) -> None:
    logger.info("WebSocket opened for user_id=%d", user_id)

    # ── 2. Subscribe to this user's Redis pub/sub channel ────────────────────
    # A separate client: get_redis() has a 2 s read timeout, which would end every idle
    # subscription after 2 seconds.
    pubsub = get_pubsub_redis().pubsub()
    channel = f"doc:ready:{user_id}"
    await pubsub.subscribe(channel)

    # ── 3. Run two concurrent tasks ───────────────────────────────────────────

    async def forward_messages() -> None:
        """Listen on Redis, push each message to the browser."""
        async for message in pubsub.listen():
            if message["type"] == "message":
                # decode_responses=True → data is already a str
                await websocket.send_text(message["data"])

    async def watch_disconnect() -> None:
        """Consume incoming frames (text or binary) until the client closes."""
        while (await websocket.receive())["type"] != "websocket.disconnect":
            pass

    done: set[asyncio.Task] = set()
    forward_task = asyncio.create_task(forward_messages())
    disconnect_task = asyncio.create_task(watch_disconnect())

    try:
        # Until either task finishes (client disconnects or Redis errors) or the token expires
        done, _ = await asyncio.wait(
            {forward_task, disconnect_task},
            return_when=asyncio.FIRST_COMPLETED,
            timeout=max(0, expires_at - time.time()),
        )
    finally:
        client_left = disconnect_task.done()
        forward_task.cancel()
        disconnect_task.cancel()
        results = await asyncio.gather(forward_task, disconnect_task, return_exceptions=True)
        for result in results:
            if isinstance(result, Exception):
                logger.warning("WebSocket for user_id=%d ended: %r", user_id, result)
        await pubsub.aclose()  # also unsubscribes
        if not client_left:
            await websocket.close(code=status.WS_1011_INTERNAL_ERROR if done else status.WS_1000_NORMAL_CLOSURE)
        logger.info("WebSocket closed for user_id=%d", user_id)
