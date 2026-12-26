"""
app/workers/ops_tasks.py

Background work for search and AI operations, on the same Celery worker as PDF processing.
"""

from celery.signals import worker_ready
from celery.utils.log import get_task_logger
import redis as redis_sync
from google.genai import types
from sqlalchemy import select

from app.config import settings
from app.database import SessionLocal
from app.infrastructure.gemini_client import get_chat_client
from app.infrastructure.redis_client import normalise_redis_url
from app.models import Document, DocumentChunk
from app.services import aiops_service, llm_router, rag_service
from app.workers.document_worker import celery_app

logger = get_task_logger(__name__)


def _generate_explanation(prompt: str) -> tuple[str, str]:
    # Backup model first: if there's an incident, the main one may well be the reason.
    error: Exception | None = None
    for model in reversed(llm_router.configured_models()):
        try:
            reply = get_chat_client().models.generate_content(
                model=model, contents=prompt, config=types.GenerateContentConfig(temperature=0.2)
            )
            if reply.text:
                return reply.text, model
        except Exception as exc:
            error = exc
    raise error or RuntimeError("no explanation")


@celery_app.task(expires=120)
def check_ai_health() -> None:
    with (
        SessionLocal() as db,
        redis_sync.from_url(normalise_redis_url(settings.REDIS_URL), socket_timeout=5) as redis,
    ):
        changes = aiops_service.run_check(db, redis)
        for incident_id, finding in changes["opened"]:
            aiops_service.explain(db, incident_id, finding, _generate_explanation)


@celery_app.task
def backfill_chunks() -> None:
    """
    Copy passages of documents uploaded before keyword search existed from Pinecone into
    Postgres. Does nothing once every document has its copy.
    """
    with SessionLocal() as db:
        missing = db.execute(
            select(Document.id, Document.user_id)
            .where(Document.status.in_(("ready", "completed")))
            .where(~select(DocumentChunk.id).where(DocumentChunk.document_id == Document.id).exists())
        ).all()
    for doc_id, user_id in missing:
        try:
            chunks = rag_service.fetch_chunks(doc_id, user_id)
            if chunks and rag_service.save_chunks(doc_id, user_id, chunks):
                logger.info("Keyword search now covers doc_id=%d (%d passages)", doc_id, len(chunks))
        except Exception as exc:
            logger.warning("Could not copy passages of doc_id=%d: %s", doc_id, exc)


@worker_ready.connect
def _on_worker_ready(**_) -> None:
    try:
        backfill_chunks.apply_async(retry=False)
    except Exception as exc:
        logger.warning("Could not queue the passage backfill: %s", exc)


__all__ = ["backfill_chunks", "check_ai_health"]
