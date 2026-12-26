"""
app/models/ai_ops.py

DocumentChunk — a copy of each passage in Postgres, so keyword search can stand in for Pinecone.
LLMTrace      — one row per AI request: timings, tokens, cost, outcome. Never any text the
                user wrote or received, so operators can't read private conversations here.
AIIncident    — a problem the detector found, what it did about it, and the likely cause.
"""

from datetime import datetime

from sqlalchemy import BigInteger, Boolean, Computed, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy import UniqueConstraint, Index, text
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class DocumentChunk(Base):
    __tablename__ = "document_chunks"
    __table_args__ = (
        UniqueConstraint("document_id", "chunk_index", name="uq_document_chunks_position"),
        Index("ix_document_chunks_tsv", "tsv", postgresql_using="gin"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    document_id: Mapped[int] = mapped_column(Integer, ForeignKey("documents.id", ondelete="CASCADE"))
    user_id: Mapped[int] = mapped_column(Integer, index=True)
    chunk_index: Mapped[int] = mapped_column(Integer)
    content: Mapped[str] = mapped_column(Text)
    tsv: Mapped[str] = mapped_column(TSVECTOR, Computed("to_tsvector('english', content)", persisted=True))


class LLMTrace(Base):
    __tablename__ = "llm_traces"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, index=True)
    user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("users.id", ondelete="SET NULL"))
    correlation_id: Mapped[str | None] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(20))               # chat | quiz | flashcard
    status: Mapped[str] = mapped_column(String(20))             # ok | error | cancelled
    model: Mapped[str | None] = mapped_column(String(80))       # the model that answered
    primary_failed: Mapped[bool] = mapped_column(Boolean, default=False)
    retrieval_mode: Mapped[str | None] = mapped_column(String(20))  # semantic | keyword
    retrieval_ms: Mapped[int | None] = mapped_column(Integer)
    ttft_ms: Mapped[int | None] = mapped_column(Integer)        # time to first token
    total_ms: Mapped[int] = mapped_column(Integer)
    input_tokens: Mapped[int | None] = mapped_column(Integer)
    output_tokens: Mapped[int | None] = mapped_column(Integer)
    cost_usd: Mapped[float | None] = mapped_column(Float)       # estimate at list price
    error_type: Mapped[str | None] = mapped_column(String(80))


class AIIncident(Base):
    __tablename__ = "ai_incidents"
    __table_args__ = (
        Index("uq_ai_incidents_open_kind", "kind", unique=True, postgresql_where=text("resolved_at IS NULL")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    kind: Mapped[str] = mapped_column(String(40))
    severity: Mapped[str] = mapped_column(String(10))           # critical | warning
    opened_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, index=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)
    summary: Mapped[str] = mapped_column(Text)
    evidence: Mapped[dict] = mapped_column(JSONB)
    analysis: Mapped[str | None] = mapped_column(Text)
    analysis_by: Mapped[str | None] = mapped_column(String(80))  # a model name, or "rules"
    remediation: Mapped[str | None] = mapped_column(Text)
