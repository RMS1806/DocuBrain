"""
migrations/env.py

Alembic environment configuration.
- Reads DATABASE_URL from app.config (single source of truth).
- Imports all models so autogenerate can diff against SQLAlchemy metadata.
- Runs synchronously (psycopg2) — Alembic does not support async drivers.
"""

from logging.config import fileConfig
from sqlalchemy import engine_from_config, pool
from alembic import context

# ── Load app config ────────────────────────────────────────────────────────────
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app.database import SYNC_DATABASE_URL, Base, sync_connect_args

# Importing the package registers every model in Base.metadata. Without it, autogenerate
# would see the tables as removed and generate DROP TABLEs.
import app.models  # noqa: F401

# ── Alembic config object ──────────────────────────────────────────────────────
config = context.config

# Sync (psycopg2) URL. SYNC_DATABASE_URL lets migrations go straight to Postgres while
# the app goes through PgBouncer. Escape "%": configparser treats it as interpolation,
# so a URL-encoded password would crash here.
config.set_main_option("sqlalchemy.url", SYNC_DATABASE_URL.replace("%", "%%"))

if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations without a live DB connection (generates SQL script)."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations against a live DB connection."""
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args=sync_connect_args,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
