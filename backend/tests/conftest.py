"""
Test configuration and shared fixtures.

IMPORTANT — import order is intentional and must not be changed:

1. os.environ is populated FIRST: the app reads its settings at import time.
2. App imports happen LAST.

Nothing here talks to Gemini, Pinecone or object storage: their clients are created on
first use, and the tests that reach them replace the calling function.
Postgres and Redis are real — that is what catches migration and ORM bugs.
"""

import os
import uuid

import pytest
from httpx import ASGITransport, AsyncClient

# setdefault: CI provides real values through the workflow's env: block, and a developer
# can override any of these by exporting them before running pytest.
os.environ.setdefault("DATABASE_URL",      "postgresql+asyncpg://test:test@localhost/docubrain_test")
os.environ.setdefault("SYNC_DATABASE_URL", "postgresql://test:test@localhost/docubrain_test")
os.environ.setdefault("REDIS_URL",         "redis://localhost:6379/15")   # DB 15 = test isolation
os.environ.setdefault("SECRET_KEY",        "test-only-secret-key-32-chars-min")
os.environ.setdefault("GEMINI_API_KEY",    "ci-placeholder-not-used-in-tests")
os.environ.setdefault("PINECONE_API_KEY",  "ci-placeholder-not-used-in-tests")
os.environ.setdefault("PINECONE_INDEX_NAME", "test-index")
os.environ.setdefault("ENVIRONMENT",       "development")

from app.main import app  # noqa: E402

PASSWORD = "Test1234!"


@pytest.fixture(scope="session")
async def client():
    """
    One in-process HTTP client for the whole run. ASGITransport plugs httpx straight into
    the app: no socket, but the full middleware + routing stack still runs.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://testserver",
    ) as ac:
        yield ac


@pytest.fixture
async def registered_user(client: AsyncClient) -> dict:
    """Register a fresh user (unique email per test) and return their credentials."""
    email = f"test-{uuid.uuid4().hex[:8]}@example.com"
    resp = await client.post("/auth/register", json={"email": email, "password": PASSWORD})
    assert resp.status_code == 201, f"Registration failed: {resp.text}"
    client.cookies.clear()
    return {"email": email, "password": PASSWORD}


@pytest.fixture
async def auth_headers(client: AsyncClient, registered_user: dict) -> dict:
    """Authorization header for a logged-in user."""
    resp = await client.post(
        "/auth/login",
        data={"username": registered_user["email"], "password": registered_user["password"]},
    )
    assert resp.status_code == 200, f"Login failed: {resp.text}"
    client.cookies.clear()
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}
