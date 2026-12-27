"""
app/services/document_service.py

Document upload, listing, and deletion business logic.
S3 and vector store operations live here; the controller just calls these.
"""

import json
import logging
import re
import uuid

import anyio
from fastapi import HTTPException
from minio.error import S3Error
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.circuit_breaker import s3_breaker
from app.infrastructure.redis_client import get_redis
from app.infrastructure.s3 import (
    delete_from_s3,
    download_bytes_from_s3,
    get_s3_client,
    upload_bytes_to_s3,
)
from app.models import Document, User
from app.repositories import document_repository
from app.schemas.document import DocumentResponse
from app.services import rag_service
from app.workers.document_worker import docs_cache_key, process_document_task

logger = logging.getLogger(__name__)


async def _invalidate_docs_cache(user_id: int) -> None:
    try:
        await get_redis().delete(docs_cache_key(user_id))
    except Exception as exc:
        logger.warning("Cache invalidation failed (non-fatal): %s", exc)


async def upload_document(
    db: AsyncSession,
    filename: str,
    content: bytes,
    current_user: User,
) -> Document:
    # Object keys only need to be unique; keep a readable, safe version of the name.
    s3_key = f"{uuid.uuid4()}_{re.sub(r'[^A-Za-z0-9._-]+', '_', filename)}"

    try:
        await s3_breaker.call(
            lambda: anyio.to_thread.run_sync(
                lambda: upload_bytes_to_s3(
                    get_s3_client(), settings.S3_BUCKET_NAME, s3_key, content, "application/pdf"
                )
            )
        )
    except Exception as exc:
        logger.error("Upload to object storage failed: %s", exc)
        raise HTTPException(
            status_code=503, detail="File storage is unavailable. Please try again in a moment."
        ) from exc

    doc = await document_repository.create_document(
        db,
        filename=filename,
        minio_path=s3_key,
        content_type="application/pdf",
        file_size=len(content),
        user_id=current_user.id,
    )

    try:
        # retry=False: fail now rather than block the request while the broker is down.
        await anyio.to_thread.run_sync(
            lambda: process_document_task.apply_async((doc.id,), retry=False)
        )
    except Exception as exc:
        # No job means the document would sit on "pending" forever — undo the upload.
        logger.error("Could not queue doc_id=%d for processing: %s", doc.id, exc)
        await _delete_object(s3_key)
        await document_repository.delete_document(db, doc)
        raise HTTPException(
            status_code=503, detail="Document processing is unavailable. Please try again in a moment."
        ) from exc

    await _invalidate_docs_cache(current_user.id)
    return doc


async def list_documents(
    db: AsyncSession,
    current_user: User,
    skip: int,
    limit: int,
) -> list[DocumentResponse]:
    cache_key = docs_cache_key(current_user.id)
    cacheable = skip == 0 and limit == 100

    if cacheable:
        try:
            cached = await get_redis().get(cache_key)
            if cached:
                return [DocumentResponse(**d) for d in json.loads(cached)]
        except Exception as exc:
            logger.warning("Redis read failed (non-fatal): %s", exc)

    docs = [
        DocumentResponse.model_validate(d)
        for d in await document_repository.get_by_user(db, current_user.id, skip, limit)
    ]

    # Only cache settled lists. While a document is being processed the worker changes
    # its status at any moment, and a stale copy would hide that from the user.
    if cacheable and all(d.status in ("ready", "failed") for d in docs):
        try:
            payload = json.dumps([d.model_dump(mode="json") for d in docs])
            await get_redis().set(cache_key, payload, ex=30)
        except Exception as exc:
            logger.warning("Redis write failed (non-fatal): %s", exc)

    return docs


async def _own_document(db: AsyncSession, doc_id: int, current_user: User) -> Document:
    doc = await document_repository.get_by_id(db, doc_id)
    if not doc or doc.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


async def read_file(db: AsyncSession, doc_id: int, current_user: User) -> bytes:
    """The original PDF, for its owner only."""
    key = (await _own_document(db, doc_id, current_user)).minio_path

    def download() -> bytes | None:
        try:
            return download_bytes_from_s3(get_s3_client(), settings.S3_BUCKET_NAME, key)
        except S3Error as exc:
            # A missing file is about this document, not a sign that storage is down.
            if exc.code == "NoSuchKey":
                return None
            raise

    try:
        content = await s3_breaker.call(lambda: anyio.to_thread.run_sync(download))
    except Exception as exc:
        logger.error("Download from object storage failed: %s", exc)
        raise HTTPException(
            status_code=503, detail="File storage is unavailable. Please try again in a moment."
        ) from exc
    if content is None:
        raise HTTPException(
            status_code=404, detail="The original file is no longer stored. Upload it again to read it here."
        )
    return content


async def _delete_object(key: str) -> None:
    try:
        await anyio.to_thread.run_sync(
            lambda: delete_from_s3(get_s3_client(), settings.S3_BUCKET_NAME, key)
        )
    except Exception as exc:
        logger.warning("S3 delete warning for %s: %s", key, exc)


async def delete_document(
    db: AsyncSession, doc_id: int, current_user: User
) -> dict:
    doc = await _own_document(db, doc_id, current_user)

    # Vectors first: if this fails the document stays listed and can be deleted again,
    # instead of vanishing while its text keeps turning up in chat answers.
    try:
        await rag_service.delete_from_vector_store_async(doc_id)
    except Exception as exc:
        logger.error("Vector delete failed for doc_id=%d: %s", doc_id, exc)
        raise HTTPException(
            status_code=503, detail="Couldn't delete this document right now. Please try again."
        ) from exc

    minio_path = doc.minio_path
    await document_repository.delete_document(db, doc)
    await _delete_object(minio_path)
    await _invalidate_docs_cache(current_user.id)

    return {"message": "Document and all associated data purged successfully"}
