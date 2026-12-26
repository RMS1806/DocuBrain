"""
app/services/rag_service.py

RAG pipeline: embeddings, vector store operations, and LLM streaming.
Pinecone client access is delegated to the infrastructure layer.
"""

import logging
import time
from collections.abc import AsyncIterator
from typing import Any

import anyio
from google.genai import types
from langchain_google_genai import ChatGoogleGenerativeAI

from app.config import settings
from app.core.circuit_breaker import gemini_breaker, pinecone_breaker
from app.infrastructure.gemini_client import get_gemini_client
from app.infrastructure.pinecone_client import EMBED_DIMENSIONS, get_pinecone_index

logger = logging.getLogger(__name__)

CHUNK_SIZE = 1500
CHUNK_OVERLAP = 100
EMBED_BATCH_SIZE = 20
UPSERT_BATCH_SIZE = 100


def chunk_text(text: str) -> list[str]:
    chunks: list[str] = []
    start = 0
    while start < len(text):
        chunk = text[start: start + CHUNK_SIZE]
        if chunk.strip():  # Gemini rejects blank input
            chunks.append(chunk)
        if start + CHUNK_SIZE >= len(text):
            break  # the rest would only repeat this chunk's overlap
        start += CHUNK_SIZE - CHUNK_OVERLAP
    return chunks


# ── Sync (Celery worker, or a worker thread) ──────────────────────────────────

def embed_texts_sync(texts: list[str], task_type: str = "RETRIEVAL_DOCUMENT") -> list[list[float]]:
    embeddings: list[list[float]] = []
    for i in range(0, len(texts), EMBED_BATCH_SIZE):
        if i:
            time.sleep(0.5)  # stay well under the free-tier per-minute limit
        result = get_gemini_client().models.embed_content(
            model=settings.GEMINI_EMBED_MODEL,
            contents=texts[i: i + EMBED_BATCH_SIZE],
            config=types.EmbedContentConfig(
                task_type=task_type, output_dimensionality=EMBED_DIMENSIONS
            ),
        )
        embeddings.extend(e.values for e in result.embeddings)
    return embeddings


def add_to_vector_store(text: str, metadata: dict) -> int:
    """Chunk, embed and upsert a document. Returns the number of chunks stored."""
    chunks = chunk_text(text)
    embeddings = embed_texts_sync(chunks)
    doc_id = metadata["doc_id"]

    vectors = [
        (f"{doc_id}_{i}", emb, {"text": chunk, **metadata})
        for i, (chunk, emb) in enumerate(zip(chunks, embeddings, strict=True))
    ]
    index = get_pinecone_index()
    for i in range(0, len(vectors), UPSERT_BATCH_SIZE):
        index.upsert(
            vectors=vectors[i: i + UPSERT_BATCH_SIZE], namespace=settings.PINECONE_NAMESPACE
        )

    logger.info("Upserted %d chunk(s) for doc_id=%s into Pinecone.", len(chunks), doc_id)
    return len(chunks)


def _listed_ids(page: Any) -> list[str]:
    """index.list() yields pages of ids or of objects with an id, depending on SDK version."""
    return [getattr(item, "id", item) for item in getattr(page, "vectors", page)]


def delete_from_vector_store(doc_id: int) -> None:
    """
    Remove every chunk of a document.

    Deletes by id prefix ("{doc_id}_"), the method Pinecone supports on serverless
    indexes. Raises on failure: the caller must not report a document as purged while
    its text can still be retrieved in chat.
    """
    index = get_pinecone_index()
    namespace = settings.PINECONE_NAMESPACE
    deleted = 0
    # Collect first — deleting while paginating could skip ids.
    pages = [_listed_ids(page) for page in index.list(prefix=f"{doc_id}_", namespace=namespace)]
    for ids in pages:
        if ids:
            index.delete(ids=ids, namespace=namespace)
            deleted += len(ids)
    logger.info("Purged %d chunk(s) of doc_id=%d from Pinecone.", deleted, doc_id)


# ── Async (FastAPI routes) ────────────────────────────────────────────────────

async def delete_from_vector_store_async(doc_id: int) -> None:
    await pinecone_breaker.call(
        lambda: anyio.to_thread.run_sync(delete_from_vector_store, doc_id)
    )


def _build_prompt(context: str, history_block: str, question: str) -> str:
    return (
        "You are an AI study assistant helping students understand their course material. "
        "Answer based only on the document context provided. If the context does not "
        "contain the answer, say so.\n\n"
        f"--- DOCUMENT CONTEXT ---\n{context}\n\n"
        f"--- CONVERSATION HISTORY ---\n"
        f"{history_block or '(Start of conversation)'}\n\n"
        f"--- CURRENT QUESTION ---\nUser: {question}\n\n"
        "Answer concisely, citing the source document by name where relevant."
    )


def _chunk_to_text(content: str | list) -> str:
    """Newer Gemini models return a list of content parts instead of a plain string."""
    if isinstance(content, str):
        return content
    return "".join(
        part if isinstance(part, str) else part.get("text", "")
        for part in content
        if isinstance(part, str) or part.get("type", "text") == "text"
    )


async def stream_rag_response(
    query_text: str,
    history: list[dict[str, str]],
    user_id: int,
) -> AsyncIterator[dict]:
    """
    Embed query → Pinecone similarity search → build prompt → stream Gemini tokens.

    `history` is the conversation *before* this question.
    Yields {"type": "token", "value": str} events, then one {"type": "sources"} event.
    Raises CircuitOpenError when Gemini or Pinecone is known to be down.
    """
    q_embedding = (
        await gemini_breaker.call(
            lambda: anyio.to_thread.run_sync(embed_texts_sync, [query_text], "RETRIEVAL_QUERY")
        )
    )[0]

    def _pinecone_query():
        return get_pinecone_index().query(
            vector=q_embedding,
            top_k=5,
            include_metadata=True,
            filter={"user_id": user_id},
            namespace=settings.PINECONE_NAMESPACE,
        )

    response = await pinecone_breaker.call(lambda: anyio.to_thread.run_sync(_pinecone_query))

    passages: list[str] = []
    sources: list[str] = []
    for match in response.matches:
        meta = match.metadata or {}
        if not meta.get("text"):
            continue
        source = meta.get("source", "Unknown")
        passages.append(f"[Source: {source}]\n{meta['text']}")
        if source not in sources:
            sources.append(source)

    context_text = "\n\n---\n\n".join(passages) or "No relevant documents found."
    history_block = "\n".join(
        f"{'User' if m['role'] == 'user' else 'Assistant'}: {m['content']}" for m in history
    )

    model = ChatGoogleGenerativeAI(
        model=settings.GEMINI_CHAT_MODEL,
        temperature=0.7,
        google_api_key=settings.GEMINI_API_KEY,
    )
    async for chunk in model.astream(_build_prompt(context_text, history_block, query_text)):
        text = _chunk_to_text(chunk.content)
        if text:
            yield {"type": "token", "value": text}

    yield {"type": "sources", "value": sources}
