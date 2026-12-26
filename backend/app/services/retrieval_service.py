"""
app/services/retrieval_service.py

Finds the passages an answer is based on.

Semantic search (Pinecone) does the work. Postgres keyword search is a warm standby: when
Pinecone or the embedding model is down or slow, it answers instead of an error page.

The two are deliberately not merged. On our test questions, merging them ranked the right
passage lower than semantic search alone, at every weighting tried — see evals/README.md.
"""

import asyncio
import logging
import time
from dataclasses import dataclass

import anyio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.circuit_breaker import gemini_breaker, pinecone_breaker
from app.database import AsyncSessionLocal
from app.infrastructure.pinecone_client import get_pinecone_index

logger = logging.getLogger(__name__)

TOP_K = 5               # passages given to the model
STEP_TIMEOUT = 8.0      # seconds each outside call may take before the standby takes over


@dataclass(frozen=True)
class Passage:
    id: str             # "{document_id}_{chunk_index}", the same in Pinecone and Postgres
    source: str
    text: str


# Any matching word counts, and rare words count more (inverse document frequency, over this
# user's own passages). Postgres' built-in ts_rank has no notion of rarity, so "what does the
# lecture say about paging" would rank every passage containing "lecture" as highly.
_KEYWORD_SQL = text("""
    WITH terms AS (
        SELECT DISTINCT unnest(tsvector_to_array(to_tsvector('english', :query))) AS term
    ), hits AS (
        SELECT c.id, t.term
        FROM terms t
        JOIN document_chunks c ON c.user_id = :user_id AND c.tsv @@ quote_literal(t.term)::tsquery
    ), weights AS (
        SELECT term, ln(1 + (SELECT count(*) FROM document_chunks WHERE user_id = :user_id)::float / count(*)) AS weight
        FROM hits GROUP BY term
    ), best AS (
        SELECT h.id, sum(w.weight) AS score FROM hits h JOIN weights w USING (term)
        GROUP BY h.id ORDER BY score DESC, h.id LIMIT :limit
    )
    SELECT c.document_id, c.chunk_index, c.content, d.filename
    FROM best b JOIN document_chunks c USING (id) JOIN documents d ON d.id = c.document_id
    ORDER BY b.score DESC, b.id
""")


async def keyword_search(db: AsyncSession, query: str, user_id: int, limit: int = TOP_K) -> list[Passage]:
    rows = await db.execute(_KEYWORD_SQL, {"query": query, "user_id": user_id, "limit": limit})
    return [Passage(f"{r.document_id}_{r.chunk_index}", r.filename, r.content) for r in rows]


async def _in_thread(function, *args):
    """Run a blocking SDK call, giving up (but not waiting for the thread) after the timeout."""
    return await asyncio.wait_for(
        anyio.to_thread.run_sync(function, *args, abandon_on_cancel=True), STEP_TIMEOUT
    )


async def semantic_search(query: str, user_id: int, limit: int = TOP_K) -> list[Passage]:
    from app.services.rag_service import embed_texts_sync  # rag_service imports this module

    [embedding] = await gemini_breaker.call(lambda: _in_thread(embed_texts_sync, [query], "RETRIEVAL_QUERY"))

    def query_index():
        return get_pinecone_index().query(
            vector=embedding, top_k=limit, include_metadata=True,
            filter={"user_id": user_id}, namespace=settings.PINECONE_NAMESPACE,
        )

    response = await pinecone_breaker.call(lambda: _in_thread(query_index))
    return [
        Passage(m.id, m.metadata.get("source", "Unknown"), m.metadata["text"])
        for m in response.matches
        if m.metadata and m.metadata.get("text")
    ]


async def search(query: str, user_id: int) -> tuple[list[Passage], str, int]:
    """Returns (passages, mode, milliseconds); mode is "semantic" or, on standby, "keyword"."""
    start = time.perf_counter()
    mode = "semantic"
    try:
        passages = await semantic_search(query, user_id)
    except Exception as exc:
        mode = "keyword"
        logger.warning("Semantic search failed (%s), using keyword search", type(exc).__name__)
        try:
            async with AsyncSessionLocal() as db:
                passages = await keyword_search(db, query, user_id)
        except Exception as standby_exc:
            logger.error("Keyword search failed too: %s", standby_exc)
            raise exc from standby_exc
        if not passages:
            # "No match" from the weaker search must not become "it's not in your documents".
            raise
    return passages, mode, round((time.perf_counter() - start) * 1000)
