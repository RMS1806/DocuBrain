# Search quality tests

60 questions about 50 short study passages, with the right passage known for each. 39 ask in
different words from the passage ("meaning"), 21 use its exact terms ("exact"). The passages
include look-alikes on purpose: LRU and LFU, HTTP 502 and 503, SQLSTATE 40001 and 40P01.

They run on every pull request (`tests/test_ai_ops.py`) and fail the build if search gets
worse. Embeddings are saved in `embeddings.json`, so no key or money is needed.

```
docker exec -w /code -e PYTHONPATH=/code docubrain_backend python evals/search_eval.py
```

## Results, 27 December 2026

| Search | right passage first | in the top 5 | MRR |
|---|---|---|---|
| **Semantic (used)** | **93.3%** | **98.3%** | **0.958** |
| Keyword (standby) | 63.3% | 80.0% | 0.703 |
| Merged, equal weight | 78.3% | 91.7% | 0.851 |

## Decisions this led to

- **Semantic and keyword results are not merged.** Merging lost at every keyword weight tried
  (1, 0.5, 0.25, 0.1) and with three keyword formulas. Keyword search is the standby instead.
- **Answers are not cached by similarity.** "Which experiment *supports* the hypothesis" and
  "*contradicts* the hypothesis" score 0.963, above many pairs that do share an answer. No
  threshold is both useful and safe.

## Limits

The set is small, was written for this project, and is about computer science. It is good at
catching a change that makes search worse. It does not predict accuracy on other documents.
