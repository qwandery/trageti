---
'trageti': patch
---

`TragetiStore.create()` no longer changes a connection the host opened. When `database` is an open connection, trageti leaves its journal mode, busy timeout and temp store as they are and does not load `sqlite-vec` into it. Pass `prepare: { ... }` to have trageti apply its usual preparation. A database opened by path is prepared as before. The connection verifier still turns on foreign-key enforcement.

Hosts that passed their own connection and relied on trageti to set WAL mode or load `sqlite-vec` must now do so themselves or pass `prepare: {}`.
