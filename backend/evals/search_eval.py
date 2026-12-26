"""
Measures search quality on a fixed set of 60 questions whose right passage is known.

    recall@1  the right passage came first
    recall@5  it was among the five given to the model (if not, the answer can't be right)
    MRR       1 / its position, averaged: rewards ranking it higher

Keyword search is the app's real query on a real Postgres. Pinecone is replaced by an exact comparison of saved embeddings, so it runs without a key or a bill.
"""

import array
import base64
import json
from math import sqrt
from pathlib import Path

from app.database import AsyncSessionLocal
from app.models import Document, DocumentChunk, User
from app.services.retrieval_service import keyword_search

HERE = Path(__file__).parent


def read(name: str) -> list[list[str]]:
    return [line.split("|") for line in (HERE / name).read_text(encoding="utf-8").splitlines() if line.strip()]


def load_embeddings() -> dict[str, list[float]]:
    out = {}
    for key, packed in json.loads((HERE / "embeddings.json").read_text()).items():
        values = array.array("f", base64.b64decode(packed))
        length = sqrt(sum(v * v for v in values))
        out[key] = [v / length for v in values]
    return out


def similarity(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def score(rankings: list[tuple[str, list[str]]]) -> dict[str, float]:
    positions = [ids.index(right) + 1 if right in ids else None for right, ids in rankings]
    n = len(positions)
    return {
        "recall@1": sum(p == 1 for p in positions) / n,
        "recall@5": sum(p is not None and p <= 5 for p in positions) / n,
        "mrr": sum(1 / p for p in positions if p) / n,
    }


def merge(*rankings: list[str]) -> list[str]:
    """
    Reciprocal Rank Fusion, the usual way to build hybrid search. The app doesn't use it:
    it is measured here so that decision is checked again whenever the questions change.
    """
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, item in enumerate(ranking, start=1):
            scores[item] = scores.get(item, 0.0) + 1 / (60 + rank)
    return sorted(scores, key=scores.__getitem__, reverse=True)


async def evaluate() -> dict[str, dict[str, dict[str, float]]]:
    """{"all" | "meaning" | "exact": {"semantic" | "keyword" | "merged": scores}}"""
    embeddings = load_embeddings()
    passages, questions = read("passages.txt"), read("questions.txt")

    async with AsyncSessionLocal() as db:  # rolled back at the end: nothing is left behind
        user = User(email="search-eval@example.invalid", password="-")
        db.add(user)
        await db.flush()
        doc = Document(filename="eval.pdf", minio_path="-", user_id=user.id, status="ready")
        db.add(doc)
        await db.flush()
        db.add_all(
            DocumentChunk(document_id=doc.id, user_id=user.id, chunk_index=i, content=text)
            for i, (_, text) in enumerate(passages)
        )
        await db.flush()

        names = {f"{doc.id}_{i}": name for i, (name, _) in enumerate(passages)}
        vectors = {f"{doc.id}_{i}": embeddings[f"D:{text}"] for i, (_, text) in enumerate(passages)}
        results: dict[str, dict[str, list]] = {}
        for right, category, question in questions:
            q = embeddings[f"Q:{question}"]
            order = sorted(vectors, key=lambda i: similarity(q, vectors[i]), reverse=True)[:20]
            keyword = [p.id for p in await keyword_search(db, question, user.id, limit=20)]
            legs = {"semantic": order, "keyword": keyword, "merged": merge(order, keyword)}
            for group in ("all", category):
                for leg, ranking in legs.items():
                    ids = [names[i] for i in ranking[:10]]
                    results.setdefault(group, {}).setdefault(leg, []).append((right, ids))
        await db.rollback()
    return {g: {leg: score(r) for leg, r in legs.items()} for g, legs in results.items()}


def report(results: dict) -> str:
    lines = [f"{'questions':<10}{'search':<10}{'recall@1':>9}{'recall@5':>9}{'MRR':>7}"]
    for group, legs in results.items():
        for leg, s in legs.items():
            lines.append(f"{group:<10}{leg:<10}{s['recall@1']:>9.1%}{s['recall@5']:>9.1%}{s['mrr']:>7.3f}")
    return "\n".join(lines)


if __name__ == "__main__":
    import asyncio
    print(report(asyncio.run(evaluate())))
    e = load_embeddings()
    pairs = sorted(((similarity(e[f"Q:{a}"], e[f"Q:{b}"]), kind, a, b) for kind, a, b in read("cache_pairs.txt")), reverse=True)
    print("\nIf answers were cached by similarity: closest questions with DIFFERENT answers")
    for value, kind, a, b in [p for p in pairs if p[1] == "different"][:3]:
        print(f"  {value:.3f}  {a}\n         {b}")
    print("and the least similar questions with the SAME answer")
    for value, kind, a, b in [p for p in pairs if p[1] == "same"][-3:]:
        print(f"  {value:.3f}  {a}\n         {b}")
