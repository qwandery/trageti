---
id: TRG-SPEC-0.4-ADDENDUM-DRAFT
title: trageti Spec v0.3 Rev2 — v0.4.x Addendum (Draft)
status: draft
owner: Qwandery, Inc. (trageti maintainers)
version: 0.1.0
last-reviewed: 2026-12-07
supersedes: []
---

# trageti Spec Addendum for the 0.4.x Line (Draft)

**This draft does not take effect until the owner approves it.** Until then `_docs/specs/trageti-spec-v0.3-rev2.md` remains the only authoritative contract and nothing in this file is normative. It does not modify rev2, `trageti-spec-v0.3-verification.md`, README, CLAUDE.md or AGENTS.md. On approval the maintainers promote it to `_docs/specs/trageti-spec-v0.4-addendum.md` and apply §10 and §11 as separate, owner-approved changes (roadmap requirements TRG-T0-001 through TRG-T0-007).

## 1. Scope and precedence

1. This addendum documents behaviour **as implemented** in package `0.4.2-alpha.0` (repository HEAD `f4f7537`, `package.json:3`) that rev2 does not describe. Rev2 states the implemented package is `0.4.0-rev.0` (`rev2:5`); the 0.4.1-alpha.0, 0.4.1-alpha.1 and 0.4.2-alpha.0 changes (`CHANGELOG.md`, `.changeset/alpha-one-release.md`, `.changeset/alpha-two-release.md`) are covered here.
2. Precedence on approval: this addendum, then rev2, then `trageti-spec-v0.3.md`. Where this addendum and rev2 conflict, this addendum wins (ADD-01).
3. Clause labels `ADD-NN` are local to this document and are not requirement IDs. MUST/MUST NOT/SHOULD/MAY follow RFC 2119.
4. Where implemented behaviour is a known defect, the clause says so and names the amendment item in `trageti-spec-v1.0-amendment-draft.md` that supersedes it. Documenting a defect here does not endorse it.
5. Contract Scope (rev2 "Contract Scope") applies unchanged: everything below that adds a typed interface, error code, log code or migration is public contract once approved.

| Clause | Statement |
|---|---|
| ADD-01 | Precedence is addendum over rev2 over v0.3. The spec header status line MUST be read as "rev2 + addendum, implemented by package 0.4.x". |

### 1.1 Surfaces unchanged from rev2 (informative)

Reviewers can skip these; no 0.4.x change affects them beyond what the clauses below state.

- The async-only public API, `TragetiStore.create()` and low-level `new TragetiStore(db, options)` paths, `prepareDatabase()` defaults (WAL, `busy_timeout` 5000 ms, `temp_store` MEMORY, foreign keys on, sqlite-vec load) (`src/defaults/connection/prepareDatabase.ts`).
- Assertion, episode, citation and supersession write rules and baseline integrity checks (`TragetiStore.ts` `enforceStructuralInvariants`, `validateAssertionForWrite`).
- The determinism contract for first-stage ranking: `(score DESC, validFrom DESC, createdAt ASC, id ASC)` (`retrieve.ts:482-490`).
- The default scorer (`RRFScorer`) and the `LinearScorer`/deprecated `DefaultScorer` exports (`src/index.ts`).
- Log and error redaction rules: reranker and token-counter failures report only `errorCodeOf(err)`, never the thrown message, in line with rev2 "Security Considerations".
- Vectorless and vector namespace model, `upgradeNamespaceToVector`, schema-extension trust boundary.

## 2. Hybrid candidate generation (replaces rev2 "Step 3: Keyword Re-ranking")

Rev2 describes BM25 as re-scoring vector-selected candidates only. Implemented behaviour (`src/pipeline/retrieve.ts:305-380`) differs.

| Clause | Statement | Implementation |
|---|---|---|
| ADD-02 | In `hybrid` strategy with a usable vector branch and `queryText`, the vector branch and the BM25 branch MUST each select up to `limit * 3` temporally valid candidates independently, and the candidate set MUST be the union of both. | `retrieve.ts:328` (`runStep2Temporal`), `:346` (`runStep3Temporal`), `:375-379`; constant `OVERSAMPLE_MULTIPLIER = 3` in `src/internal/retrieval-defaults.ts` |
| ADD-03 | A candidate found by only one branch MUST carry `null` for the other branch's component (`scoreComponents.semanticDistance` or `bm25Score`). Scorers MUST tolerate either being `null` (RRF and Linear scorers do). | `retrieve.ts:423-440`; `RetrievedAssertion.scoreComponents` in `src/domain/types.ts` |
| ADD-04 | Temporal and filter predicates (namespace, anchor, window, entity/assertion type, `minConfidence`, `includeSuperseded`) MUST be applied inside each branch, so neither branch's candidate pool is bounded by the other. | `retrieve.ts:299-312` |
| ADD-05 | `RetrievalMeta.matchedCount` MUST be the count of assertions matching the namespace, filter and temporal predicates before retrieval ranking. `candidateCount` remains the count considered for scoring. | `retrieve.ts:308`, `:385`, `:633`; `RetrievalMeta` in `types.ts:293` |
| ADD-06 | In `hybrid` when the vector branch cannot run, retrieval MUST degrade to BM25 and add a `RetrievalWarning` with code `TRGT_RETRIEVE_VECTOR_SKIPPED` to `meta.warnings` (message `vector retrieval skipped: <REASON>`). `retrievalStrategy: 'vector'` MUST throw `RETRIEVAL_VECTOR_INDEX_NOT_READY` when the namespace has no readable vec0 table. | `retrieve.ts:234-250`; `TragetiStore.ts` `resolveQueryEmbedding` |
| ADD-07 | `oversample` is `limit * 3` for each branch; it is not caller-tunable. Separate per-branch candidate knobs are not part of 0.4.x. | `retrieve.ts:212` |

Known documentation defects (non-normative): `src/pipeline/retrieve.ts` comments at roughly `:337` and `:371` still describe BM25 as re-scoring only; `RetrievalQuery.rerankCandidateLimit`'s doc comment says "Default: limit * 4" while the code uses `OVERSAMPLE_MULTIPLIER` (3) at `retrieve.ts:493`.

## 3. Rerankers

| Clause | Statement | Implementation |
|---|---|---|
| ADD-08 | `IRetrievalReranker.rerank(candidates: RerankCandidate[], context: RerankingContext): number[] \| Promise<number[]>` is an opt-in second stage. `RerankCandidate` is `{ assertion, firstStageScore, scoreComponents }`; `RerankingContext` is `{ query, temporalAnchor, limit, signal? }`. Higher scores rank first. | `types.ts:357-376` |
| ADD-09 | A reranker MAY be set store-wide (`TragetiStoreOptions.reranker`) or per query (`RetrievalQuery.reranker`). `reranker: null` on a query MUST disable a store-wide reranker for that call. `ContextAssemblyOptions` accepts and forwards `reranker` and `rerankCandidateLimit`. | `types.ts:246-250`, `:410-411`; `retrieve.ts:492`; `assemble.ts:53-54` |
| ADD-10 | The reranked pool is the first `min(rerankCandidateLimit ?? limit * 3, rankedCount)` candidates in first-stage order. `rerankCandidateLimit`, when supplied, MUST be a positive integer, otherwise `RETRIEVAL_INVALID_LIMIT`. | `retrieve.ts:120-123`, `:493-495` |
| ADD-11 | Reranker failures MUST surface as `RetrievalInputError` with `RERANKER_ERROR` (message carries only `errorCodeOf(err)`, never the thrown message), `RERANKER_BATCH_LENGTH_MISMATCH` for a wrong-length array, and `RERANKER_INVALID_OUTPUT` for a non-finite score. | `retrieve.ts:514-532` |
| ADD-12 | The reranker receives `query.signal` only. There is no reranker timeout in 0.4.x (superseded by amendment A-07). | `retrieve.ts:508-513` |
| ADD-13 | Implemented ordering: the reranked pool is sorted by reranker score descending with ties broken by first-stage position; the sorted pool replaces the head of the ranked list; unreranked candidates follow. The `rerank` step is reported to `RetrievalDebug` and `explain()` when a reranker applies. | `retrieve.ts:533-540`; `TragetiStore.ts:1490-1492` |
| ADD-14 | **Known defect.** `RetrievedAssertion.score` is the first-stage score even for reranked results, so result order is not explained by `score`. Superseded by amendment A-05. | `retrieve.ts:539`, `:551` |

## 4. Self-citation helper

| Clause | Statement | Implementation |
|---|---|---|
| ADD-15 | `selfCitation(input: SelfCitationInput): NewAssertionCitation` MUST build a citation with `id` defaulting to `<assertionId>:self`, `sourceRef` defaulting to `self:<assertionId>`, and `excerpt` equal to `content`. `excerptStart`, `excerptEnd` and `metadata` are copied only when supplied. | `src/domain/citations.ts:18-30` |
| ADD-16 | The helper MUST NOT weaken citation enforcement: the assertion still requires at least one citation whose episode shares its namespace, and `requireCitationExcerpt` still applies. | `TragetiStore.ts:515`; INV-07 |

## 5. Token counting and context assembly

| Clause | Statement | Implementation |
|---|---|---|
| ADD-17 | `TokenCounter = (text: string) => number`. `FormatterTokenOptions` is `{ tokensPerChar?, tokenCounter? }`; `tokensPerChar` defaults to 0.25 when no counter is supplied. A counter on `ContextAssemblyOptions.tokenCounter` takes precedence over one on the formatter. | `types.ts:378-385`; `src/defaults/formatting/token-count.ts:3,21-25` |
| ADD-18 | A throwing counter MUST surface as `RetrievalInputError` `TOKEN_COUNTER_ERROR`; a non-finite or negative result MUST surface as `TOKEN_COUNTER_INVALID_OUTPUT`. Counter results are rounded up. | `token-count.ts:26-37` |
| ADD-19 | `assembleContext` retrieval size: if `retrievalLimit` is a number it is the explicit cap (positive integer, else `RETRIEVAL_INVALID_LIMIT`); `false`/`null` selects the 100-row floor; otherwise `ceil(tokenBudget / tokensPerAssertion)` (default 64) clamped to `[100, maxLimit]` (default 1000). `retrievalExpansion: false` selects the floor. | `src/pipeline/assemble.ts:9-33` |
| ADD-20 | `AssembledContext.coverage` MUST be `{ totalAssertions (= meta.matchedCount), fetchedAssertions (retrieved count), includedAssertions (= formatter includedCount), positionRange }`. `AssembledContext.assertions` MUST be the assertions actually rendered: `FormattedContext.includedAssertions` when the formatter supplies it, otherwise the input prefix of length `includedCount` when truncated. | `assemble.ts:79-97`; `types.ts:430-460` |
| ADD-21 | Third-party formatters are trusted: a malformed `includedCount` or `includedAssertions` is not validated by the store. | `assemble.ts:79-84` |

## 6. Namespace operation locks (schema v002, v003)

| Clause | Statement | Implementation |
|---|---|---|
| ADD-22 | Migration v002 `v002_namespace_operation_locks` MUST create `trageti_namespace_locks(namespace PK REFERENCES trageti_namespaces ON DELETE CASCADE, operation, owner, acquired_at)` and index `trageti_idx_links_source_episode` on `trageti_links(source_episode_id)`. | `src/db/migrations/v002_namespace_operation_locks.ts` |
| ADD-23 | Migration v003 `v003_namespace_lock_heartbeat` MUST add nullable `heartbeat_at TEXT` (only when absent, via `PRAGMA table_info`), backfill it from `acquired_at`, and create `trageti_idx_namespace_locks_heartbeat`. It is idempotent. | `v003_namespace_lock_heartbeat.ts` |
| ADD-24 | The migration list MUST be gap-free with `version == index + 1`; a database newer than the package MUST be rejected with `MigrationCompatibilityError` (`future-schema`); a migration requiring a foreign-key toggle MUST fail closed (`foreign-key-toggle-unsupported`); migrations MUST run inside `BEGIN IMMEDIATE`. Schema version is recorded in `trageti_schema_version` and MUST NOT use `PRAGMA user_version`. | `src/db/migrations/index.ts:9-24`; `runner.ts:7,33-60` |
| ADD-25 | `reindexNamespace` acquires a lock by inserting a row; a failed insert MUST throw `ReindexError` with code `REINDEX_ALREADY_RUNNING`, and the lock MUST be released in `finally`. `upgradeNamespaceToVector` checks for a lock but does not acquire one. | `TragetiStore.ts:1210-1260`, `:1764-1787`, `:1381-1383` |
| ADD-26 | While a namespace lock exists, `writeEpisode`, `writeEpisodeBundle`, `writeAssertion`, `writeCitation`, `writeLink`, `indexAssertion`, `indexBatch`, `deleteNamespace` and `upgradeNamespaceToVector` MUST fail with `NAMESPACE_OPERATION_LOCKED` (`TragetiError`; for `indexBatch` an `IndexingError` with that code, or a skipped entry when `onProviderError: 'skip'`). Reads (`retrieve`, graph, snapshot) are not blocked. | `TragetiStore.ts:374,392,467,502,576,595,645-710,1173,1383,1754-1762` |
| ADD-27 | A lock is stale when `COALESCE(heartbeat_at, acquired_at)` is older than 24 hours; stale locks MUST be deleted on every lock check and emit `TRGT_NAMESPACE_LOCK_STALE_CLEARED` (warn, field `count`). The reindex pipeline refreshes `heartbeat_at` after each processed batch. | `TragetiStore.ts:103`, `:1734-1742`, `:1788-1792`; `src/pipeline/reindex.ts:160,234` |
| ADD-28 | **Known defects.** `advanced.closeAssertion()` does not check the lock (amendment A-04). The lock check is not atomic with the guarded write and write transactions are deferred, so cross-process behaviour is not specified (amendment A-13, A-14). Rev2's "does not coordinate multi-process writes without caller-provided locking" therefore still holds in 0.4.x. | `TragetiStore.ts:550-571`; `grep` of `src/` for `.transaction(` |

## 7. Graph, indexing, lifecycle and schema-extension behaviour

| Clause | Statement | Implementation |
|---|---|---|
| ADD-29 | Recursive traversal MUST continue into the namespace of each reached target (`l.namespace = t.to_namespace`), so traversal can cross namespaces through cross-namespace links. `getConnected` hydrates targets valid at the anchor regardless of their namespace. `findPath(id, id)` returns `[]` only when that assertion exists in the namespace and is valid at the anchor (expiry relaxed by `includeSuperseded`), otherwise `null`; this is the one place the default adapter already checks origin validity. | `CTEGraphAdapter.ts:92,194,142-153`; `src/pipeline/graph.ts:49-62` |
| ADD-30 | Traversal temporal rules as implemented: each link needs `valid_from <= anchor` and (unless `includeSuperseded`) `valid_until` null or `> anchor`; each **target** needs `valid_from <= anchor` and (unless `includeSuperseded`) not expired. With `includeSuperseded: true`, future targets are still excluded. The **origin** assertion is not checked. This last point is a known defect (amendment A-02). | `CTEGraphAdapter.ts:56-96`, `:160-200` |
| ADD-31 | Dense graphs: the default CTE adapter's cost grows with fan-out and depth; the spec makes no scaling guarantee beyond `maxDepth` and cycle protection (visited-set). | `CTEGraphAdapter.ts` header; `README.md` |
| ADD-32 | `IndexingStateOptions.includeSuperseded` (default false) controls whether `getPendingIndexing`/`getMissingIndexing` consider superseded assertions. `ReindexOptions.includeSuperseded` (default true): when false, only active assertions are rebuilt and superseded embeddings are removed from the target table; ordinary supersession leaves historical embeddings in place. | `types.ts:508-509`, `:813-816`; `reindex.ts` |
| ADD-33 | Every caller, provider, query, batch and reindex vector MUST be validated for length against the namespace dimension and for finite values before reaching sqlite-vec. Errors: `EMBEDDING_DIMENSION_MISMATCH` (indexing; key `INDEXING_EMBEDDING_DIMENSION_MISMATCH`) and `RETRIEVAL_DIMENSION_MISMATCH` (query). Single-assertion provider failures MUST be wrapped as `EmbeddingProviderError`. | `src/internal/vector.ts`; `TragetiStore.ts:586-640` |
| ADD-34 | `getMissingIndexing` for a vectorless namespace MUST return `[]` and emit `TRGT_MISSING_INDEXING_VECTORLESS` (debug, field `namespace`); `getPendingIndexing` already emits `TRGT_PENDING_INDEXING_VECTORLESS`. Neither requires sqlite-vec unless a vector table must be read. | `TragetiStore.ts:1129-1145` |
| ADD-35 | `init()` MUST drop orphan staging vec0 tables not referenced by any namespace row and emit `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` (warn, field `table`) per table. | `TragetiStore.ts:298`, `:1806-1818` |
| ADD-36 | `TragetiStore.create()` MUST close a handle it opened (string `database`, or `closeDatabaseOnStoreClose: true`) when `init()` fails; `prepareDatabase()` MUST close a handle it opened when setup fails. `close()` MUST wait for admitted tracked operations (`indexAssertion`, `indexBatch`, `retrieve`, `assembleContext`, `reindexNamespace`), dispose middleware, flush the logger, and throw collected cleanup errors only after terminal close. | `TragetiStore.ts:212-230`, `:1504-1530`, `:1706`; `prepareDatabase.ts:57-65` |
| ADD-37 | Concurrent first-use namespace registration and first-run migrations MUST tolerate a competing writer (migrations under `BEGIN IMMEDIATE`; namespace insert conflict-tolerant with re-read). | `runner.ts:33`; `NamespaceRepository` |
| ADD-38 | Schema-extension hardening: `ColumnExtension.definition` MUST match the allow-list grammar (type with optional size, then `NOT NULL`, `NULL`, `COLLATE <name>`, `DEFAULT` of a literal/`NULL`/`CURRENT_*`, `CHECK(...)`) and MUST NOT contain `REFERENCES`, `PRIMARY KEY`, `UNIQUE`, `GENERATED` or `AS`. `TableExtension.createSQL` MUST be a single `CREATE TABLE` statement without side-effecting verbs. Column identifiers are quoted, so SQLite reserved words are accepted (README's reserved-word claim is wrong). | `src/db/schema/extensions.ts:11-14,148` |
| ADD-39 | `Assertion`, `Episode` and `AssertionLink` carry `extensions: Record<string, unknown>`; extension values are read-hydrated only. Core writers (`NewAssertionInput`, `NewEpisodeInput`, `NewAssertionLinkInput`) do not accept extension values (reversed by amendment A-12 for assertions). | `types.ts:19`, `:48`, `:143`, `:127`, `:148` |
| ADD-40 | `AssertionRepository` MUST throw `TragetiError` `SUPERSESSION_DEPTH_EXCEEDED` when a supersession chain read reaches 1000 hops. | `AssertionRepository.ts:7,354-360` |

## 8. Error and log code inventory

Values present in `src/errors/index.ts` (51 values) but not present as literals in rev2 are listed below. Some are documented in rev2 by class name only (`StoreClosedError`, `NamespaceNotInitializedError`, and others); the contract is the string value.

| Group | Values |
|---|---|
| New in 0.4.x and undocumented in rev2 | `NAMESPACE_OPERATION_LOCKED`, `RERANKER_ERROR`, `RERANKER_INVALID_OUTPUT`, `RERANKER_BATCH_LENGTH_MISMATCH`, `TOKEN_COUNTER_ERROR`, `TOKEN_COUNTER_INVALID_OUTPUT`, `RETRIEVAL_VECTOR_INDEX_NOT_READY`, `SCORER_REQUIRES_BATCH_CONTEXT`, `SUPERSESSION_DEPTH_EXCEEDED` |
| Documented in rev2 by class name only | `NAMESPACE_NOT_INITIALIZED`, `NAMESPACE_HASH_COLLISION`, `SCHEMA_EXTENSION_ERROR`, `VALIDATION_ERROR`, `MIGRATION_ERROR`, `MIGRATION_COMPATIBILITY`, `CONNECTION_VERIFICATION_ERROR`, `STORE_CLOSED`, `NAMESPACE_DIMENSION_MISMATCH`, `REFERENCED_EXTENSION_TABLE`, `MISSING_PEER_DEPENDENCY` |

| Log code (new vs rev2 table) | Severity | Emitted by |
|---|---|---|
| `TRGT_NAMESPACE_LOCK_STALE_CLEARED` | warn | stale-lock sweep (ADD-27) |
| `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` | warn | `init()` (ADD-35) |
| `TRGT_MISSING_INDEXING_VECTORLESS` | debug | `getMissingIndexing` (ADD-34) |

Metric names are unchanged from rev2: `trageti.retrieve.tookMs`, `trageti.retrieve.candidateCount`, `trageti.indexBatch.indexed`, `trageti.indexBatch.skipped`, `trageti.reindex.tookMs`, `trageti.embeddingProvider.failures` (verified in `retrieve.ts:174-175`, `TragetiStore.ts:891-896,1258`).

Log field sensitivity note: `TRGT_CROSS_NAMESPACE_LINK`, `TRGT_NAMESPACE_VECTOR_UPGRADED`, `TRGT_RETRIEVE_VECTOR_SKIPPED` and `TRGT_MISSING_INDEXING_VECTORLESS` carry namespace identifiers. Hosts that use patient or client identifiers as namespaces MUST treat these fields as identifier-class data (amendment A-18).

### 8.1 Known deviations register (as implemented; informative)

Behaviours that the maintainers consider defects. They are documented so conformance tests can pin the pre-fix behaviour, and each is superseded by the named amendment item. Status verified against `src/` at `f4f7537`.

| Clause | Deviation | Evidence | Superseded by |
|---|---|---|---|
| ADD-41 | `explain()` reports `retrievalStrategy: 'vector'` readiness failures (vectorless, no provider, no sqlite-vec, missing vec0 table) as entries in `notes` and succeeds, whereas `retrieve()` throws typed errors. Hybrid fallback notes are correct behaviour. | `TragetiStore.ts:1451-1463` | A-08 |
| ADD-42 | `writeLink` and bundle links check endpoint existence, source-episode namespace and cross-namespace warning only; link `validFrom` is not compared with endpoint `validFrom`. | `TragetiStore.ts:1847-1881` | A-01 |
| ADD-43 | Traversal does not check the origin assertion's validity (ADD-30). | `CTEGraphAdapter.ts:74-82`, `:176-184` | A-02 |
| ADD-44 | IDs of episodes, assertions, links and citations are database-global (`TEXT PRIMARY KEY` without namespace), although namespaces are otherwise isolated. | `src/db/migrations/v001_baseline.ts:39,49` | A-09 |
| ADD-45 | `prepareDatabase({ pragmas })` accepts any identifier-shaped key, including `key` and `rekey`. | `prepareDatabase.ts:10-26` | A-15 |
| ADD-46 | `src/index.ts` re-exports `prepareDatabase`, which value-imports `better-sqlite3` at module load, so a host that supplies only a drop-in fork under another package name cannot import trageti. | `prepareDatabase.ts:1` | A-15 |

## 9. Package and release facts (informative)

| Fact | Evidence |
|---|---|
| Published to npm: only `0.4.1-alpha.0`; dist-tags `alpha` and `latest` both point to it | `npm view trageti dist-tags versions` (2026-12-07) |
| Repo version `0.4.2-alpha.0`; `package-lock.json` root still `0.4.1-alpha.1` | `package.json:3`; `package-lock.json:3,9` |
| Changesets pre mode, tag `alpha`; `publishConfig.tag: alpha` | `.changeset/pre.json`; `package.json` |
| Peers: `better-sqlite3 >=9.0.0` (required), `sqlite-vec >=0.1.0` (optional); `engines.node >=18` | `package.json` |

## 10. Verification matrix rows to add

Proposed additions to `_docs/specs/trageti-spec-v0.3-verification.md` after approval (the matrix title and header paragraph change to the addendum's package version). "Gap" means no test currently references the surface and one MUST be added (roadmap TRG-T0-002).

| Spec § | Surface | Implementation | Tests |
|---|---|---|---|
| ADD-02..04 | Union candidate generation, per-branch temporal predicates | `src/pipeline/retrieve.ts` `retrieveCore`, `runStep2Temporal`, `runStep3Temporal` | `test/integration/semantic-retrieval.test.ts`, `r7-conformance.test.ts` |
| ADD-05 | `RetrievalMeta.matchedCount` | `retrieve.ts` `buildMeta` | `r7-conformance.test.ts`, `test/unit/middleware.test.ts` |
| ADD-06 | `TRGT_RETRIEVE_VECTOR_SKIPPED` warning; `RETRIEVAL_VECTOR_INDEX_NOT_READY` | `retrieve.ts:234-250` | `store-edge-cases.test.ts` |
| ADD-08..13 | `IRetrievalReranker`, `rerankCandidateLimit`, `RERANKER_*` | `retrieve.ts:492-545` | `r7-conformance.test.ts` |
| ADD-14 | Reranked score semantics (documents defect) | `retrieve.ts:539,551` | Gap until amendment A-05 lands |
| ADD-15..16 | `selfCitation` | `src/domain/citations.ts` | `test/unit/citations.test.ts` |
| ADD-17..18 | `TokenCounter`, `TOKEN_COUNTER_*` | `token-count.ts` | `context-assembly.test.ts` |
| ADD-19..21 | `retrievalLimit`, `retrievalExpansion`, `coverage` | `assemble.ts` | `context-assembly.test.ts` |
| ADD-22..24 | v002, v003, runner invariants | `src/db/migrations/*` | `migrations.test.ts`, `migration-internals.test.ts` |
| ADD-25..27 | Operation locks, stale sweep, heartbeat | `TragetiStore.ts:1734-1792`, `reindex.ts` | `reindex-options.test.ts`, `review-regressions.test.ts`, `r9-conformance.test.ts` |
| ADD-28 | `closeAssertion` lock gap (documents defect) | `TragetiStore.ts:550` | Gap until amendment A-04 lands |
| ADD-29..31 | Cross-namespace traversal, temporal rules | `CTEGraphAdapter.ts` | `graph-traversal.test.ts` |
| ADD-32..34 | Active-only indexing/reindex, vector validation, vectorless indexing state | `reindex.ts`, `src/internal/vector.ts`, `TragetiStore.ts` | `r9d-conformance.test.ts`, `review-regressions.test.ts`, `vectorless-namespace.test.ts` |
| ADD-35 | `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` | `TragetiStore.ts:1806` | Gap |
| ADD-36..37 | Create/close cleanup, first-use races | `TragetiStore.ts:212-230`, `runner.ts` | `store-lifecycle.test.ts`, `store-edge-cases.test.ts` |
| ADD-38..39 | Extension grammar; read hydration | `src/db/schema/extensions.ts` | `schema-extensions.test.ts`, `schema-extension-read-surface.test.ts` |
| ADD-40 | `SUPERSESSION_DEPTH_EXCEEDED` | `AssertionRepository.ts:354` | Gap |
| §8 | Error codes `NAMESPACE_OPERATION_LOCKED`, `RERANKER_*`, `TOKEN_COUNTER_*`, `RETRIEVAL_VECTOR_INDEX_NOT_READY`, `SCORER_REQUIRES_BATCH_CONTEXT`, `SUPERSESSION_DEPTH_EXCEEDED` | `src/errors/index.ts` | see rows above; the 15 codes currently absent from the matrix are listed in roadmap §3 evidence |

Fifteen error-code values are currently absent from the matrix: `CONNECTION_VERIFICATION_ERROR`, `MIGRATION_ERROR`, `NAMESPACE_HASH_COLLISION`, `NAMESPACE_NOT_INITIALIZED`, `NAMESPACE_OPERATION_LOCKED`, `RERANKER_BATCH_LENGTH_MISMATCH`, `RERANKER_ERROR`, `RERANKER_INVALID_OUTPUT`, `RETRIEVAL_VECTOR_INDEX_NOT_READY`, `SCHEMA_EXTENSION_ERROR`, `SCORER_REQUIRES_BATCH_CONTEXT`, `SUPERSESSION_DEPTH_EXCEEDED`, `TOKEN_COUNTER_ERROR`, `TOKEN_COUNTER_INVALID_OUTPUT`, `VALIDATION_ERROR`.

## 11. Proposed change to agent documents (owner approval required)

These are proposed edits only. They are applied by the maintainers after approval (roadmap TRG-T0-004, TRG-T0-007, decision D-08). CLAUDE.md and AGENTS.md are not modified by this draft.

**CLAUDE.md, "Core Rules" item 4.** Current: "The active spec is `_docs/specs/trageti-spec-v0.3.md`." Proposed: "The active spec is `_docs/specs/trageti-spec-v0.3-rev2.md` plus the accepted addendum `_docs/specs/trageti-spec-v0.4-addendum.md`; on conflict the addendum wins. `_docs/specs/trageti-spec-v0.3.md` is superseded." The alignment list in the same item keeps its entries; the verification-matrix path stays `_docs/specs/trageti-spec-v0.3-verification.md` until the matrix is renamed under TRG-T0-002.

**CLAUDE.md, "Architecture & Contracts" → Migrations.** Current: "The current v0.3 beta ships one `v001` baseline migration." Proposed: "The package ships `v001` baseline, `v002_namespace_operation_locks` and `v003_namespace_lock_heartbeat`; all are shipped and append-only/idempotent. New migrations start at `v004`."

**CLAUDE.md, "Architecture & Contracts" → Spec & verification.** Proposed addition: "Planning for 1.0 lives in `_docs/plans/trageti-1.0-roadmap.md`; consult its 'Invariants to Preserve' section before changing public contracts."

**AGENTS.md, "Project Structure".** Current: "`_docs/`: Holds specification documents like `_docs/specs/trageti-spec-v0.3.md`." Proposed: "`_docs/`: Holds specifications (`_docs/specs/trageti-spec-v0.3-rev2.md` and the v0.4 addendum), plans (`_docs/plans/`), reviews and proposals."

**AGENTS.md, "Database".** Current: "The current v0.3 beta migration set is a single `v001` baseline." Proposed: "The migration set is `v001`–`v003` (baseline, namespace operation locks, lock heartbeat)."

**`_docs/dev/README.md`, header.** Replace the pointer to `trageti-spec-v0.3.md` with rev2 plus the addendum.

## 12. Approval record

| Field | Value |
|---|---|
| Approved by | not yet approved |
| Date | not yet approved |
| Applied to spec | not yet applied |

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-07 | Initial draft covering package 0.4.2-alpha.0 as implemented at `f4f7537`. |
