---
id: TRG-GUIDE-MIGRATION-1.0
title: Migrating to the trageti 1.0 line
status: draft
owner: trageti maintainers
version: 0.3.0
last-reviewed: 2026-12-25
supersedes: []
---

# Migrating to the trageti 1.0 line

This guide lists every change on the way from `0.4.2-alpha.0` to 1.0 that can require a change in your code or deployment. Each entry says what changed, how you would notice, and what to do. Additive features are not listed; see the changelog for those.

No database migration is needed for any of these: the on-disk schema is unchanged since `0.4.x`.

## 1. Runtime and installation

| Change                                                                                                                | You notice it when                                                          | What to do                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Node 22 or later is required (`engines.node >=22.0.0`).                                                               | Install warns or fails on Node 18 or 20.                                    | Upgrade Node. Node 18 and 20 are past end-of-life.                                                                                    |
| `better-sqlite3` is an optional peer, with floor `>=11.0.0`. It is loaded only when trageti opens a database by path. | Opening by path throws `MissingPeerDependencyError` if it is not installed. | Install `better-sqlite3`, or open the database yourself (for example with a drop-in fork under an npm alias) and pass the connection. |
| The `sqlite-vec` peer range is `^0.1.9`.                                                                              | An older `sqlite-vec` produces a peer warning; a newer 0.2 line does too.   | Install `sqlite-vec@^0.1.9`. After any `sqlite-vec` upgrade, rebuild vector tables with a staging-swap `reindexNamespace()`.          |

## 2. Opening a store

| Change                                                                                                                                                                  | You notice it when                                                                                              | What to do                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `TragetiStore.create()` no longer prepares a connection you opened. It does not set WAL mode, a busy timeout or the temp store, and does not load `sqlite-vec` into it. | A vector namespace throws `MissingPeerDependencyError` on first index; a `TRGT_NON_WAL_MODE` warning is logged. | Configure the connection yourself, or pass `prepare: {}` to have trageti do it. Databases opened by path are prepared as before. |
| `prepareDatabase({ pragmas })` rejects `key`, `rekey`, `hexkey`, `textkey` and `cipher*`.                                                                               | A `ValidationError` when a key pragma is passed.                                                                | Apply key material on the connection before passing it to trageti.                                                               |

## 3. Writing

| Change                                                                                                           | You notice it when                                                                                        | What to do                                                                                  |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A link's `validFrom` must not be earlier than the later of its two endpoints' `validFrom`.                       | `writeLink()` or `writeEpisodeBundle()` throws `ValidationError`; the message names both endpoint values. | Set the link's `validFrom` to the later endpoint value. Links already stored are untouched. |
| `advanced.closeAssertion()` respects namespace operation locks.                                                  | It throws `NAMESPACE_OPERATION_LOCKED` during a reindex.                                                  | Retry after the operation finishes.                                                         |
| Every mutation runs in an immediate transaction. A busy database is reported as `StoreBusyError` (`STORE_BUSY`). | A typed error where a raw `SQLITE_BUSY` could appear before.                                              | Retry the call. Nothing was written.                                                        |
| The default stale threshold for a crashed operation's lock is 15 minutes, not 24 hours.                          | A lock left by a killed process clears sooner.                                                            | Set `operationLocks` if you need other timing. Use the same values in every process.        |

## 4. Retrieval

| Change                                                                                                                         | You notice it when                                                                                                                                                                                                    | What to do                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| With a reranker, `RetrievedAssertion.score` is the reranker score. The first-stage score moved to `scores.firstStage`.         | Thresholds on `score` behave differently for reranked queries.                                                                                                                                                        | Read `scores.firstStage` if you need the first-stage value. Without a reranker nothing changes.             |
| `RetrievedAssertion.scores` and `RetrievalMeta.rerankApplied` are new required fields.                                         | TypeScript errors where you construct these objects by hand (middleware `after` hooks, test doubles).                                                                                                                 | Add `scores: { firstStage: score }` and `rerankApplied: false`.                                             |
| `rerankCandidateLimit` must be at least `limit`.                                                                               | `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`.                                                                                                                                                                           | Raise it, or leave it unset (default `limit * 3`).                                                          |
| The default scorer applies recency as a boost on relevance (`recencyMode: 'position-boost'`, 25%), not as a third ranked list. | The same query can return results in a different order, and `score` values differ. Results no longer change with the candidate pool size, and recent but weakly relevant assertions no longer displace relevant ones. | Nothing, usually. For the earlier ordering, pass `scorer: new RRFScorer({ recencyMode: 'position-rank' })`. |
| Reranker ties are ordered by `validFrom` descending, `createdAt` ascending, `id` ascending.                                    | Tied results appear in a different order.                                                                                                                                                                             | Nothing; the order is now deterministic.                                                                    |
| `explain()` throws the same typed error as `retrieve()` when `retrievalStrategy: 'vector'` cannot run.                         | An exception where a note was returned before.                                                                                                                                                                        | Catch it, or use `'hybrid'`.                                                                                |
| Graph traversal does not start from an assertion that is not valid at the anchor.                                              | `getConnected()` and `findPath()` return fewer links from a future or expired origin.                                                                                                                                 | Custom `GraphQueryAdapter` implementations must apply the same rule.                                        |

## 4b. Vector search speed on existing databases

Nothing breaks, and results do not change. Namespaces created from this version on use a faster nearest-neighbour search. A namespace created earlier keeps the previous full scan until its vector table is recreated. To move it, run `reindexNamespace(namespace)` once with the default staging-swap strategy and the namespace's embedding provider. trageti never recreates a vector table by itself.

## 5. Deleting and indexing

| Change                                                                                                 | You notice it when                                      | What to do                                                                       |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `deleteNamespace()` returns a result object with counts and `physicalCleanupPending`, not `undefined`. | Code that asserted `undefined`.                         | Use the result. Call `purgeErasedData()` afterwards to remove physical remnants. |
| A table that declares `assertionIdColumn` requires `cascade: true` on `deleteNamespace()`.             | `REFERENCED_EXTENSION_TABLE`.                           | Pass `cascade: true`.                                                            |
| `NormalizedNewAssertion` carries `extensions`.                                                         | TypeScript errors in hand-built validator test doubles. | Add `extensions: {}`.                                                            |
| Re-indexing an assertion that is already indexed now replaces its vector. It used to throw.            | Nothing breaks.                                         | Nothing.                                                                         |

## Change log

| Version | Date       | Change                                                                                          |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- |
| 0.1.0   | 2026-12-25 | Initial guide covering phases T1 to T3.                                                         |
| 0.2.0   | 2026-12-25 | `sqlite-vec` peer floor `^0.1.9`; added the note on vector search speed for existing databases. |
| 0.3.0   | 2026-12-25 | Recorded the new default recency mode.                                                          |
