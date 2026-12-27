"""
app/workers/document_worker.py

Celery background worker for PDF processing.
Purposefully synchronous — Celery runs in its own OS process with no event loop.

Connection discipline: each DB interaction uses its own short-lived session that
is closed before any slow I/O (S3 download, Gemini API, Pinecone upsert) begins.
This prevents the sync psycopg2 connection from timing out while waiting on
external APIs that can take 30-90 seconds for large PDFs.

Failure policy: a file we can never read (corrupt, password-protected, scanned images)
fails at once with an explanation. Anything else is retried, and the document stays
"processing" until the last attempt — it never flickers to "failed" and back.
"""

import io
import json

import pypdf
import redis as redis_sync
from celery import Celery
from celery.exceptions import SoftTimeLimitExceeded
from celery.utils.log import get_task_logger
from pypdf.errors import PyPdfError

from app import models
from app.config import settings
from app.core.tls import verified_redis_url
from app.database import SessionLocal
from app.infrastructure.gemini_client import is_quota_error
from app.infrastructure.redis_client import normalise_redis_url
from app.infrastructure.s3 import download_bytes_from_s3, get_s3_client
from app.services.rag_service import add_to_vector_store, delete_from_vector_store

logger = get_task_logger(__name__)


BROKER_URL = verified_redis_url(normalise_redis_url(settings.CELERY_BROKER_URL))

celery_app = Celery(
    "docubrain", broker=BROKER_URL, backend=BROKER_URL, include=["app.workers.ops_tasks"]
)
celery_app.conf.update(
    broker_connection_retry_on_startup=True,
    broker_connection_max_retries=20,
    task_acks_late=True,
    task_ignore_result=True,  # status lives in the documents table; nobody reads results
    worker_prefetch_multiplier=1,
    task_track_started=True,
    # A file built to keep the parser busy must not hold up everyone else's.
    task_soft_time_limit=600,
    task_time_limit=660,
)

MAX_PAGES = 3000
MAX_TEXT = 6_000_000  # characters; a 1000-page textbook has about 3 million


class UnreadablePdfError(Exception):
    """The file can never be processed, so retrying is pointless. Message is user-facing."""


def docs_cache_key(user_id: int) -> str:
    return f"docs:{user_id}"


def _publish_status(user_id: int, doc_id: int, filename: str, status: str, detail: str | None = None) -> None:
    """
    Drop the cached document list, then push a notification to the FastAPI WebSocket
    layer via Redis Pub/Sub. In that order: the browser refetches as soon as the push
    arrives, and must not be served the old status from the cache.
    Failure is non-fatal — the status is already saved in the database.
    """
    try:
        with redis_sync.from_url(
            normalise_redis_url(settings.REDIS_URL), decode_responses=True, socket_timeout=5
        ) as r:
            r.delete(docs_cache_key(user_id))
            if status in ("ready", "failed"):
                r.publish(f"doc:ready:{user_id}", json.dumps({
                    "type": f"document.{status}",
                    "document_id": doc_id,
                    "filename": filename,
                    "status": status,
                    "detail": detail,
                }))
    except Exception as exc:
        logger.warning("Failed to publish document status: %s", exc)


def _set_doc_status(doc_id: int, status: str, summary: str | None = None) -> bool:
    """Open a fresh session, update status, close. Returns False if the row is gone."""
    with SessionLocal() as db:
        doc = db.get(models.Document, doc_id)
        if doc is None:
            return False
        doc.status = status
        if summary is not None:
            doc.summary = summary
        db.commit()
        return True


def extract_pdf_text(pdf_bytes: bytes) -> str:
    try:
        reader = pypdf.PdfReader(io.BytesIO(pdf_bytes))
        if reader.is_encrypted and not reader.decrypt(""):
            raise UnreadablePdfError("This PDF is password-protected.")
        if len(reader.pages) > MAX_PAGES:
            raise UnreadablePdfError(f"This PDF has more than {MAX_PAGES} pages. Please split it up.")
        parts, size = [], 0
        for page in reader.pages:
            parts.append(page.extract_text() or "")
            size += len(parts[-1])
            if size > MAX_TEXT:
                raise UnreadablePdfError("This PDF has too much text in it. Please split it up.")
        text = "\n".join(parts)
    except (PyPdfError, RecursionError) as exc:
        raise UnreadablePdfError("This PDF is damaged and can't be read.") from exc

    # Postgres text columns reject NUL; lone surrogates can't be encoded as UTF-8.
    text = text.replace("\x00", "").encode("utf-8", "ignore").decode("utf-8")
    if not text.strip():
        raise UnreadablePdfError("No text found. Scanned or image-only PDFs aren't supported.")
    return text


@celery_app.task(bind=True, max_retries=3, default_retry_delay=10)
def process_document_task(self, doc_id: int):
    """Download PDF from S3, extract text, chunk+embed via Gemini, upsert to Pinecone."""
    logger.info("Processing document ID %d", doc_id)
    user_id: int | None = None
    filename = ""

    try:
        # ── Step 1: Read metadata, mark processing — session closed before slow I/O ──
        with SessionLocal() as db:
            doc = db.get(models.Document, doc_id)
            if doc is None:
                logger.info("Document ID %d no longer exists — nothing to do.", doc_id)
                return
            minio_path, filename, user_id = doc.minio_path, doc.filename, doc.user_id
            doc.status = "processing"
            db.commit()
        _publish_status(user_id, doc_id, filename, "processing")

        # ── Step 2: Slow I/O — no DB connection held ─────────────────────────────────
        pdf_data = download_bytes_from_s3(get_s3_client(), settings.S3_BUCKET_NAME, minio_path)
        full_text = extract_pdf_text(pdf_data)
        add_to_vector_store(
            text=full_text,
            metadata={"source": filename, "doc_id": doc_id, "user_id": user_id},
        )

        # ── Step 3: Mark ready ───────────────────────────────────────────────────────
        summary = full_text.strip()
        if len(summary) > 200:
            summary = summary[:200].strip() + "…"
        if not _set_doc_status(doc_id, "ready", summary):
            # Deleted while we were working: don't leave its text searchable.
            logger.info("Document %d was deleted during processing — removing its vectors.", doc_id)
            delete_from_vector_store(doc_id)
            return

    except (UnreadablePdfError, SoftTimeLimitExceeded) as exc:
        if isinstance(exc, SoftTimeLimitExceeded):
            exc = UnreadablePdfError("This PDF took too long to read. Please split it up or save it again.")
        logger.warning("doc_id=%d can't be processed: %s", doc_id, exc)
        _set_doc_status(doc_id, "failed", str(exc))
        _publish_status(user_id, doc_id, filename, "failed", str(exc))
        return

    except Exception as exc:
        if self.request.retries < self.max_retries:
            # Gemini quota is per minute, so wait for the window to reset.
            countdown = 60 if is_quota_error(exc) else self.default_retry_delay
            logger.warning(
                "doc_id=%d attempt %d failed, retrying in %ds: %s",
                doc_id, self.request.retries + 1, countdown, exc,
            )
            raise self.retry(exc=exc, countdown=countdown)

        logger.exception("Giving up on doc_id=%d after %d attempts", doc_id, self.request.retries + 1)
        detail = "Processing failed. Please delete this document and upload it again."
        if user_id is not None:
            _set_doc_status(doc_id, "failed", detail)
            _publish_status(user_id, doc_id, filename, "failed", detail)
        raise

    logger.info("Finished processing document %s", filename)
    _publish_status(user_id, doc_id, filename, "ready")
