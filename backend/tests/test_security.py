"""
Security tests: each one is an attack that used to work, or a setting that must stay strict.
Most limits are off in development, so these switch the app to production settings.
"""

import random
import ssl
import uuid

import bcrypt
import pytest
from pypdf import PdfWriter
from sqlalchemy import update
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings, settings
from app.core import security, tls
from app.database import SessionLocal
from app.infrastructure.redis_client import get_redis
from app.main import app
from app.models import User
from app.services import auth_service
from app.workers import document_worker as worker

PASSWORD = "Test1234!"
OUR_SITE = "http://localhost:5173"


@pytest.fixture
def production(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "CLIENT_IP_HEADER", "cf-connecting-ip")


def visitor() -> dict:
    """Headers of a visitor with a public address nobody else in the test run has."""
    return {"cf-connecting-ip": f"8.{random.randrange(256)}.{random.randrange(256)}.{random.randrange(256)}"}


async def sign_in(client, email, password, headers=None):
    return await client.post("/auth/login", data={"username": email, "password": password}, headers=headers or {})


def refresh_cookie(resp) -> dict:
    return {"Cookie": resp.headers["set-cookie"].split(";")[0]}


# ── Guessing passwords ────────────────────────────────────────────────────────

async def test_password_guessing_is_stopped(client, registered_user, production):
    email, attacker = registered_user["email"], visitor()
    codes = [(await sign_in(client, email, f"guess-{i}", attacker)).status_code for i in range(12)]
    assert codes == [401] * 10 + [429] * 2
    # Even the right password is refused there now, but the owner can still sign in from home.
    assert (await sign_in(client, email, PASSWORD, attacker)).status_code == 429
    assert (await sign_in(client, email, PASSWORD, visitor())).status_code == 200


async def test_one_network_cannot_try_many_accounts(client, production, monkeypatch):
    monkeypatch.setattr("app.core.rate_limiter.SIGN_IN_NETWORK", 5)
    attacker = visitor()
    codes = [(await sign_in(client, f"{uuid.uuid4().hex}@example.com", "x" * 9, attacker)).status_code for _ in range(7)]
    assert codes == [401] * 5 + [429] * 2


async def test_a_right_password_clears_the_count(client, registered_user, production):
    home = visitor()
    for _ in range(3):
        for i in range(5):
            assert (await sign_in(client, registered_user["email"], f"typo-{i}", home)).status_code == 401
        assert (await sign_in(client, registered_user["email"], PASSWORD, home)).status_code == 200


async def test_sign_ups_from_one_network_are_limited(client, production, monkeypatch):
    monkeypatch.setattr("app.core.rate_limiter.SIGN_UP_NETWORK", 2)
    spammer = visitor()
    codes = [
        (await client.post("/auth/register", headers=spammer, json={"email": f"{uuid.uuid4().hex}@example.com", "password": PASSWORD})).status_code
        for _ in range(3)
    ]
    assert codes == [201, 201, 429]


async def test_unknown_accounts_cost_as_much_time_as_known_ones(client, monkeypatch):
    checked = []
    real = security.verify_password
    monkeypatch.setattr(auth_service, "verify_password", lambda plain, stored: checked.append(1) or real(plain, stored))
    assert (await sign_in(client, "nobody-here@example.com", "whatever")).status_code == 401
    assert checked, "skipping the password check would reveal that the account doesn't exist"


@pytest.mark.parametrize("password", ["password123", "12345678", "easy@example.com"])
async def test_the_most_guessed_passwords_are_refused(client, password):
    resp = await client.post("/auth/register", json={"email": "easy@example.com", "password": password})
    assert resp.status_code == 422 and "too easy to guess" in resp.json()["detail"]


# ── Storing passwords and sessions ────────────────────────────────────────────

async def test_every_character_of_a_long_password_counts(client):
    email, start = f"{uuid.uuid4().hex}@example.com", "a" * 72
    await client.post("/auth/register", json={"email": email, "password": start + "RIGHT"})
    assert (await sign_in(client, email, start + "WRONG")).status_code == 401
    assert (await sign_in(client, email, start + "RIGHT")).status_code == 200


async def test_old_password_hashes_still_work_and_are_replaced(client, registered_user):
    def stored() -> str:
        with SessionLocal() as db:
            return db.query(User.password).filter(User.email == registered_user["email"]).scalar()

    with SessionLocal() as db:
        old = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(4)).decode()
        db.execute(update(User).where(User.email == registered_user["email"]).values(password=old))
        db.commit()
    assert (await sign_in(client, registered_user["email"], "wrong-one")).status_code == 401
    assert stored() == old
    assert (await sign_in(client, registered_user["email"], PASSWORD)).status_code == 200
    assert not security.needs_rehash(stored())
    assert (await sign_in(client, registered_user["email"], PASSWORD)).status_code == 200


async def test_a_copy_of_redis_holds_no_usable_tokens(client, registered_user):
    cookie = refresh_cookie(await sign_in(client, registered_user["email"], PASSWORD))
    token = cookie["Cookie"].split("=", 1)[1]
    assert not [k async for k in get_redis().scan_iter(f"*{token}*")]


async def test_a_stolen_session_is_ended_when_it_is_used_twice(client, registered_user, monkeypatch):
    stolen = refresh_cookie(await sign_in(client, registered_user["email"], PASSWORD))
    current = refresh_cookie(await client.post("/auth/refresh", headers=stolen))
    # Within a few seconds it could be a second tab, so the session goes on.
    assert (await client.post("/auth/refresh", headers=stolen)).status_code == 401
    current = refresh_cookie(await client.post("/auth/refresh", headers=current))
    monkeypatch.setattr(auth_service, "_REUSE_GRACE", -1)
    assert (await client.post("/auth/refresh", headers=stolen)).status_code == 401
    assert (await client.post("/auth/refresh", headers=current)).status_code == 401


async def test_sessions_from_before_the_change_carry_on(client, registered_user):
    with SessionLocal() as db:
        user_id = db.query(User.id).filter(User.email == registered_user["email"]).scalar()
    await get_redis().set("refresh_token:from-before", str(user_id), ex=60)
    first = await client.post("/auth/refresh", headers={"Cookie": "refresh_token=from-before"})
    assert first.status_code == 200
    assert (await client.post("/auth/refresh", headers=refresh_cookie(first))).status_code == 200


# ── Other websites ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("path", ["/auth/refresh", "/auth/logout", "/auth/login", "/auth/register"])
async def test_other_websites_cannot_use_the_sign_in_cookie(client, registered_user, path):
    cookie = refresh_cookie(await sign_in(client, registered_user["email"], PASSWORD))
    for origin in ("https://evil.example", "null"):
        assert (await client.post(path, headers={**cookie, "Origin": origin})).status_code == 403
    assert (await client.post("/auth/refresh", headers={**cookie, "Origin": OUR_SITE})).status_code == 200


def test_localhost_is_only_trusted_in_development(monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://app.example/")
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "http://localhost:5173, *")
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert Settings().ALLOWED_ORIGINS == ["https://app.example"]
    monkeypatch.setenv("ENVIRONMENT", "development")
    assert OUR_SITE in Settings().ALLOWED_ORIGINS


def test_notifications_need_our_site_and_a_valid_token():
    # Not "with TestClient": that would shut down the database pool the other tests share.
    browser = TestClient(app)
    with pytest.raises(WebSocketDisconnect), browser.websocket_connect("/ws/notifications", headers={"origin": "https://evil.example"}):
        pass
    for first_message in ("not-a-token", security.create_access_token({"user_id": "1"})):
        with browser.websocket_connect("/ws/notifications", headers={"origin": OUR_SITE}) as ws:
            ws.send_text(first_message)
            with pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_text()
            assert closed.value.code == 1008


# ── What strangers can see ────────────────────────────────────────────────────

async def test_internals_are_hidden_in_production(client, production, monkeypatch):
    assert (await client.get("/metrics")).status_code == 404
    assert (await client.get("/metrics", headers={"Authorization": "Bearer "})).status_code == 404
    monkeypatch.setattr(settings, "METRICS_TOKEN", "scraper")
    assert (await client.get("/metrics", headers={"Authorization": "Bearer guess"})).status_code == 404
    assert (await client.get("/metrics", headers={"Authorization": "Bearer scraper"})).status_code == 200


async def test_answers_carry_security_headers(client, production):
    for resp in (await client.get("/health"), await client.get("/documents/"), await client.get("/nowhere")):
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["x-frame-options"] == "DENY"
        assert "default-src 'none'" in resp.headers["content-security-policy"]
        assert "max-age" in resp.headers["strict-transport-security"]
        assert resp.headers["cache-control"] == "no-store"


async def test_admin_addresses_cannot_be_claimed_by_signing_up(client, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", {"boss@example.com"})
    resp = await client.post("/auth/register", json={"email": "Boss@example.com", "password": PASSWORD})
    assert resp.status_code == 403


# ── Odd and oversized input ───────────────────────────────────────────────────

@pytest.mark.parametrize("path", [
    "/documents/99999999999999999999/file", "/quiz/99999999999", "/chat/sessions/-1", "/documents/?skip=99999999999999999999",
])
async def test_impossible_numbers_are_refused_not_crashed_on(client, auth_headers, path):
    assert (await client.get(path, headers=auth_headers)).status_code == 422


async def test_oversized_requests_are_refused(client):
    big = b"x" * (1024 * 1024 + 1)
    assert (await client.post("/auth/login", content=big)).status_code == 413

    async def without_a_declared_size():
        for _ in range(5):
            yield big[: 300 * 1024]

    json_type = {"Content-Type": "application/json"}
    assert (await client.post("/auth/register", content=without_a_declared_size(), headers=json_type)).status_code == 413
    assert (await client.post("/upload/", content=b"", headers={"Content-Length": str(30 * 1024 * 1024)})).status_code == 413


async def test_a_blank_question_is_refused(client, auth_headers):
    chat = (await client.post("/chat/sessions", headers=auth_headers)).json()
    resp = await client.post(f"/chat/sessions/{chat['id']}/stream", headers=auth_headers, json={"content": "\x00 "})
    assert resp.status_code == 422


def test_giant_pdfs_are_refused(monkeypatch):
    import io

    writer, buffer = PdfWriter(), io.BytesIO()
    for _ in range(3):
        writer.add_blank_page(72, 72)
    writer.write(buffer)
    monkeypatch.setattr(worker, "MAX_PAGES", 2)
    with pytest.raises(worker.UnreadablePdfError, match="more than 2 pages"):
        worker.extract_pdf_text(buffer.getvalue())


# ── Settings that must stay strict ────────────────────────────────────────────

def test_forgetting_the_environment_setting_is_safe(monkeypatch):
    monkeypatch.delenv("ENVIRONMENT")
    assert Settings().is_production


def test_a_short_secret_key_is_refused(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("SECRET_KEY", "too-short")
    with pytest.raises(RuntimeError, match="at least 32 characters"):
        Settings().validate()


def test_certificates_are_checked():
    for host in ("aws-0-us-east-1.pooler.supabase.com", "db.example.com"):
        context = tls.database_ssl_context(host)
        assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
    assert tls.verified_redis_url("redis://redis:6379/0") == "redis://redis:6379/0"
    assert tls.verified_redis_url("rediss://x:6379/0") == "rediss://x:6379/0?ssl_cert_reqs=CERT_REQUIRED"
    assert tls.verified_redis_url("rediss://x/0?ssl_cert_reqs=CERT_NONE&a=1") == "rediss://x/0?a=1&ssl_cert_reqs=CERT_REQUIRED"
