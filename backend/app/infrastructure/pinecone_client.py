"""
app/infrastructure/pinecone_client.py

Pinecone vector database client.

Created on first use, not at import time: a Pinecone outage must not stop the API
from booting (login, document lists and quizzes don't need it). The index handle is
cached because building one costs an extra HTTP round-trip.
"""

import logging
import threading

from pinecone import Pinecone, ServerlessSpec

from app.config import settings

logger = logging.getLogger(__name__)

EMBED_DIMENSIONS = 768

_index = None
_lock = threading.Lock()  # callers run in worker threads


def get_pinecone_index():
    global _index
    if _index is not None:
        return _index

    with _lock:
        if _index is None:
            if not settings.PINECONE_API_KEY:
                raise RuntimeError(
                    "Pinecone client is not initialised. Ensure PINECONE_API_KEY is set."
                )
            client = Pinecone(api_key=settings.PINECONE_API_KEY)
            if settings.PINECONE_INDEX_NAME not in client.list_indexes().names():
                logger.info("Creating Pinecone index: %s", settings.PINECONE_INDEX_NAME)
                client.create_index(
                    name=settings.PINECONE_INDEX_NAME,
                    dimension=EMBED_DIMENSIONS,
                    metric="cosine",
                    spec=ServerlessSpec(cloud="aws", region="us-east-1"),
                )
            _index = client.Index(settings.PINECONE_INDEX_NAME)
    return _index
