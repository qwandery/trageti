---
'trageti': minor
---

Faster vector search and a configurable candidate pool.

- **Vector search is several times faster on new namespaces.** Vector tables are now created with the cosine metric and searched with sqlite-vec's nearest-neighbour query. Results are identical to the previous full scan. A namespace created by an earlier version keeps the full scan until you run `reindexNamespace(namespace)` once (staging-swap, the default).
- **New `candidatePoolSize` option** on `retrieve()`, `explain()` and `assembleContext()`: how many first-stage candidates each branch fetches before scoring. The default is unchanged (`limit * 3`). An invalid value throws the new error code `RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE`.
- **The `sqlite-vec` peer range is now `^0.1.9`.**
