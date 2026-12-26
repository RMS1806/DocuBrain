"""
Smoke tests — verify the app boots and the auth flows work end-to-end.
They hit a real Postgres and Redis, never mocks of them.
"""

import uuid

from httpx import AsyncClient


def _email() -> str:
    return f"user-{uuid.uuid4().hex[:8]}@example.com"


def _form(user: dict) -> dict:
    """Login uses the OAuth2 password form: 'username', form-encoded."""
    return {"username": user["email"], "password": user["password"]}


async def test_health_returns_ok(client: AsyncClient):
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"
    assert resp.headers["X-Correlation-ID"]


# ── Registration ──────────────────────────────────────────────────────────────

async def test_register_signs_the_user_in(client: AsyncClient):
    resp = await client.post("/auth/register", json={"email": _email(), "password": "Secure1234!"})
    assert resp.status_code == 201
    assert resp.json()["access_token"]
    assert "refresh_token" in resp.cookies


async def test_register_duplicate_email_returns_409_whatever_the_case(client: AsyncClient):
    email = _email()
    first = await client.post("/auth/register", json={"email": email, "password": "Secure1234!"})
    second = await client.post("/auth/register", json={"email": email.upper(), "password": "Secure1234!"})
    assert first.status_code == 201
    assert second.status_code == 409


async def test_register_short_password_returns_422(client: AsyncClient):
    resp = await client.post("/auth/register", json={"email": _email(), "password": "123"})
    assert resp.status_code == 422


# ── Login, refresh, logout ────────────────────────────────────────────────────

async def test_login_ignores_email_case(client: AsyncClient, registered_user: dict):
    resp = await client.post(
        "/auth/login", data=_form({**registered_user, "email": registered_user["email"].title()})
    )
    assert resp.status_code == 200
    assert resp.json()["token_type"] == "bearer"


async def test_login_wrong_password_returns_401(client: AsyncClient, registered_user: dict):
    resp = await client.post("/auth/login", data=_form({**registered_user, "password": "wrong"}))
    assert resp.status_code == 401


async def test_login_unknown_email_returns_401(client: AsyncClient):
    resp = await client.post("/auth/login", data={"username": _email(), "password": "DoesNotMatter1!"})
    assert resp.status_code == 401


async def test_refresh_token_works_once(client: AsyncClient, registered_user: dict):
    client.cookies.clear()
    login = await client.post("/auth/login", data=_form(registered_user))
    old = login.cookies["refresh_token"]
    client.cookies.clear()

    first = await client.post("/auth/refresh", headers={"Cookie": f"refresh_token={old}"})
    client.cookies.clear()
    replay = await client.post("/auth/refresh", headers={"Cookie": f"refresh_token={old}"})

    assert first.status_code == 200 and first.json()["access_token"]
    assert replay.status_code == 401


async def test_logout_revokes_the_refresh_token(client: AsyncClient, registered_user: dict):
    client.cookies.clear()
    token = (await client.post("/auth/login", data=_form(registered_user))).cookies["refresh_token"]
    client.cookies.clear()
    cookie = {"Cookie": f"refresh_token={token}"}

    assert (await client.post("/auth/logout", headers=cookie)).status_code == 204
    assert (await client.post("/auth/refresh", headers=cookie)).status_code == 401


# ── Protected endpoints ───────────────────────────────────────────────────────

async def test_protected_endpoints_require_auth(client: AsyncClient):
    for path in ("/documents/", "/chat/sessions", "/quiz", "/analytics/dashboard", "/progress/stats"):
        assert (await client.get(path)).status_code == 401, path


async def test_new_user_sees_empty_everything(client: AsyncClient, auth_headers: dict):
    for path in ("/documents/", "/chat/sessions", "/quiz"):
        resp = await client.get(path, headers=auth_headers)
        assert (resp.status_code, resp.json()) == (200, []), path

    analytics = (await client.get("/analytics/dashboard", headers=auth_headers)).json()
    assert analytics["documents_uploaded"] == 0 and analytics["weekly_score_trend"] == []
    progress = (await client.get("/progress/stats", headers=auth_headers)).json()
    assert progress["average_score_pct"] is None and progress["recent_attempts"] == []


async def test_unexpected_errors_still_carry_cors_headers(client: AsyncClient, auth_headers: dict, monkeypatch):
    """Without them the browser reports a server bug as 'connection failed'."""
    async def boom(*_):
        raise RuntimeError("secret detail")

    monkeypatch.setattr("app.services.quiz_service.list_quizzes", boom)
    resp = await client.get("/quiz", headers={**auth_headers, "Origin": "http://localhost:5173"})
    assert resp.status_code == 500
    assert resp.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "secret" not in resp.text


async def test_metrics_use_route_templates(client: AsyncClient):
    await client.get("/some/random/scan")
    body = (await client.get("/metrics")).text
    assert 'path="/health"' in body
    assert "/some/random/scan" not in body
