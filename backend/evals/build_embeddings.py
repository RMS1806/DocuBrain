"""
Compute the embeddings the search tests use, once, and save them.

Run only after changing the .txt files or the embedding model:
    docker exec -w /code -e PYTHONPATH=/code docubrain_backend python evals/build_embeddings.py

Saving them lets GitHub test search quality without an API key or any cost. Paced for the
free tier (100 texts a minute) and resumable: finished texts are never sent again.
"""

import array
import base64
import json
import time
from pathlib import Path

from google.genai import types

from app.config import settings
from app.infrastructure.gemini_client import get_gemini_client

HERE = Path(__file__).parent
OUT = HERE / "embeddings.json"
BATCH = 20
PAUSE_SECONDS = 16


def read(name: str) -> list[list[str]]:
    return [line.split("|") for line in (HERE / name).read_text(encoding="utf-8").splitlines() if line.strip()]


def main() -> None:
    wanted = {f"D:{p[1]}": (p[1], "RETRIEVAL_DOCUMENT") for p in read("passages.txt")}
    wanted |= {f"Q:{q[2]}": (q[2], "RETRIEVAL_QUERY") for q in read("questions.txt")}
    wanted |= {f"Q:{q}": (q, "RETRIEVAL_QUERY") for pair in read("cache_pairs.txt") for q in pair[1:]}
    done = json.loads(OUT.read_text()) if OUT.exists() else {}
    done = {k: v for k, v in done.items() if k in wanted}

    for task in ("RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"):
        todo = [k for k, (_, t) in wanted.items() if t == task and k not in done]
        for i in range(0, len(todo), BATCH):
            keys = todo[i: i + BATCH]
            result = get_gemini_client().models.embed_content(
                model=settings.GEMINI_EMBED_MODEL,
                contents=[wanted[k][0] for k in keys],
                config=types.EmbedContentConfig(task_type=task, output_dimensionality=768),
            )
            for key, item in zip(keys, result.embeddings, strict=True):
                done[key] = base64.b64encode(array.array("f", item.values).tobytes()).decode()
            OUT.write_text(json.dumps(done, indent=0))
            print(f"{len(done)}/{len(wanted)}", flush=True)
            time.sleep(PAUSE_SECONDS)


if __name__ == "__main__":
    main()
