"""
AI operations: search quality, standby search, model failover, tracing, incidents, access.
Gemini and Pinecone are replaced; Postgres and Redis are real.
"""

import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
import redis as redis_sync
from sqlalchemy import select

from app.config import settings
from app.core.circuit_breaker import CircuitBreaker
from app.database import AsyncSessionLocal, SessionLocal
from app.infrastructure.redis_client import get_redis
from app.models import AIIncident, AuditLog, Document, DocumentChunk, LLMTrace, User
from app.services import aiops_service, llm_router, rag_service, retrieval_service, telemetry
from app.workers import ops_tasks

sys.path.insert(0, str(Path(__file__).parents[1] / "evals"))
import search_eval  # noqa: E402

MAIN, BACKUP = settings.GEMINI_CHAT_MODEL, settings.GEMINI_FALLBACK_MODEL
NOW = datetime(2030, 1, 8, 12, 0)
EMAILS = {k: f"{k}-{uuid.uuid4().hex[:8]}@example.invalid" for k in "abcde"}  # new on every run


@pytest.fixture(autouse=True)
async def clean(monkeypatch):
    """No leftovers between tests, and no health checks queued to a real worker."""
    def wipe():
        with SessionLocal() as db:
            for model in (LLMTrace, AIIncident):
                db.query(model).delete()
            db.commit()
    monkeypatch.setattr(ops_tasks.check_ai_health, "apply_async", lambda *a, **k: None)
    monkeypatch.setattr(llm_router, "_breakers", {})
    await get_redis().delete(*map(llm_router.demotion_key, (MAIN, BACKUP)), "ops:check_lock")
    wipe()
    yield
    wipe()


# ── Search ────────────────────────────────────────────────────────────────────

async def test_search_quality_has_not_dropped():
    """The quality gate: a change to search or the questions that lowers these fails the build."""
    scores = (await search_eval.evaluate())["all"]
    print("\n" + search_eval.report({"all": scores}))
    assert scores["semantic"]["recall@5"] >= 0.95 and scores["semantic"]["mrr"] >= 0.93
    assert scores["keyword"]["recall@5"] >= 0.78
    # Why the app doesn't merge the two. If this ever fails, merging has become worth it.
    assert scores["semantic"]["mrr"] > scores["merged"]["mrr"]


def make_document(texts: list[str], email: str) -> tuple[int, int]:
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email)) or User(email=email, password="-")
        db.add(user)
        db.flush()
        doc = Document(filename=f"{email}.pdf", minio_path="-", user_id=user.id, status="ready")
        db.add(doc)
        db.commit()
        ids = doc.id, user.id
    assert rag_service.save_chunks(*ids, texts)
    return ids


async def test_keyword_search_stands_in_and_stays_private(monkeypatch):
    async def down(*_):
        raise ConnectionError("pinecone is down")

    monkeypatch.setattr(retrieval_service, "semantic_search", down)
    _, mine = make_document(["The mitochondria is the powerhouse.", "Photosynthesis needs light."], EMAILS["a"])
    make_document(["Someone else's mitochondria notes."], EMAILS["b"])

    passages, mode, _ = await retrieval_service.search("What does the mitochondria do?", mine)
    assert mode == "keyword" and [p.text for p in passages] == ["The mitochondria is the powerhouse."]
    # Quotes and operators in a question must not break or change the query.
    assert (await retrieval_service.search("light' | ! & (:* mitochondria", mine))[0]
    # An outage must not be reported as "your documents don't mention this".
    with pytest.raises(ConnectionError):
        await retrieval_service.search("Who won the football?", mine)


async def test_a_hung_search_gives_way_to_the_standby(monkeypatch):
    import time
    monkeypatch.setattr(retrieval_service, "STEP_TIMEOUT", 0.05)
    monkeypatch.setattr(retrieval_service, "gemini_breaker", CircuitBreaker("t"))
    monkeypatch.setattr(rag_service, "embed_texts_sync", lambda *_: time.sleep(1))
    _, user = make_document(["Osmosis moves water."], EMAILS["c"])
    passages, mode, ms = await retrieval_service.search("osmosis", user)
    assert mode == "keyword" and passages and ms < 900


def test_passages_are_replaced_deleted_and_never_orphaned():
    doc_id, user_id = make_document(["one", "two"], EMAILS["d"])
    assert rag_service.save_chunks(doc_id, user_id, ["only"])  # a retry of the same upload
    with SessionLocal() as db:
        stored = select(DocumentChunk.content).where(DocumentChunk.document_id == doc_id)
        assert db.scalars(stored).all() == ["only"]
        db.delete(db.get(Document, doc_id))
        db.commit()
        assert db.scalars(stored).all() == []
    assert rag_service.save_chunks(doc_id, user_id, ["late"]) is False  # deleted while processing


def test_backfill_copies_old_documents_but_not_a_strangers(monkeypatch):
    doc_id, user_id = make_document([], EMAILS["e"])
    owner = {"id": user_id + 1}

    class Index:
        def list(self, prefix, namespace):
            return [[f"{prefix}1", f"{prefix}0"]] if prefix == f"{doc_id}_" else []

        def fetch(self, ids, namespace):
            return SimpleNamespace(vectors={
                i: SimpleNamespace(metadata={"user_id": float(owner["id"]), "text": f"part {i[-1]}"}) for i in ids
            })

    monkeypatch.setattr(rag_service, "get_pinecone_index", Index)
    stored = select(DocumentChunk.content).where(DocumentChunk.document_id == doc_id).order_by(DocumentChunk.chunk_index)
    ops_tasks.backfill_chunks()
    with SessionLocal() as db:
        assert db.scalars(stored).all() == []
    owner["id"] = user_id
    ops_tasks.backfill_chunks()
    with SessionLocal() as db:
        assert db.scalars(stored).all() == ["part 0", "part 1"]


# ── Model failover ────────────────────────────────────────────────────────────

class FakeGemini:
    """Each model maps to the pieces it streams; an exception in the list is raised there."""

    def __init__(self, **replies):
        self.replies, self.asked = {k.replace("_", "-"): v for k, v in replies.items()}, []
        self.aio = SimpleNamespace(models=self)

    async def generate_content_stream(self, model, contents, config):
        self.asked.append(model)

        async def pieces():
            for piece in self.replies[model]:
                if isinstance(piece, Exception):
                    raise piece
                usage = SimpleNamespace(prompt_token_count=1000, candidates_token_count=100, thoughts_token_count=None)
                yield SimpleNamespace(text=piece, usage_metadata=usage)
        return pieces()


async def ask(monkeypatch, main: list, backup: list) -> tuple[str, telemetry.Trace, FakeGemini]:
    fake = FakeGemini()
    fake.replies = {MAIN: main, BACKUP: backup}
    monkeypatch.setattr(llm_router, "get_chat_client", lambda: fake)
    trace = telemetry.Trace(kind="chat", user_id=None)
    text = ""
    async for token in llm_router.stream_text("hi", trace):
        text += token
    return text, trace, fake


async def test_backup_model_answers_when_the_main_one_fails(monkeypatch):
    assert MAIN != BACKUP
    text, trace, fake = await ask(monkeypatch, [RuntimeError("secret detail")], ["Hel", "lo"])
    assert text == "Hello" and fake.asked == [MAIN, BACKUP]
    assert (trace.status, trace.model, trace.primary_failed) == ("ok", BACKUP, True)
    assert trace.error_type == "RuntimeError"  # the type only, never the message
    assert telemetry.estimate_cost(MAIN, 1_000_000, 1_000_000) == pytest.approx(2.80)
    assert telemetry.estimate_cost("unknown-model", 10, 10) is None

    for _ in range(2):  # third failure in a row: stop asking the main model at all
        await ask(monkeypatch, [RuntimeError()], ["ok"])
    _, trace, fake = await ask(monkeypatch, ["never used"], ["ok"])
    assert fake.asked == [BACKUP] and trace.error_type == "CircuitOpenError"


async def test_no_switch_once_the_answer_has_started(monkeypatch):
    with pytest.raises(ConnectionError):
        await ask(monkeypatch, ["Half an ans", ConnectionError()], ["A different answer"])


async def test_demoted_model_is_tried_last(monkeypatch):
    await get_redis().set(llm_router.demotion_key(MAIN), "slow_answers", ex=60)
    _, trace, fake = await ask(monkeypatch, ["main"], ["backup"])
    assert fake.asked == [BACKUP] and trace.primary_failed is False


# ── Detection ─────────────────────────────────────────────────────────────────

def row(minutes_ago: float, **over) -> LLMTrace:
    values = {
        "created_at": NOW - timedelta(minutes=minutes_ago), "kind": "chat", "status": "ok", "model": MAIN,
        "primary_failed": False, "retrieval_mode": "semantic", "ttft_ms": 800, "total_ms": 2000, "cost_usd": 0.001,
    }
    return LLMTrace(**{**values, **over})


def history() -> list[LLMTrace]:
    return [row(120 + i * 60, ttft_ms=800 + (i % 5) * 40, cost_usd=0.001 + (i % 3) * 0.0001) for i in range(40)]


def kinds(*recent: LLMTrace) -> list[str]:
    return [f.kind for f in aiops_service.detect([*history(), *recent], NOW)]


def test_detector_finds_real_problems():
    failed = {"status": "error", "model": None, "error_type": "ClientError 429"}
    assert kinds(*[row(i, **failed) for i in range(3)], row(4)) == ["availability"]
    assert kinds(*[row(i, model=BACKUP, primary_failed=True) for i in range(4)]) == ["main_model_failing"]
    assert kinds(*[row(i, ttft_ms=4000) for i in range(5)]) == ["slow_answers"]
    assert kinds(*[row(i, cost_usd=0.01) for i in range(5)]) == ["high_cost"]
    assert kinds(*[row(i, retrieval_mode="keyword") for i in range(3)]) == ["search_degraded"]


def test_detector_ignores_noise():
    assert kinds() == [] and aiops_service.detect([], NOW) == []
    assert kinds(*[row(i) for i in range(10)]) == []
    assert kinds(row(1, status="error"), row(2, status="error")) == []            # too few
    assert kinds(*[row(i, status="cancelled") for i in range(9)]) == []           # closed tabs
    assert kinds(*[row(i, ttft_ms=1000) for i in range(9)]) == []                 # a little slower
    assert kinds(row(1, ttft_ms=60_000), *[row(i) for i in range(2, 9)]) == []    # one outlier
    assert kinds(*[row(i, status="error") for i in range(30, 40)], *[row(i) for i in range(9)]) == []  # over
    assert kinds(*[row(i, model=BACKUP, ttft_ms=4000) for i in range(6)]) == []   # different model


def test_incident_is_opened_once_acted_on_explained_and_closed():
    redis = redis_sync.from_url(settings.REDIS_URL)
    with SessionLocal() as db:
        db.add_all(row(i, model=BACKUP, primary_failed=True, error_type="ClientError 404") for i in range(4))
        db.commit()
        opened = aiops_service.run_check(db, redis, NOW)["opened"]
        assert len(opened) == 1 and 0 < redis.ttl(llm_router.demotion_key(MAIN)) <= 600
        assert aiops_service.run_check(db, redis, NOW)["opened"] == []

        incident_id, finding = opened[0]

        def broken(prompt):
            raise RuntimeError("AI is down too")

        aiops_service.explain(db, incident_id, finding, broken)
        incident = db.get(AIIncident, incident_id)
        assert incident.analysis_by == "rules" and MAIN in incident.analysis
        prompts = []
        aiops_service.explain(db, incident_id, finding, lambda p: (prompts.append(p) or "Model retired.", BACKUP))
        assert (incident.analysis, incident.analysis_by) == ("Model retired.", BACKUP)
        assert "ClientError 404" in prompts[0]
        assert db.scalar(select(AuditLog).where(AuditLog.action == "aiops.reroute", AuditLog.resource_id == incident_id))

        later = NOW + timedelta(minutes=30)
        assert aiops_service.run_check(db, redis, later)["resolved"] == [incident_id]
        assert incident.resolved_at == later


# ── API ───────────────────────────────────────────────────────────────────────

async def test_chat_leaves_a_trace_without_any_text(client, auth_headers, monkeypatch):
    async def fake_search(query, user_id):
        return [retrieval_service.Passage("1_0", "notes.pdf", "private passage")], "semantic", 12

    fake = FakeGemini()
    fake.replies = {MAIN: ["private ", "answer"]}
    monkeypatch.setattr(retrieval_service, "search", fake_search)
    monkeypatch.setattr(llm_router, "get_chat_client", lambda: fake)
    session = (await client.post("/chat/sessions", headers=auth_headers)).json()
    body = {"content": "private question"}
    resp = await client.post(f"/chat/sessions/{session['id']}/stream", headers=auth_headers, json=body)
    assert "notes.pdf" in resp.text
    from app.services import chat_service
    for task in list(chat_service._background):
        await task
    async with AsyncSessionLocal() as db:
        [trace] = (await db.scalars(select(LLMTrace))).all()
    assert (trace.status, trace.model, trace.retrieval_mode, trace.retrieval_ms) == ("ok", MAIN, "semantic", 12)
    assert (trace.input_tokens, trace.output_tokens) == (1000, 100) and trace.cost_usd == pytest.approx(0.00055)
    assert "private" not in " ".join(str(v) for v in vars(trace).values())


async def test_only_admins_reach_ai_ops(client, auth_headers, registered_user, monkeypatch):
    with SessionLocal() as db:
        incident = AIIncident(kind="availability", severity="critical", summary="s", evidence={})
        db.add(incident)
        now = datetime.utcnow()
        db.add_all(row(0, created_at=now, status=s) for s in ["ok"] * 199 + ["error"])
        db.commit()
        resolve = f"/ops/incidents/{incident.id}/resolve"

    assert (await client.get("/ops/overview")).status_code == 401
    assert (await client.get("/ops/overview", headers=auth_headers)).status_code == 403
    assert (await client.post(resolve, headers=auth_headers)).status_code == 403
    me = (await client.get("/auth/me", headers=auth_headers)).json()
    assert me["role"] == "client" and "ops:read" not in me["permissions"]

    monkeypatch.setattr(settings, "ADMIN_EMAILS", {registered_user["email"].lower()})
    assert "ops:read" in (await client.get("/auth/me", headers=auth_headers)).json()["permissions"]
    data = (await client.get("/ops/overview?hours=1", headers=auth_headers)).json()
    assert (data["requests"], data["errors"], data["success_pct"]) == (200, 1, 99.5)
    assert data["error_budget_left_pct"] == 50.0 and data["ttft_p50"] == 800
    assert [r["model"] for r in data["routing"]] == [MAIN, BACKUP]
    assert data["incidents"][0]["resolved_at"] is None
    assert (await client.post(resolve, headers=auth_headers)).json()["resolved_at"]
    assert (await client.post("/ops/incidents/0/resolve", headers=auth_headers)).status_code == 404
