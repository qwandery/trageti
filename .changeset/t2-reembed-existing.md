---
'trageti': patch
---

Fix re-embedding an assertion that is already indexed. `indexAssertion`, `indexBatch` and `reindexNamespace({ strategy: 'in-place' })` failed with a UNIQUE constraint error when the assertion already had an embedding, because vec0 tables do not honour `INSERT OR REPLACE`. The stored vector is now replaced inside one transaction.
