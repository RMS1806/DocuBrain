"""
Feature tests: documents, the PDF worker, chat and quizzes.
Gemini, Pinecone and object storage are replaced; everything else is real.
"""

import io
import json
import uuid

import pytest
from httpx import AsyncClient
from minio.error import S3Error
from pypdf import PdfWriter

from app.core.circuit_breaker import CircuitBreaker, CircuitOpenError
from app.database import SessionLocal
from app.models import Document
from app.services import document_service, quiz_service, rag_service
from app.workers import document_worker as worker


def make_pdf(text: str = "", password: str | None = None) -> bytes:
    """A minimal one-page PDF. pypdf can't draw text, so the content stream is written by hand."""
    if not text:
        writer = PdfWriter()
        writer.add_blank_page(200, 200)
        if password:
            writer.encrypt(password, algorithm="RC4-128")
        buf = io.BytesIO()
        writer.write(buf)
        return buf.getvalue()
    stream = f"BT /F1 12 Tf 20 100 Td ({text}) Tj ET".encode()
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 200]/Contents 4 0 R"
        b"/Resources<</Font<</F1 5 0 R>>>>>>",
        b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for n, obj in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (n, obj)
    xref = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % o for o in offsets)
    return out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % xref


@pytest.fixture
def storage(monkeypatch) -> dict[str, bytes]:
    """In-memory object storage, and a task queue that only records what was queued."""
    files: dict[str, bytes] = {}
    monkeypatch.setattr(document_service, "upload_bytes_to_s3", lambda c, b, key, data, t: files.update({key: data}))
    monkeypatch.setattr(document_service, "delete_from_s3", lambda c, b, key: files.pop(key, None))
    monkeypatch.setattr(document_service, "download_bytes_from_s3", lambda c, b, key: files[key])
    monkeypatch.setattr(worker, "download_bytes_from_s3", lambda c, b, key: files[key])
    monkeypatch.setattr(quiz_service, "download_bytes_from_s3", lambda c, b, key: files[key])
    monkeypatch.setattr(worker.process_document_task, "apply_async", lambda *a, **k: None)
    return files


@pytest.fixture
def vectors(monkeypatch) -> dict[int, str]:
    stored: dict[int, str] = {}
    monkeypatch.setattr(worker, "add_to_vector_store", lambda text, metadata: stored.update({metadata["doc_id"]: text}))
    monkeypatch.setattr(worker, "delete_from_vector_store", lambda doc_id: stored.pop(doc_id, None))
    monkeypatch.setattr(rag_service, "delete_from_vector_store", lambda doc_id: stored.pop(doc_id, None))
    return stored


async def upload(client: AsyncClient, headers: dict, content: bytes, name: str = "notes.pdf"):
    return await client.post("/upload/", headers=headers, files={"file": (name, content, "application/pdf")})


async def only_doc(client: AsyncClient, headers: dict) -> dict:
    [doc] = (await client.get("/documents/", headers=headers)).json()
    return doc


# ── Documents and the worker ──────────────────────────────────────────────────

async def test_document_lifecycle(client, auth_headers, storage, vectors):
    resp = await upload(client, auth_headers, make_pdf("Mitochondria make ATP"), "bio notes.pdf")
    assert resp.status_code == 201, resp.text
    doc_id = resp.json()["id"]
    assert resp.json()["upload_date"].endswith("Z"), "timestamps must say they are UTC"
    assert (await only_doc(client, auth_headers))["status"] == "pending"

    worker.process_document_task.run(doc_id)
    # Straight after processing: a cached "pending" list must not hide the new status.
    doc = await only_doc(client, auth_headers)
    assert doc["status"] == "ready" and "Mitochondria" in doc["summary"]
    assert "Mitochondria" in vectors[doc_id]

    assert (await client.delete(f"/documents/{doc_id}", headers=auth_headers)).status_code == 200
    assert (await client.get("/documents/", headers=auth_headers)).json() == []
    assert not vectors and not storage


async def test_the_original_pdf_can_be_read_back(client, auth_headers, storage, monkeypatch):
    pdf = make_pdf("Mitochondria make ATP")
    doc_id = (await upload(client, auth_headers, pdf)).json()["id"]
    resp = await client.get(f"/documents/{doc_id}/file", headers=auth_headers)
    assert (resp.status_code, resp.content) == (200, pdf)
    assert resp.headers["content-type"] == "application/pdf" and "no-store" in resp.headers["cache-control"]
    assert (await client.get(f"/documents/{doc_id}/file")).status_code == 401

    def missing(*_):
        raise S3Error(response=None, code="NoSuchKey", message="gone", resource=None, request_id=None, host_id=None)

    # Files that are gone must not make the app think storage is down.
    breaker = CircuitBreaker("s3-test", failure_threshold=2, recovery_timeout=60)
    monkeypatch.setattr(document_service, "s3_breaker", breaker)
    monkeypatch.setattr(document_service, "download_bytes_from_s3", missing)
    for _ in range(3):
        resp = await client.get(f"/documents/{doc_id}/file", headers=auth_headers)
        assert resp.status_code == 404 and "Upload it again" in resp.json()["detail"]


@pytest.mark.parametrize(("content", "reason"), [
    (make_pdf(), "No text found"),
    (make_pdf(password="secret"), "password-protected"),
    (b"%PDF-1.4\nnot really", "damaged"),
])
async def test_unreadable_pdf_fails_with_a_reason(client, auth_headers, storage, vectors, content, reason):
    doc_id = (await upload(client, auth_headers, content)).json()["id"]
    worker.process_document_task.run(doc_id)
    doc = await only_doc(client, auth_headers)
    assert doc["status"] == "failed" and reason in doc["summary"]


async def test_temporary_failure_is_retried_not_marked_failed(client, auth_headers, storage, monkeypatch):
    def down(**_):
        raise ConnectionError("pinecone down")

    monkeypatch.setattr(worker, "add_to_vector_store", down)

    class Retrying(Exception):
        pass

    def fake_retry(**_):
        raise Retrying

    monkeypatch.setattr(worker.process_document_task, "retry", fake_retry)
    doc_id = (await upload(client, auth_headers, make_pdf("hello world"))).json()["id"]
    with pytest.raises(Retrying):
        worker.process_document_task.run(doc_id)
    assert (await only_doc(client, auth_headers))["status"] == "processing"


async def test_document_deleted_during_processing_leaves_no_vectors(client, auth_headers, storage, vectors, monkeypatch):
    doc_id = (await upload(client, auth_headers, make_pdf("private text"))).json()["id"]

    def store_then_user_deletes(text, metadata):
        vectors[metadata["doc_id"]] = text
        with SessionLocal() as db:
            db.delete(db.get(Document, metadata["doc_id"]))
            db.commit()

    monkeypatch.setattr(worker, "add_to_vector_store", store_then_user_deletes)
    worker.process_document_task.run(doc_id)
    assert vectors == {}


async def test_upload_is_undone_when_the_queue_is_down(client, auth_headers, storage, monkeypatch):
    def broken(*_, **__):
        raise ConnectionError("broker down")

    monkeypatch.setattr(worker.process_document_task, "apply_async", broken)
    assert (await upload(client, auth_headers, make_pdf("x"))).status_code == 503
    assert (await client.get("/documents/", headers=auth_headers)).json() == []
    assert not storage


async def test_failed_vector_delete_keeps_the_document(client, auth_headers, storage, monkeypatch):
    doc_id = (await upload(client, auth_headers, make_pdf("x"))).json()["id"]

    def broken(_):
        raise ConnectionError("pinecone down")

    monkeypatch.setattr(rag_service, "delete_from_vector_store", broken)
    assert (await client.delete(f"/documents/{doc_id}", headers=auth_headers)).status_code == 503
    assert (await only_doc(client, auth_headers))["id"] == doc_id


async def test_upload_rejects_non_pdf_and_oversize(client, auth_headers, storage):
    assert (await upload(client, auth_headers, b"just text")).status_code == 400
    assert (await upload(client, auth_headers, b"")).status_code == 400
    assert (await upload(client, auth_headers, b"%PDF-1.4" + b"0" * (20 * 1024 * 1024))).status_code == 413


def test_chunks_cover_the_text_without_a_redundant_tail():
    text = "".join(chr(97 + i % 26) for i in range(1450))
    assert rag_service.chunk_text(text) == [text]
    assert rag_service.chunk_text("  \n ") == []
    long = text * 3
    chunks = rag_service.chunk_text(long)
    step = rag_service.CHUNK_SIZE - rag_service.CHUNK_OVERLAP
    assert "".join([chunks[0], *(c[rag_service.CHUNK_OVERLAP:] for c in chunks[1:])]) == long
    assert len(chunks) == 1 + -(-(len(long) - rag_service.CHUNK_SIZE) // step)


# ── Chat ──────────────────────────────────────────────────────────────────────

def events(body: str) -> list[dict]:
    return [json.loads(part.removeprefix("data: ")) for part in body.split("\n\n") if part]


async def test_chat_streams_exact_text_and_remembers_sources(client, auth_headers, monkeypatch):
    seen_history = []

    async def fake_rag(query, history, user_id, trace):
        seen_history.append(history)
        for token in ["Use ", "\\nabla", " here:\n\n", "  - done "]:
            yield {"type": "token", "value": token}
        yield {"type": "sources", "value": ["notes.pdf"]}

    monkeypatch.setattr(rag_service, "stream_rag_response", fake_rag)
    session = (await client.post("/chat/sessions", headers=auth_headers)).json()
    await client.get("/chat/sessions", headers=auth_headers)  # fill the cache with "New Chat"
    url = f"/chat/sessions/{session['id']}"

    got = events((await client.post(f"{url}/stream", headers=auth_headers, json={"content": "What is grad?"})).text)
    answer = "Use \\nabla here:\n\n  - done "
    assert "".join(e["value"] for e in got if e["type"] == "token") == answer
    assert got[-2:] == [{"type": "sources", "value": ["notes.pdf"]}, {"type": "done"}]

    messages = (await client.get(url, headers=auth_headers)).json()
    assert [(m["role"], m["content"]) for m in messages] == [("user", "What is grad?"), ("assistant", answer)]
    assert messages[1]["sources"] == ["notes.pdf"]
    [listed] = (await client.get("/chat/sessions", headers=auth_headers)).json()
    assert listed["title"] == "What is grad?"

    await client.post(f"{url}/stream", headers=auth_headers, json={"content": "And curl?"})
    assert seen_history[0] == []
    assert [m["content"] for m in seen_history[1]] == ["What is grad?", answer]

    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get(url, headers=auth_headers)).status_code == 404


async def test_chat_errors_hide_internals(client, auth_headers, monkeypatch):
    async def broken(*_):
        raise RuntimeError("key AIza-secret rejected by host 10.0.0.1")
        yield

    monkeypatch.setattr(rag_service, "stream_rag_response", broken)
    session = (await client.post("/chat/sessions", headers=auth_headers)).json()
    resp = await client.post(f"/chat/sessions/{session['id']}/stream", headers=auth_headers, json={"content": "hi"})
    assert [e["type"] for e in events(resp.text)] == ["error", "done"]
    assert "AIza" not in resp.text


async def test_users_cannot_see_each_others_data(client, auth_headers, storage):
    doc_id = (await upload(client, auth_headers, make_pdf("x"))).json()["id"]
    session = (await client.post("/chat/sessions", headers=auth_headers)).json()
    other = await client.post("/auth/register", json={"email": f"o-{uuid.uuid4().hex[:8]}@example.com", "password": "Test1234!"})
    client.cookies.clear()
    headers = {"Authorization": f"Bearer {other.json()['access_token']}"}
    assert (await client.get(f"/documents/{doc_id}/file", headers=headers)).status_code == 404
    assert (await client.delete(f"/documents/{doc_id}", headers=headers)).status_code == 404
    assert (await client.get(f"/chat/sessions/{session['id']}", headers=headers)).status_code == 404
    body = {"document_id": doc_id, "quiz_type": "quiz", "count": 3}
    assert (await client.post("/quiz/generate", headers=headers, json=body)).status_code == 404


# ── Quizzes ───────────────────────────────────────────────────────────────────

@pytest.fixture
async def ready_doc(client, auth_headers, storage, vectors) -> int:
    doc_id = (await upload(client, auth_headers, make_pdf("Cells have a nucleus"))).json()["id"]
    worker.process_document_task.run(doc_id)
    return doc_id


def question(n: int, correct=1) -> dict:
    return {"question": f"Q{n}", "options": ["a", "b", "c", "d"], "correct_answer": correct, "explanation": "why"}


async def test_quiz_generation_attempt_and_stats(client, auth_headers, ready_doc, monkeypatch):
    # Two unusable items (no valid answer key, wrong shape) and one more than was asked for.
    items = [question(1), question(2, correct=9), "junk", question(3), question(4), question(5)]
    monkeypatch.setattr(quiz_service, "_call_gemini", lambda prompt: json.dumps({"items": items}))
    body = {"document_id": ready_doc, "quiz_type": "quiz", "count": 3}
    quiz = (await client.post("/quiz/generate", headers=auth_headers, json=body)).json()
    assert [i["content_front"] for i in quiz["items"]] == ["Q1", "Q3", "Q4"]

    url = f"/quiz/{quiz['id']}/attempt"
    assert (await client.post(url, headers=auth_headers, json={"answers": [1]})).status_code == 400
    assert (await client.post(url, headers=auth_headers, json={"answers": [1, 7, 1]})).status_code == 422
    result = (await client.post(url, headers=auth_headers, json={"answers": [1, 0, None]})).json()
    assert (result["score"], result["total"], result["score_pct"]) == (1, 3, 33.3)

    stats = (await client.get("/progress/stats", headers=auth_headers)).json()
    assert stats["total_quizzes_attempted"] == 1 and stats["best_score_pct"] == 33.3
    dash = (await client.get("/analytics/dashboard", headers=auth_headers)).json()
    assert dash["quizzes_generated"] == 1 and dash["weekly_score_trend"][0]["avg_score_pct"] == 33.3
    assert dash["most_studied_documents"][0]["document_id"] == ready_doc


async def test_flashcard_review_counts_as_progress(client, auth_headers, ready_doc, monkeypatch):
    cards = [{"front": f"F{i}", "back": f"B{i}"} for i in range(3)]
    monkeypatch.setattr(quiz_service, "_call_gemini", lambda prompt: json.dumps(cards))  # bare list
    body = {"document_id": ready_doc, "quiz_type": "flashcard", "count": 3}
    quiz = (await client.post("/quiz/generate", headers=auth_headers, json=body)).json()
    assert (await client.post(f"/quiz/{quiz['id']}/attempt", headers=auth_headers, json={})).status_code == 201

    stats = (await client.get("/progress/stats", headers=auth_headers)).json()
    assert stats["documents_studied"] == 1 and len(stats["recent_attempts"]) == 1
    assert stats["total_quizzes_attempted"] == 0 and stats["average_score_pct"] is None


@pytest.mark.parametrize(("reply", "status"), [("not json", 502), ('{"items": null}', 502), (ValueError("blocked"), 502)])
async def test_bad_ai_replies_become_readable_errors(client, auth_headers, ready_doc, monkeypatch, reply, status):
    def fake(prompt):
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(quiz_service, "_call_gemini", fake)
    body = {"document_id": ready_doc, "quiz_type": "quiz", "count": 3}
    resp = await client.post("/quiz/generate", headers=auth_headers, json=body)
    assert resp.status_code == status and isinstance(resp.json()["detail"], str)


# ── Circuit breaker ───────────────────────────────────────────────────────────

async def test_circuit_breaker_opens_then_lets_one_probe_through():
    breaker = CircuitBreaker("test", failure_threshold=2, recovery_timeout=0)

    async def fail():
        raise ConnectionError

    async def probe():
        # While the probe is running, nobody else gets through.
        with pytest.raises(CircuitOpenError):
            await breaker.call(probe)
        return "ok"

    for _ in range(2):
        with pytest.raises(ConnectionError):
            await breaker.call(fail)
    breaker.recovery_timeout = 60
    with pytest.raises(CircuitOpenError):
        await breaker.call(probe)
    breaker.recovery_timeout = 0
    assert await breaker.call(probe) == "ok"
    assert breaker.state.value == "closed"


def test_hosted_storage_uses_configured_region(monkeypatch):
    from app.config import settings
    from app.infrastructure.s3 import get_s3_client

    monkeypatch.setattr(settings, "AWS_ACCESS_KEY_ID", "key")
    monkeypatch.setattr(settings, "AWS_SECRET_ACCESS_KEY", "secret")
    monkeypatch.setattr(settings, "AWS_REGION", "us-east-005")
    monkeypatch.setattr(settings, "S3_ENDPOINT", "https://s3.us-east-005.backblazeb2.com")
    # Signing needs the region. With none set, the SDK would call the server to find it.
    url = get_s3_client().presigned_get_object("bucket", "file.pdf")
    assert url.startswith("https://s3.us-east-005.backblazeb2.com/bucket/file.pdf")
    assert "us-east-005%2Fs3" in url
