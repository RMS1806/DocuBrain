"""
app/config.py

Central configuration — single source of truth for every environment variable.
All os.getenv() calls are consolidated here. No other file should call os.getenv().

In a full enterprise setup this would use pydantic-settings for automatic
type coercion and .env loading. This version keeps the same contract without
adding a new dependency.
"""

import os


class Settings:
    def __init__(self) -> None:
        # ── Auth ──────────────────────────────────────────────────────────────
        self.SECRET_KEY: str = os.getenv("SECRET_KEY", "")
        self.ALGORITHM: str = "HS256"
        self.ACCESS_TOKEN_EXPIRE_MINUTES: int = 15   # short-lived: 15 min
        self.REFRESH_TOKEN_EXPIRE_DAYS: int = 7      # long-lived: 7 days in Redis

        # "development" relaxes cookies, rate limits and /docs. Anything else, including not
        # set at all, gets the strict settings: forgetting this must not open the app up.
        self.ENVIRONMENT: str = os.getenv("ENVIRONMENT") or "production"
        # Password for reading /metrics outside development. Not set = nobody can.
        self.METRICS_TOKEN: str = os.getenv("METRICS_TOKEN", "")
        # Header in which the hosting provider puts the visitor's address, overwriting anything
        # the visitor sent. Render's front (Cloudflare) uses this one. Empty = the connection's.
        self.CLIENT_IP_HEADER: str = os.getenv("CLIENT_IP_HEADER") or (
            "cf-connecting-ip" if os.getenv("RENDER") else ""
        )

        # ── Database ──────────────────────────────────────────────────────────
        self.DATABASE_URL: str = os.getenv("DATABASE_URL", "")
        self.SYNC_DATABASE_URL: str = os.getenv("SYNC_DATABASE_URL", "")
        # Optional read replica. If not set, read queries fall back to the primary.
        # In production: set this to your replica's connection string.
        # In dev / single-server: leave unset — behaviour is identical to before.
        self.READ_REPLICA_URL: str = os.getenv("READ_REPLICA_URL", "")

        # ── Redis ─────────────────────────────────────────────────────────────
        # App cache, refresh tokens and pub/sub: REDIS_CACHE_URL, else REDIS_URL.
        self.REDIS_URL: str = (
            os.getenv("REDIS_CACHE_URL")
            or os.getenv("REDIS_URL")
            or "redis://redis:6379/0"
        )
        # Celery broker/results. Kept off the cache DB so flushing the cache can't
        # delete queued jobs. Falls back to the same Redis on single-instance hosts.
        self.CELERY_BROKER_URL: str = os.getenv("REDIS_URL") or self.REDIS_URL

        # ── S3 / Object Storage ───────────────────────────────────────────────
        self.AWS_ACCESS_KEY_ID: str = os.getenv("AWS_ACCESS_KEY_ID", "")
        self.AWS_SECRET_ACCESS_KEY: str = os.getenv("AWS_SECRET_ACCESS_KEY", "")
        self.AWS_REGION: str = os.getenv("AWS_REGION", "us-east-1")
        self.S3_BUCKET_NAME: str = os.getenv("S3_BUCKET_NAME", "docubrain-uploads-1806")
        self.S3_ENDPOINT: str = os.getenv("S3_ENDPOINT", "")

        # ── AI / ML ───────────────────────────────────────────────────────────
        self.GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
        self.PINECONE_API_KEY: str = os.getenv("PINECONE_API_KEY", "")
        self.PINECONE_INDEX_NAME: str = os.getenv("PINECONE_INDEX_NAME", "docubrain-index")
        # Vectors are keyed by document id, and ids restart at 1 in every database. Give
        # each environment that shares an index its own namespace, or they will read and
        # overwrite each other's documents. Empty = Pinecone's default namespace.
        self.PINECONE_NAMESPACE: str = os.getenv("PINECONE_NAMESPACE", "")
        self.GEMINI_CHAT_MODEL: str = os.getenv("GEMINI_CHAT_MODEL") or "gemini-3.5-flash-lite"
        # Answers when the main model fails or is misbehaving. Same value as the main model = off.
        self.GEMINI_FALLBACK_MODEL: str = os.getenv("GEMINI_FALLBACK_MODEL") or "gemini-3.1-flash-lite"
        self.GEMINI_EMBED_MODEL: str = os.getenv("GEMINI_EMBED_MODEL") or "gemini-embedding-001"

        # ── Operations ────────────────────────────────────────────────────────
        # Accounts that may open the AI Ops screen, comma-separated. Register the account
        # before listing it here: sign-up does not verify that an address is yours.
        self.ADMIN_EMAILS: set[str] = {
            e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()
        }

        # ── CORS ──────────────────────────────────────────────────────────────
        self.FRONTEND_URL: str = os.getenv("FRONTEND_URL", "http://localhost:5173")

        # Comma-separated list of explicitly allowed origins.
        # Example production value: "https://docubrain.vercel.app,https://docubrain-staging.vercel.app"
        # FRONTEND_URL is always allowed as well, and localhost in development. Browsers send
        # origins without a trailing slash, so strip one if it was typed.
        _raw = os.getenv("CORS_ALLOWED_ORIGINS", "").split(",")
        _origins = [o.strip().rstrip("/") for o in [*_raw, self.FRONTEND_URL]]
        if self.is_production:
            _origins = [o for o in _origins if not o.startswith(("http://localhost", "http://127.0.0.1"))]
        else:
            _origins.append("http://localhost:5173")
        self.ALLOWED_ORIGINS: list[str] = list(dict.fromkeys(o for o in _origins if o and o != "*"))

    @property
    def is_production(self) -> bool:
        return self.ENVIRONMENT != "development"

    def validate(self) -> None:
        """Crash loudly at startup if any critical variable is missing or too weak."""
        required = {
            "SECRET_KEY": self.SECRET_KEY,
            "DATABASE_URL": self.DATABASE_URL,
            "GEMINI_API_KEY": self.GEMINI_API_KEY,
            "PINECONE_API_KEY": self.PINECONE_API_KEY,
        }
        missing = [k for k, v in required.items() if not v]
        if missing:
            raise RuntimeError(
                f"Missing required environment variables: {', '.join(missing)}\n"
                "Check your .env file or deployment secrets."
            )
        # Whoever guesses this key can sign in as anyone, and guessing happens offline.
        if self.is_production and len(self.SECRET_KEY) < 32:
            raise RuntimeError(
                "SECRET_KEY is too short to be safe. Set one of at least 32 characters, for example "
                "from: python -c 'import secrets; print(secrets.token_hex(32))'"
            )


settings = Settings()
