import re

import magic
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Request, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from typing import List

from app.core.dependencies import client_ip
from app.core.rbac import require_permission
from app.core.rate_limiter import upload_rate_limit
from app.database import get_db
from app.models import User
from app.schemas.common import RowId
from app.schemas.document import DocumentResponse
from app.services import audit_service, document_service

router = APIRouter(tags=["documents"])

MAX_FILE_SIZE = 20 * 1024 * 1024  # 20 MB
MAX_FILENAME_LENGTH = 255
# Control characters, and the ones that make text run backwards to disguise a name.
_UNPRINTABLE = re.compile(r"[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")


@router.post("/upload/", response_model=DocumentResponse, status_code=201)
async def upload_document(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission("documents:write")),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(upload_rate_limit),  # 10 uploads/hr, checked before any I/O
):
    filename = _UNPRINTABLE.sub("", file.filename or "").strip()
    if not filename or len(filename) > MAX_FILENAME_LENGTH:
        raise HTTPException(status_code=400, detail="Invalid or missing filename (max 255 chars)")

    if file.size is not None and file.size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File exceeds the 20 MB limit")

    content = await file.read()

    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File exceeds the 20 MB limit")

    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    real_type = magic.Magic(mime=True).from_buffer(content[:2048])
    if real_type != "application/pdf":
        raise HTTPException(
            status_code=400,
            detail=f"This file isn't a PDF (it looks like {real_type}).",
        )

    doc = await document_service.upload_document(db, filename, content, current_user)
    background_tasks.add_task(
        audit_service.log,
        user_id=current_user.id,
        action=audit_service.Action.DOCUMENT_UPLOAD,
        resource_id=doc.id,
        metadata={"filename": filename, "size_bytes": len(content)},
        ip_address=client_ip(request),
    )
    return doc


@router.get("/documents/", response_model=List[DocumentResponse])
async def list_documents(
    skip: int = Query(0, ge=0, le=100_000),
    limit: int = Query(100, ge=1, le=100),
    current_user: User = Depends(require_permission("documents:read")),
    db: AsyncSession = Depends(get_db),
):
    return await document_service.list_documents(db, current_user, skip, limit)


@router.get("/documents/{doc_id}/file", response_class=Response)
async def get_document_file(
    doc_id: RowId,
    current_user: User = Depends(require_permission("documents:read")),
    db: AsyncSession = Depends(get_db),
):
    content = await document_service.read_file(db, doc_id, current_user)
    # no-store: a private file must not stay behind in the cache of a shared computer.
    return Response(content, media_type="application/pdf", headers={"Cache-Control": "private, no-store"})


@router.delete("/documents/{doc_id}")
async def delete_document(
    doc_id: RowId,
    request: Request,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(require_permission("documents:write")),
    db: AsyncSession = Depends(get_db),
):
    result = await document_service.delete_document(db, doc_id, current_user)
    background_tasks.add_task(
        audit_service.log,
        user_id=current_user.id,
        action=audit_service.Action.DOCUMENT_DELETE,
        resource_id=doc_id,
        ip_address=client_ip(request),
    )
    return result
