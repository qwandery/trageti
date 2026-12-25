---
'trageti': patch
---

Bound the reranker and make its failure mode a choice.

- New `rerankTimeoutMs` (store and query level). The reranker receives an `AbortSignal` that aborts at the deadline or on the caller's signal. A reranker that ignores the signal is abandoned at the deadline and its late result is discarded. A timeout throws `RetrievalInputError` with the new code `RERANKER_TIMEOUT`.
- New `rerankFailureMode: 'throw' | 'fallback'` (default `'throw'`). `'fallback'` returns first-stage order on a reranker error, timeout or invalid output, adds a `TRGT_RERANKER_FALLBACK` warning to `meta.warnings` and logs it at warn. A cancellation by the caller always rejects.
- New required field `RetrievalMeta.rerankApplied`. Code that constructs `RetrievalMeta` objects must add it.
- Invalid `rerankTimeoutMs` or `rerankFailureMode` values throw the new code `RETRIEVAL_INVALID_RERANK_OPTION` at query level and `ValidationError` at store construction.
- `assembleContext` accepts and forwards both options.
