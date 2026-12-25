---
id: TRG-ADR-0002
title: Multi-process write coordination uses SQLite immediate transactions
status: accepted
owner: trageti maintainers
version: 1.0.0
last-reviewed: 2026-12-25
supersedes: []
---

# ADR-0002: Multi-process write coordination uses SQLite immediate transactions

## Context

The earlier contract said trageti "does not coordinate multi-process writes without caller-provided locking". Hosts with more than one writer process (for example a desktop application plus a background worker) need a defined, tested guarantee.

Before this decision, write transactions were deferred, and the namespace operation-lock check ran before the write, outside its transaction. Two problems followed:

- A deferred transaction that upgrades from read to write can fail with `SQLITE_BUSY` regardless of `busy_timeout`.
- Another process could take a namespace lock between the check and the write.

## Options

| Option | Description                                                                                                                               | For                                                                                 | Against                                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A      | A single-writer lease with a heartbeat in the lock table, taken for every write                                                           | Explicit ownership                                                                  | Re-implements what SQLite already guarantees. A killed writer leaves a lease that only wall-clock expiry clears, and clock skew can expire a live one. Adds a write to every write. |
| B      | SQLite-native serialization: `BEGIN IMMEDIATE` for every mutation, with the lock check inside the same transaction and a typed busy error | Crash-safe by construction. No new schema. No liveness problem for ordinary writes. | Scope is one host and a local filesystem.                                                                                                                                           |

## Decision

**Option B**, approved by the owner as decision D-03 (roadmap recommendation R-03).

- Every mutating public method runs its writes through `runImmediate` (`src/internal/tx.ts`), which is `BEGIN IMMEDIATE` outside a transaction.
- The namespace operation-lock check runs inside that transaction.
- A busy database surfaces as `StoreBusyError` (`STORE_BUSY`) carrying the driver's result code. Retry beyond `busy_timeout` is the caller's policy.
- A write transaction is never held across an `await` of caller code. Indexing embeds first, then writes; the lock check is repeated inside the write transaction because a namespace operation can start while the provider is working.
- The per-namespace operation lock remains only for the one long, multi-transaction operation (`reindexNamespace`). Its heartbeat is time-based (default 30 s). The stale threshold is configurable (default 15 minutes, at least five heartbeats). A reindex that finds its lock gone stops with `REINDEX_LOCK_LOST` before the swap; the check is made inside the swap transaction.

### Mutations inside a host transaction

When the host already holds a transaction on the connection, a trageti mutation joins it as a savepoint. The host's transaction then decides when the write lock is taken and when the work commits or rolls back. A failed mutation rolls back only its own savepoint.

This is the behaviour of the driver's nested transactions and it is the only choice that neither commits the host's work early nor fails every nested call. It was listed as an open owner decision in the roadmap. It is implemented and tested as described here; the owner may still choose to forbid nested use instead, which would be a contract change recorded in a new ADR.

`purgeErasedData()` is the exception: it checkpoints the write-ahead log, which cannot happen inside a transaction, so it refuses with `PURGE_IN_TRANSACTION`.

## Consequences

- Supported: several processes on one host, one database file, WAL mode, local filesystem. Not supported: network filesystems and writers on more than one host.
- Single-process hosts see no change other than transaction mode.
- Every process sharing a database should configure the same `operationLocks` values.
- Verification: `test/integration/write-transactions.test.ts` (a statement trace over every mutator, forced contention, lock-check atomicity, host-transaction nesting), `test/integration/operation-lock-heartbeat.test.ts`, and `test/integration/multi-process.test.ts` (four writer processes; a killed lock holder).

## Change log

| Version | Date       | Change                                                          |
| ------- | ---------- | --------------------------------------------------------------- |
| 1.0.0   | 2026-12-25 | Accepted (owner decision D-03). Implemented in the same change. |
