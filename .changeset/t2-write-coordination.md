---
'trageti': patch
---

Define and test multi-process writes.

- Every mutating method now writes inside an immediate transaction, with its namespace operation-lock check inside the same transaction.
- A busy database surfaces as the new `StoreBusyError` (code `STORE_BUSY`, with the driver's `sqliteCode`). No untyped `SQLITE_BUSY` escapes a public method.
- A mutation called inside a transaction the host already holds joins it as a savepoint.
- Indexing repeats its lock check in the write transaction, after the embedding provider returns.
- The reindex lock heartbeat is now time-based (default 30 s) and the stale threshold is configurable through `operationLocks: { heartbeatMs, staleAfterMs }`. The default threshold drops from 24 hours to 15 minutes. A reindex that loses its lock stops with the new code `REINDEX_LOCK_LOST` before any swap.
- Supported: several processes on one host, WAL mode, local filesystem.
