---
'trageti': patch
---

Make result scores explain result order, and make `explain()` agree with `retrieve()`.

- `RetrievedAssertion.score` is now the value that determined the result's position: the reranker score when a reranker scored it, otherwise the first-stage score. Results are ordered by non-increasing `score`.
- New required field `RetrievedAssertion.scores: { firstStage, rerank? }`. Code that constructs `RetrievedAssertion` objects (middleware `after` hooks, test doubles) must add it.
- Reranker ties are ordered by the determinism tuple (`validFrom` descending, `createdAt` ascending, `id` ascending) instead of first-stage position.
- `rerankCandidateLimit` must be a positive integer not less than `limit`. Violations throw `RetrievalInputError` with the new code `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT` (previously `RETRIEVAL_INVALID_LIMIT` for a non-positive value, and silently accepted when smaller than `limit`).
- `explain()` now throws the same typed error as `retrieve()` when `retrievalStrategy: 'vector'` is blocked (vectorless namespace, no embedding provider, `sqlite-vec` not loaded, vector table missing). Hybrid still reports the BM25 fallback in `notes`.
- README: new "Choosing IDs" section (IDs are database-global); `matchedCount`, `scores` and the link and traversal validity rules are documented; the reserved-word claim for extension columns is corrected.
