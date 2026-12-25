---
'trageti': patch
---

Make namespace erasure complete and verifiable.

- `deleteNamespace()` now zeroes the pages of the rows it deletes (`secure_delete` is on for the call and the connection's own setting is restored), removes operation-lock rows, and under `cascade` removes rows from extension tables that declare an `assertionIdColumn` as well as those with a `namespaceColumn`. It returns `{ namespace, deleted: {...counts}, physicalCleanupPending }` instead of nothing.
- New `purgeErasedData()` removes the physical remnants of deleted content: it merges the full-text index, optionally runs `VACUUM`, and checkpoints and truncates the write-ahead log. It reports `complete: false` when another connection held the log. It refuses to run inside a transaction (new code `PURGE_IN_TRANSACTION`).
- `deleteNamespace()` throws `SchemaExtensionError` before deleting anything if a registered extension table claims per-namespace rows but names no column to delete by, instead of silently skipping the table.
- A table that declares an `assertionIdColumn` now requires `cascade: true` on `deleteNamespace()`.
