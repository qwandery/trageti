---
id: TRG-SPEC-1.0-AMEND-DRAFT
title: trageti Spec 1.0 Amendment (Draft) — Proposed Normative Changes from T1/T2
status: draft
owner: Qwandery, Inc. (trageti maintainers)
version: 0.2.0
last-reviewed: 2026-12-11
supersedes: []
---

# trageti 1.0 Amendment Draft

**This draft does not take effect until the owner approves it.** It proposes normative changes to `_docs/specs/trageti-spec-v0.3-rev2.md` as extended by `trageti-spec-v0.4-addendum-draft.md`. Per AGENTS.md "Sources of truth", no code, exported type, test, README, `_docs/migration-v0.2-to-v0.3.md`, CHANGELOG or verification-matrix change may diverge from the spec: each item below therefore lists the affected surfaces that must change in the same change set once the owner approves.

Source plan: `_docs/plans/trageti-1.0-roadmap.md` (TRG-PLAN-1.0). Roadmap requirement IDs are cited as references only. Evidence uses `src/` paths at HEAD `f4f7537`.

## 1. How to read this draft

- Items are labelled `A-NN` (local labels, not requirement IDs). Each states current text or behaviour, the proposed normative text, the rationale, the compatibility impact and the affected documents, tests and migration-guide entries.
- "Class" values: **Fix** (corrects a defect), **Tighten** (rejects input that was accepted), **Add** (new optional surface), **Reverse** (reverses a 0.4.x decision), **Governance** (process, not code).
- Decisions D-01..D-08 were recorded by the owner on 2026-12-08 (roadmap §8, table below). They settle direction; each item's text still needs approval (§11). Items with an open owner decision say so.
- On approval, accepted items are folded into a consolidated spec revision at T2 exit (TRG-T2-033) and into `trageti-spec-v1.0.md` at T5 (TRG-T5-007). The verification matrix gains one row per item (implementation and test). The migration guide for 1.0 (`_docs/migration-v0.4-to-v1.0.md`, TRG-T5-008) gains one entry per Tighten/Reverse/Fix item that changes observable behaviour.

| Item | Class | Phase | Decision |
|---|---|---|---|
| A-01 Link write lower bound | Tighten | T1 | none |
| A-02 Traversal validates origin assertion | Fix | T1 | none |
| A-03 Missing-origin traversal results | Fix (clarify) | T1 | none |
| A-04 `closeAssertion` honours namespace locks | Fix | T1 | none |
| A-05 Score semantics after rerank | Tighten | T1/T2 | D-01 (accepted) |
| A-06 Rerank pool and tie-breaking | Tighten | T2 | D-01 (accepted) |
| A-07 Reranker timeout and failure mode | Add | T2 | none |
| A-08 `explain()` parity | Fix | T1 | none |
| A-09 ID scope and `idPolicy` | Add | T1/T2 | D-02 (accepted) |
| A-10 `crossNamespaceLinks` | Add | T2 | D-02 (accepted) |
| A-11 Extension-table predicate gating | Add (design pending) | T2 | open owner decision |
| A-12 Metadata filters and extension write | Add, Reverse | T2 | D-07 (accepted) |
| A-13 Multi-process write coordination | Add | T2 | D-03 (accepted) |
| A-14 Lock heartbeat and staleness | Tighten | T2 | D-03 (accepted) |
| A-15 SQLCipher profile and peer dependencies | Add | T2/T3 | open owner decision on string paths (see item) |
| A-16 Embedding-adapter packaging | Governance | T2 | D-06 (accepted) |
| A-17 Runtime floor | Tighten | T3 | D-05 (accepted) |
| A-18 Contract freeze and log-field classification | Governance, Add | T2 | none |
| A-19 1.0 stabilization criteria | Governance | T4/T5 | D-04 (accepted: B, C backstop) |
| A-20 Erasure hygiene | Tighten, Add | T2 | open (see item) |

Owner decisions recorded 2026-12-08:

| Decision | Outcome | Items |
|---|---|---|
| D-01 Score contract after rerank | Accepted: option A (`score` is the final ordering score; `scores.{firstStage,rerank}`) | A-05, A-06 |
| D-02 Tenant/ID policy | Accepted: database-global IDs, opt-in `idPolicy`, `crossNamespaceLinks` | A-09, A-10 |
| D-03 Multi-process model | Accepted: WAL plus `BEGIN IMMEDIATE`, typed `STORE_BUSY` | A-13, A-14 |
| D-04 1.0 adoption gate | Accepted: option B with option C as the backstop | A-19 |
| D-05 Node floor | Accepted: `>=22` | A-17 |
| D-06 Packaging | Accepted: companion packages and workspace conversion | A-16 |
| D-07 Extension values in core writers | Accepted: reverse the 0.4.0 choice for assertions | A-12 |
| D-08 Agent-doc pointer | Accepted with changes: agent docs defer to `_docs/specs/README.md` | none (not a spec item) |

## 2. Correctness items (T1)

### A-01 Link write lower bound

| Aspect | Content |
|---|---|
| Current | Rev2 "AssertionLink" says links "retain their own validity windows" and is silent on their relation to endpoint windows. Implementation checks endpoint existence, source-episode namespace and warns on cross-namespace links only (`TragetiStore.ts:1847-1881`). A link with `validFrom = 1` can join assertions valid from 10 (review P1-1). |
| Proposed | "A link's `validFrom` MUST be greater than or equal to the greater of its source and target assertions' `validFrom`. `writeLink()` and links inside `writeEpisodeBundle()` MUST reject a violating link with `ValidationError`; for bundle links, endpoint `validFrom` values come from the in-flight assertions. A link's `validUntil` is independently bounded; traversal enforces endpoint validity (A-02), so a later-closed endpoint prunes its links without rewriting them. Upgrade MUST NOT rewrite or delete existing link rows." |
| Rationale | Temporal validity is the library's central promise. Write-time rejection keeps new data consistent; traversal-side pruning (A-02) protects data written before the fix. The alternative (traversal-only enforcement) leaves invalid rows that every custom adapter must defend against. |
| Compatibility | Behavioural tightening. Callers importing history out of order, or linking an older fact to a newer assertion with the older timestamp, now fail. The error message names both endpoint `validFrom` values so the caller can set the link `validFrom` to the later of the two. Existing databases are unaffected. |
| Affected | Rev2 AssertionLink section; README "Links"/graph section; `_docs/dev/README.md`; tests `graph-traversal`, `write-episode-bundle` (new cases); migration guide entry "Link validFrom must not predate endpoints"; roadmap TRG-T1-001, -002. |

### A-02 Traversal validates the origin assertion

| Aspect | Content |
|---|---|
| Current | `findConnected`/`findPath` join only the target assertion (`CTEGraphAdapter.ts:74-75,176-177`; recursive terms `:91-92,193-194`). Traversal from an assertion not yet valid at the anchor returns links (review P1-1). `findPath(id, id)` already checks the node (`:142-153`), so the adapter is internally inconsistent. |
| Proposed | Add to rev2 "GraphQueryAdapter": "Adapters MUST return only links whose source assertion is valid at `temporalAnchor` (`validFrom <= anchor` and, unless `includeSuperseded`, `validUntil` null or `> anchor`) and whose target is valid under the same rule, at every hop. With `includeSuperseded: true`, assertions with `validFrom > anchor` MUST still be excluded at both ends." |
| Rationale | Closes the traversal side of the temporal promise and makes custom adapters testable against one rule. |
| Compatibility | Behavioural fix. Callers that relied on traversal from future or expired origins now get fewer links. Custom `GraphQueryAdapter` implementations MUST be updated; this is a documented adapter-contract change, and is the reason A-02 ships in a pre-1.0 release. |
| Affected | Rev2 GraphQueryAdapter and Graph Traversal sections; README graph section; `CTEGraphAdapter.ts`; tests: origin-future, origin-expired, includeSuperseded matrix for `findConnected` and `findPath`, cross-namespace regression; migration guide "Custom graph adapters"; roadmap TRG-T1-003..006. |

### A-03 Missing-origin traversal results

| Aspect | Content |
|---|---|
| Current | `getConnected()` for a missing or out-of-namespace origin returns `[]`; `findPath()` returns `null`; neither is stated in rev2 (review "Graph APIs"). |
| Proposed | "`getConnected()` MUST return `[]` and `findPath()` MUST return `null` when the origin assertion does not exist in the given namespace or is not valid at the anchor (A-02). Neither throws." |
| Rationale | Documents existing, tested behaviour so adapters and callers can rely on it. |
| Compatibility | None (documentation of implemented behaviour). |
| Affected | Rev2 Graph Traversal; verification matrix; test case added to `graph-traversal`. |

### A-04 `advanced.closeAssertion` honours namespace locks

| Aspect | Content |
|---|---|
| Current | Every other mutator checks the namespace lock; `closeAssertionInternal` does not (`TragetiStore.ts:550-571` versus `:374,392,467,502,576,595,1173,1383`). A close can change active/superseded state while an active-only reindex runs (review P1-2). Rev2 retains the method as a narrow escape hatch. |
| Proposed | "`store.advanced.closeAssertion()` MUST fail with `NAMESPACE_OPERATION_LOCKED` while a lock is held on the assertion's namespace, evaluated after the assertion is hydrated and before any mutation." The method stays deprecated (`TRGT_DEPRECATED_USAGE`, once per process) and remains available throughout 1.x (INV-11). |
| Rationale | Closes a lock bypass that corrupts active-only reindex results. Removing the method was considered; it still serves correction cases with no replacement. |
| Compatibility | Calls during a reindex now fail instead of succeeding silently. |
| Affected | Rev2 Maintenance/lock text; addendum ADD-26/28; tests `reindex-options` (deferred-provider case), `review-regressions`; roadmap TRG-T1-007, -008. |

### A-08 `explain()` parity with `retrieve()`

| Aspect | Content |
|---|---|
| Current | For `retrievalStrategy: 'vector'`, `explain()` appends `retrievalStrategy 'vector' would fail: <BLOCKER>` to `notes` and succeeds (`TragetiStore.ts:1451-1463`); `retrieve()` throws (`:1020`, `:1925`). Rev2 describes `explain()` as non-executing introspection. |
| Proposed | "`explain()` MUST throw the same typed error, with the same `code`, that `retrieve()` would throw for `retrievalStrategy: 'vector'` when the namespace is vectorless, no provider or query embedding is available, sqlite-vec is not loaded, or the vec0 table is missing. For `hybrid`, `explain()` MUST keep reporting the fallback in `notes`. `explain()` MUST NOT call the embedding provider or touch assertion data." |
| Rationale | A plan for a query that cannot execute is misleading; parity can be tested exhaustively (4 blockers x 3 strategies). |
| Compatibility | UI code that read the note now receives an exception; migration-guide entry. |
| Affected | Rev2 `explain` description (Logging and Observability); README; tests: parity matrix comparing `retrieve()` and `explain()` codes; roadmap TRG-T1-010. |

## 3. Retrieval contract (T1/T2)

### A-05 Score semantics after rerank

| Aspect | Content |
|---|---|
| Current | The reranked pool is ordered by reranker score, but `RetrievedAssertion.score` still carries the first-stage score (`retrieve.ts:539,551`), so `score` contradicts order (review P1-3). `RetrievedAssertion` has `score` and `scoreComponents` only. |
| Proposed | Add `scores: { firstStage: number; rerank?: number }` to `RetrievedAssertion`. "`score` MUST equal the value that determined the result's position: the reranker score when a reranker scored it, otherwise the first-stage score. `scores.firstStage` MUST always be present and `scores.rerank` MUST be present if and only if a reranker scored the candidate. `scoreComponents` is unchanged. Results MUST be ordered by non-increasing `score`." |
| Rationale | Option A of the review: consumers (thresholds, UIs, synthesis helpers) read `score` to explain order. Option B (keep first-stage `score`, add `rerankScore`) leaves the primary field contradicting the order. |
| Compatibility | Without a reranker nothing changes. With a reranker, `score` changes meaning. The reranker exists only in the unpublished `0.4.2-alpha.0` (not in rev2 or in the published `0.4.1-alpha.0`). `scores` is a new required field on an output type: code that constructs `RetrievedAssertion` (custom middleware `after` hooks, test doubles, third-party formatters under test) must add it. |
| Affected | Rev2 "Step 5: Score", "Step 6: Rank"; addendum ADD-13/14; README retrieval/reranker sections; type `RetrievedAssertion`; tests: promoted-result score consistency, monotonic scores, shape; demos using `score`; migration guide entry; roadmap TRG-T1-009, TRG-T2-001, -002. |

### A-06 Rerank pool and tie-breaking

| Aspect | Content |
|---|---|
| Current | `rerankCandidateLimit` defaults to `limit * 3` (`retrieve.ts:493`; the type comment says 4) and may be smaller than `limit`; unreranked tail results then keep first-stage scores on a different scale. Reranker ties are broken by first-stage position (`retrieve.ts:533-538`). |
| Proposed | "`rerankCandidateLimit`, when supplied, MUST be a positive integer not less than the effective `limit`; otherwise retrieval MUST throw `RetrievalInputError` with new code `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`. With a reranker, results MUST be ordered by `(score DESC, validFrom DESC, createdAt ASC, id ASC)` where `score` is the reranker score, so the rev2 determinism contract holds for reranked output." |
| Rationale | Guarantees every returned result is reranked (monotonic, same-scale scores) and puts reranker ties under the existing public determinism contract. |
| Compatibility | Alpha-only. Configurations with `rerankCandidateLimit < limit` now fail loudly. Reranker tie order changes from first-stage position to the contract tuple. The type comment is corrected to "default `limit * 3`". |
| Affected | Rev2 Step 6 determinism paragraph; addendum ADD-10; `RetrievalQuery` doc comment; tests: validation, tie fixture; error-code snapshot (new code); roadmap TRG-T2-003, -004. |

### A-07 Reranker timeout and failure mode

| Aspect | Content |
|---|---|
| Current | The reranker receives only the caller's `query.signal` (`retrieve.ts:507-513`); there is no timeout; any failure throws `RERANKER_ERROR`. |
| Proposed | Add `rerankTimeoutMs?: number` to `RetrievalQuery` and `TragetiStoreOptions` (positive integer; query value overrides store value) and `rerankFailureMode?: 'throw' \| 'fallback'` (default `'throw'`). "The reranker MUST receive an `AbortSignal` aborted on timeout or on the caller's signal. A reranker that ignores the signal MUST still be abandoned at the deadline and its late result discarded. Timeout MUST throw `RetrievalInputError` with new code `RERANKER_TIMEOUT`. With `'fallback'`, a reranker error or timeout MUST return first-stage order, add a warning with code `TRGT_RERANKER_FALLBACK` to `meta.warnings`, log it at warn, and set `meta.rerankApplied` to `false`." `RetrievalMeta.rerankApplied: boolean` is added (false when no reranker applied). Signal composition MAY use `AbortSignal.any`, which the Node `>=22` floor (A-17) guarantees. |
| Rationale | A reranker is typically a remote or model-backed call and the one pipeline stage without a deadline. Fail-closed default avoids silent quality degradation for regulated consumers; fallback serves availability-first hosts and is visible in `meta`. |
| Compatibility | Additive. New codes `RERANKER_TIMEOUT` and `TRGT_RERANKER_FALLBACK` are added (INV-02, INV-03). |
| Affected | Rev2 Extension Interfaces (new "IRetrievalReranker" subsection from the addendum); README; tests: ignoring-abort stub with fake timers, both modes; error/log snapshot; roadmap TRG-T2-005, -006. |

## 4. Tenancy and identity (T1/T2)

### A-09 ID scope and `idPolicy`

| Aspect | Content |
|---|---|
| Current | `id TEXT PRIMARY KEY` on episodes, assertions, links and citations (`v001_baseline.ts:39,49`); IDs are database-global although README promises isolated namespaces (review P2-3). Not stated in rev2. |
| Proposed | "Episode, assertion, link and citation IDs are database-global and MUST be unique across all namespaces in the database. This is a 1.x contract." Add `ValidationOptions.idPolicy?: 'none' \| 'namespace-prefix'` (default `'none'`). "With `'namespace-prefix'`, writes MUST reject any episode, assertion, link or citation ID that does not start with `<namespace>:`, with `ValidationError`." README gains a "Choosing IDs" section. |
| Rationale | Composite keys `(namespace, id)` need a table-rebuild migration, endpoint-namespace columns on links and change cross-namespace semantics; that is a 2.0 candidate. Documentation plus an opt-in enforcement removes the multi-tenant trap at 1.0 cost. Hosts that already use globally unique IDs (for example UUIDs) need no change. |
| Compatibility | Additive; default behaviour unchanged. |
| Affected | Rev2 Schema section and Namespace Configuration; README; `ValidationOptions`; tests for all four ID kinds; `selfCitation` default id `<assertionId>:self` complies when the assertion ID is prefixed; roadmap TRG-T1-013, TRG-T2-007. |

### A-10 `crossNamespaceLinks`

| Aspect | Content |
|---|---|
| Current | A link may reference assertions in other namespaces; the store only logs `TRGT_CROSS_NAMESPACE_LINK` (warn) (`TragetiStore.ts:1865-1871`). Traversal then continues into the target's namespace (`CTEGraphAdapter.ts:92`). `deleteNamespace` removes links that reference the deleted namespace's assertions (`TragetiStore.ts:1194-1203`). |
| Proposed | Add `TragetiStoreOptions.crossNamespaceLinks?: 'warn' \| 'reject'` (default `'warn'`). "With `'reject'`, `writeLink()` and bundle links MUST fail with `ValidationError` unless the link's namespace, its source assertion's namespace and its target assertion's namespace are identical. Under `'warn'`, behaviour and `TRGT_CROSS_NAMESPACE_LINK` are unchanged." |
| Rationale | One-namespace-per-subject deployments need a hard guarantee that traversal cannot cross a subject boundary. Defaulting to `'warn'` preserves rev2 compatibility. |
| Compatibility | Additive. Existing cross-namespace links are not removed; hosts adopting `'reject'` should audit them. |
| Affected | Rev2 Namespace Configuration and AssertionLink sections; README multi-namespace section; tests; roadmap TRG-T2-008. |

### A-11 Extension-table predicate gating (design pending)

| Aspect | Content |
|---|---|
| Current | Schema extensions can add tables (`TableExtension.referencesNamespace`, `namespaceColumn`) but retrieval cannot filter on them. A host-defined approvals extension table therefore cannot gate retrieval; post-filtering through `after` middleware changes which results fill `limit`. |
| Proposed (candidate) | Add `TableExtension.assertionIdColumn?: string` and `RetrievalQuery.where.existsIn?: { table: string; equals: Record<string, FilterScalar> }`, compiled to a parameterized `EXISTS` over a declared table, applied in the temporal-filter step like A-12. Alternative if rejected: document a tested pattern in which only approved assertions are written to or indexed in the retrievable namespace, with unapproved material held in a separate staging namespace. |
| Rationale | At least one downstream host requires approval gating before ranking (its requirement is tracked privately); after-the-fact filtering distorts recall. |
| Compatibility | Additive if implemented. |
| Decision and owner | The trageti maintainers, consulting downstream host maintainers, MUST choose the candidate or the alternative by the T2 mid-point and record the outcome in this item before it becomes normative. Until then it is not part of the proposed contract. Roadmap TRG-T2-012. |
| Affected | Rev2 SchemaExtensions; README; tests: approval-gating fixture; verification matrix. |

> **Open owner decision:** A-11 is design pending, but a downstream host treats approval gating before ranking as required. The owner decides whether A-11 becomes a 1.0 requirement or stays optional with the documented alternative.

### A-12 Metadata filters and extension values on assertion write

| Aspect | Content |
|---|---|
| Current | `RetrievalQuery` filters on `entityTypes`, `assertionTypes`, `minConfidence`, window and anchor only. Core writers do not accept extension values (CHANGELOG 0.4.0; addendum ADD-39); registered extension columns are read back in `extensions`. |
| Proposed | Add `RetrievalQuery.where?: Record<string, ColumnFilter>` with `type FilterScalar = string \| number \| boolean \| null` and `type ColumnFilter = FilterScalar \| { in: FilterScalar[] } \| { gt?: number; gte?: number; lt?: number; lte?: number }`. "Predicates are AND-combined; keys MUST name declared `ColumnExtension` columns on `trageti_assertions`, else `RETRIEVAL_INVALID_FILTER`; `null` compiles to `IS NULL`; `in` lists are bounded (500); values are bound parameters, never interpolated. Predicates apply in the temporal-filter step of the vector and BM25 branches, count towards `matchedCount`, and are reported by `explain()`." Add optional `NewAssertionInput.extensions?: Record<string, unknown>`: "Values are validated against declared assertion columns, bound as parameters, and written in the same transaction and namespace-lock check as the assertion." Validators receive `extensions` on `NormalizedNewAssertion`. |
| Rationale | Filters over host-defined columns are the common production need (tenant tags, sensitivity, source system). A filter is only trustworthy if values are written through a path that honours locks and transactions; host raw SQL bypasses both. Equality/`in`/range over declared columns avoids a query language. |
| Compatibility | Additive optional fields. Reverses the 0.4.0 choice that core writers take no extension values, for assertions only; episodes and links keep the current rule. Decision D-07. |
| Affected | Rev2 SchemaExtensions and retrieval steps; README (extension section); `RetrievalQuery`, `NewAssertionInput`, `NormalizedNewAssertion`; tests: per-strategy filters, injection attempt, write/read round trip, undeclared column; migration guide (additive note); roadmap TRG-T2-010, -011. |

## 5. Concurrency and storage (T2)

### A-13 Multi-process write coordination

| Aspect | Content |
|---|---|
| Current | Rev2 "Does Not Do": "It does not coordinate multi-process writes without caller-provided locking." Write transactions use deferred `BEGIN` (`db.transaction(...)`); the namespace-lock check precedes the write without sharing its transaction (`TragetiStore.ts:467-477`); only migrations use `BEGIN IMMEDIATE` (`runner.ts:33`). A deferred transaction that upgrades from read to write can fail with `SQLITE_BUSY` regardless of `busy_timeout`. |
| Proposed | Replace the bullet with: "trageti supports multiple processes on one host writing one database file under these conditions: the journal mode is WAL and the file is on a local filesystem. Every mutating public method MUST run its writes in an immediate transaction. The namespace-lock check MUST execute inside that transaction. `SQLITE_BUSY` surviving `busy_timeout` MUST surface as `TragetiError` with new code `STORE_BUSY`, preserving the driver code as cause metadata, and MUST NOT escape untyped. A write transaction MUST NOT be held across an `await` of an embedding provider, reranker or other caller code. Network filesystems and multiple hosts are not supported. Retry policy beyond `busy_timeout` is the caller's." Reads are not blocked by writers in WAL. |
| Rationale | Recommendation R-03 (B): rely on SQLite's native writer serialization instead of a trageti-level lease. A lease reimplements what SQLite guarantees, introduces a liveness problem when a holder is killed, depends on wall-clock agreement between processes, and costs an extra write per write. No schema change is needed. |
| Compatibility | Additive guarantee plus a new error code. Single-process hosts see no change except `BEGIN IMMEDIATE` ordering. |
| Affected | Rev2 "Does Not Do", Open Questions, Initialization and Maintenance sections; README production-integration guidance; `_docs/dev/README.md`; tests: statement-trace over all mutators, two-connection interleaving, forced contention, multi-process suite (4+ writers, `SIGKILL`, integrity checks); error snapshot (`STORE_BUSY`); roadmap TRG-T2-013..016. |

### A-14 Lock heartbeat and staleness

| Aspect | Content |
|---|---|
| Current | Locks go stale after a fixed 24 h by `COALESCE(heartbeat_at, acquired_at)`; the heartbeat is refreshed after each reindex batch, so there is no time-based liveness and a crashed reindex blocks writes for up to 24 h (`TragetiStore.ts:103,1734-1742`; `reindex.ts:160,234`). A refresh that matches no row is ignored. |
| Proposed | "The reindex heartbeat MUST be time-based (default interval 30 s) and independent of batch duration. The stale threshold MUST be configurable and default to 15 minutes; it MUST be at least five times the heartbeat interval." Add `TragetiStoreOptions.operationLocks?: { heartbeatMs?: number; staleAfterMs?: number }`. "If a heartbeat update affects zero rows (the lock was cleared or taken over), the operation MUST abort with a typed error before any swap." `TRGT_NAMESPACE_LOCK_STALE_CLEARED` semantics are unchanged. No schema change; v003 columns suffice. |
| Rationale | Bounds recovery time after a crash and prevents a paused-then-resumed process from swapping an index it no longer owns. |
| Compatibility | Behavioural change in crash recovery timing only. Hosts with provider calls longer than the heartbeat are unaffected because the timer runs while awaiting. |
| Affected | Addendum ADD-27/28; README; `reindex.ts`; tests: fake timers, lost-lock abort, cross-process `SIGKILL` recovery; roadmap TRG-T2-017. |

### A-20 Erasure hygiene

| Aspect | Content |
|---|---|
| Current | `deleteNamespace` deletes rows in one transaction (`TragetiStore.ts:1170-1207`). trageti never sets `PRAGMA secure_delete`, never runs FTS5 `'optimize'` and never checkpoints the WAL, so freed pages, old FTS segments and WAL frames can still hold erased content. An extension table with `referencesNamespace: true` and no `namespaceColumn` is rejected at `init()` (`src/db/schema/extensions.ts:63`), but `deleteNamespace` would skip it with `continue` (`TragetiStore.ts:1185`) if it met one. |
| Proposed | "Erasure of a namespace covers physical remnants. After `deleteNamespace` and the hygiene steps (`PRAGMA secure_delete` on before the deletes, FTS5 `'optimize'` on trageti's full-text index, `PRAGMA wal_checkpoint(TRUNCATE)`), neither the database file nor its WAL may contain the namespace's content. `deleteNamespace` MUST throw a typed error, before deleting anything, if a registered extension table references namespaces without a `namespaceColumn`; it MUST NOT skip it. Backups and copies taken before erasure still contain the erased data; their retention is the host's responsibility." |
| Rationale | Hosts that use one namespace per data subject rely on `deleteNamespace` for erasure requests. Row deletion alone leaves recoverable content on disk. |
| Compatibility | Tightening of `deleteNamespace` for a configuration that registration already rejects. The hygiene steps may cost time on large databases. |
| Decision | Open: whether trageti or the host runs the hygiene steps, and whether erasure overrides a held operation lock. Both are owner decisions recorded in roadmap T2. |
| Affected | Rev2 Maintenance (`deleteNamespace`) and Security Considerations; README erasure guidance; tests: erasure residue, canary byte scan of database and WAL, forced extension-table configuration; roadmap TRG-T2-009, -035, -036. |

> **Open owner decision:** whether trageti or the host owns physical deletion (`secure_delete`, FTS `optimize`, WAL truncation act on the whole shared database), whether erasure overrides a held namespace operation lock (`NAMESPACE_OPERATION_LOCKED`; a crashed holder blocks it until the lock goes stale), and how mutators behave inside a transaction the host already holds.

## 6. Platform and packaging (T2/T3)

### A-15 SQLCipher compatibility profile and peer dependencies

| Aspect | Content |
|---|---|
| Current | Rev2 lists SQLCipher integration as an open question and "does not encrypt the database". `better-sqlite3` is a required peer and is value-imported at module load by `prepareDatabase` (`prepareDatabase.ts:1`); `pragmas` accepts `key`/`rekey` (`:10-26`); sqlite-vec is loaded through `sqlite-vec`'s `load(db)`. |
| Proposed | (1) Add a "SQLCipher compatibility profile" section: "The host opens and keys the database, then passes the handle to `TragetiStore.create({ database })` or `new TragetiStore(db, ...)`. trageti MUST NOT handle, store, log or require key material and adds no encryption flag. The profile covers any driver exposing the `better-sqlite3` API (including `better-sqlite3-multiple-ciphers`) on which the full test suite passes; tested driver and version pairs are listed in `_docs/guides/sqlcipher-profile.md`." (2) "`prepareDatabase({ pragmas })` MUST reject `key`, `rekey`, `hexkey`, `textkey` and `cipher*` keys with `ValidationError` and MUST NOT echo values." (3) "`better-sqlite3` is an optional peer. `import 'trageti'` MUST NOT require it to resolve when the host supplies a handle; trageti loads it lazily and throws `MissingPeerDependencyError` only when it must open a file path. An npm alias of a drop-in fork under the name `better-sqlite3` is a supported install." (4) Add `PrepareDatabaseOptions.sqliteVecPath?: string` (absolute path to the loadable extension, existence checked) for bundled sidecars. (5) Keep "does not encrypt the database" in "Does Not Do". |
| Rationale | trageti stays encryption-agnostic but must be provably usable inside a host's SQLCipher database, including vec0, FTS5, WAL, backup and rekey. A key-pragma rejection stops key material from transiting trageti. Lazy loading lets a host ship only its cipher-capable driver. |
| Compatibility | Additive, except that previously accepted `key`/`rekey` pragma values now throw (a defect fix). |
| Open owner decision | Whether the profile should refuse a string path (which opens or creates an unencrypted file through the plain driver) or a handle that is not keyed. Refusing would require trageti to detect keying, in tension with "encryption is out of scope" (roadmap INV-10). |
| Affected | Rev2 "Peer Dependencies", Security Considerations, Open Questions, "Does Not Do"; README install and security sections; `package.json` peer metadata; `prepareDatabase.ts`; CI job `sqlcipher`; tests: key rejection, lazy load e2e, full suite on keyed DB, vec0/FTS5/WAL/backup/rekey, host-runner coexistence (either order, `user_version` untouched); `_docs/guides/sqlcipher-profile.md`; roadmap TRG-T2-018..023, TRG-T3-011. |

### A-16 Embedding-adapter packaging (resolves the rev2 open question)

| Aspect | Content |
|---|---|
| Current | Rev2: whether adapters ship as subpath exports or companion packages is "an implementation decision". No first-party adapter beyond `MockEmbeddingProvider` and `RawVectorProvider` ships. |
| Proposed | "First-party embedding adapters ship as separate MIT companion packages versioned independently of core, starting with `trageti-embed-openai-compatible`. Core imports no adapter, performs no network I/O and gains no adapter subpath. Adapter import paths remain outside the core contract. An adapter MUST refuse non-loopback hosts unless explicitly allow-listed, MUST NOT log request text, vectors or credentials, MUST validate response count, dimension and finite values, and MUST support `AbortSignal`, timeouts and per-purpose prefixes. A `trageti-sqlcipher` helper package is not created; the SQLCipher profile is a document, a test helper and a CI job (A-15)." |
| Rationale | Recommendation R-04 (B): keeps core `sideEffects: false` and network-free, keeps adapter dependency and audit surface out of core consumers, and lets adapters track provider API drift without core releases. Cost: conversion to npm workspaces and an AGENTS.md wording change ("single-package"). |
| Compatibility | Additive. |
| Affected | Rev2 Open Questions and Provider Adapters; README; repository layout, Changesets config, CI; AGENTS.md "single-package" wording (owner-approved change); new ADR; adapter package tests against an in-process `node:http` fake with a canary-string privacy test; roadmap TRG-T2-024..028. |

### A-17 Runtime floor

| Aspect | Content |
|---|---|
| Current | Rev2 "Target runtime: Node.js 18+"; `engines.node >=18.0.0`; tsup target `node18`; CI matrix 18/20/22 on Linux only. |
| Proposed | "`engines.node` is `>=22.0.0` and the build target is `node22`; CI covers Node 22 and 24 on Linux (glibc and musl), macOS arm64 and Windows x64." Decided by D-05 (2026-12-08). |
| Rationale | Node 18 is long past end-of-life and Node 20's upstream end-of-life was scheduled for 2026-04-30; native prebuild coverage for current `better-sqlite3` majors concentrates on supported Node lines. |
| Compatibility | Breaking for Node 18 and Node 20 consumers; permitted before 1.0 and recorded in CHANGELOG and the migration guide. |
| Affected | Rev2 header "Target runtime"; README; `package.json`; `tsup.config.ts`; CI workflows; migration guide; roadmap TRG-T3-003, -004. |

## 7. Governance and contract (T2/T4/T5)

### A-18 Contract freeze, new codes and log-field classification

| Aspect | Content |
|---|---|
| Current | Rev2 "Versioning Policy" makes `TRGT_*` codes and `trageti.*` metric names public from 1.0 but the spec lists neither completely: three log codes and 20 error-code literals appear in `src/` but not in rev2 (addendum §8). `TRGT_CROSS_NAMESPACE_LINK` and others log namespace identifiers. |
| Proposed | (1) "At 1.0 the set of `ErrorCode` values, `TRGT_*` log/warning codes and `trageti.*` metric names is frozen: none may be renamed, removed or repurposed; additions are minor-version changes." Enforced by a checked-in contract snapshot (roadmap TRG-T2-029). (2) New codes introduced by this amendment: `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`, `RERANKER_TIMEOUT`, `STORE_BUSY`, `TRGT_RERANKER_FALLBACK`. (3) "Log and metric fields are classified. Namespace identifiers are identifier-class fields: hosts that use patient or client identifiers as namespaces MUST pass a `Logger` that redacts them or use opaque namespace values. No field may carry assertion text, episode content, excerpts, query text or vectors. The same classification applies to thrown error messages and error metadata: they carry IDs, namespaces and types only, never content, and hosts that use personal identifiers as namespaces MUST use opaque namespace values or redact error messages before logging or displaying them." Enforced by a canary test (TRG-T2-030). (4) Every export carries a release tag (`@public`, `@beta`, `@internal`) in an api-extractor report. (5) Deprecated symbols `NewAssertion`, `DefaultScorer`, `RetrievalScorer` and `store.advanced.closeAssertion` are retained through 1.x (INV-11). |
| Rationale | Freezing requires a complete inventory first; classification turns the existing "logs are low-sensitivity" sentence into a testable rule. |
| Compatibility | Additive. |
| Affected | Rev2 Logging and Observability, Metrics, Error Model, Versioning Policy; addendum §8; verification matrix; contract snapshot test; log-sensitivity test; api-extractor report; roadmap TRG-T2-029..031. |

### A-19 1.0 stabilization criteria (decided: D-04)

| Aspect | Content |
|---|---|
| Current | Rev2 "1.0 Stabilization Criteria": all Phase 3 surfaces shipped with integration coverage; no known correctness P1; "Three independent consumers have reported production use of v0.3.x without filing P1 regressions for two consecutive minor versions"; at least one fully worked example per regulated-domain claim (medical, legal, mental health) showing trust-boundary configuration. Evidence: one alpha on npm; the only planned consumer is maintainer-owned. |
| Options | **A** keep as written. **B** (decided under D-04, with C as the backstop) replace the third bullet with the text below. **C** time-boxed beta: GA after a fixed 12-week RC window with zero P1s and a complete evidence bundle; consumer evidence becomes a post-GA metric. |
| Proposed text for B | "At least one early-production consumer and at least two independent design-partner or open-source integrations have each run two consecutive release candidates for at least 8 weeks without a P1 regression, and each has a published case study (configuration, scale, issues, outcome). 'Independent' means the integrating organization is not employed or contracted by the maintainers for that integration." Add bullets: the API report and contract snapshot are checked in; the release evidence bundle is complete (roadmap TRG-T5-003); regulated-domain examples are executed in CI. Backstop: if fewer than two external integrations exist 12 weeks after T4 exit, the owner chooses between extending the RC window and shipping under C with adoption status stated in release notes. |
| Rationale | A is unattainable before GA with the consumers that exist today and invites relabelling consumers. B keeps independence for two of three and makes evidence public and checkable. C unblocks GA at the cost of weaker adoption proof. |
| Compatibility | Governance only. |
| Affected | Rev2 "Versioning Policy → 1.0 Stabilization Criteria"; `ADOPTERS.md` and case studies; roadmap §7, TRG-T4-015, -016, TRG-T5-012. |

## 8. Resolution status of rev2 Open Questions

| Rev2 Open Question | Resolution | Rationale and trigger |
|---|---|---|
| Embedding-adapter packaging | **Resolved** for 1.0 | Companion packages (A-16). |
| `supersedeAssertion()` retention | **Resolved** (already in rev2) | Keep deprecated `store.advanced.closeAssertion()` through 1.x; gain lock enforcement (A-04). |
| Constrained schema-extension builder | **Deferred to 1.x** | No consumer exposes extension configuration to untrusted users (known downstream hosts are trusted code); the trust-boundary text stays normative. Revisit when a consumer needs it. Reviewed at the first 1.x planning review (roadmap TRG-T6-005). |
| Raw `cleanupSQL` extension hook | **Dropped for 1.0**, revisit in 1.x | Declarative `namespaceColumn` plus the erasure residue test cover known needs; a safe hook needs a SQL tokenizer or a savepoint scheme. Revisit when two consumers need non-declarative cleanup. |
| Vectorless to vector upgrade | **Resolved** (already in rev2) | `upgradeNamespaceToVector` stays the only path. |
| Async validators | **Deferred to 1.x** | Additive `AsyncAssertionValidator` can be introduced without a break. Hosts validate asynchronously before calling writers. Revisit when a consumer needs I/O in validation. |
| Multi-process write coordination | **Resolved** | A-13, A-14: WAL plus immediate transactions on one host. |
| Quantized vectors (`int8`, `bit`) | **Deferred to 1.x** | Needs T4 benchmark evidence on recall versus size; would be an additive per-namespace option and a new vec0 layout. |
| `EmbedOptions.purpose` openness | **Resolved: closed** for 1.x | Providers branch on the enum; widening it breaks exhaustive switches. New hints arrive as new optional `EmbedOptions` fields. |
| `TRGT_RETRIEVE_PARTIAL` warning | **Deferred to 1.x** | Cheap and additive (a new warning code) but no consumer has asked; add on first request. |
| Encryption / SQLCipher integration | **Resolved** | Compatibility profile, no flag, no key handling (A-15). |

New questions raised by the 1.0 planning and tracked, not resolved here: relevance filtering and presentation ordering (`_docs/discussions/retrieval-relevance-limits.md`), citation-span verification (`_docs/discussions/citation-provenance.md`), tag graph and multidimensional retrieval (`_docs/proposals/`). All are 1.x work (roadmap TRG-T6-001..005).

## 9. Compatibility summary

| Item | Observable change | Migration-guide entry |
|---|---|---|
| A-01 | Out-of-order link imports are rejected | "Link validFrom must not predate endpoints" |
| A-02 | Fewer links from future/expired origins; custom adapters must match | "Custom graph adapters" |
| A-04 | `closeAssertion` fails during reindex | "closeAssertion and namespace locks" |
| A-05 | `score` of reranked results changes meaning; `scores` added | "Reranker score contract" |
| A-06 | `rerankCandidateLimit < limit` rejected; rerank tie order | "Reranker candidate limit" |
| A-08 | `explain()` throws for unready vector strategy | "explain() parity" |
| A-14 | Stale-lock recovery 24 h to 15 min | "Operation lock timing" |
| A-20 | `deleteNamespace` throws for an unregistrable extension-table configuration; erasure hygiene steps documented | "Erasure and backups" |
| A-15 | `key`/`rekey` pragma values rejected; optional peer | "Encrypted databases" |
| A-17 | Node 18 and Node 20 dropped | "Runtime floor" |
| A-07, A-09, A-10, A-11, A-12, A-13, A-16, A-18 | Additive | Listed under "New in 1.0" |

## 10. Application procedure after approval

1. The owner records approval per item (some items may be approved while others, such as A-11 and A-20, stay open).
2. The maintainers apply approved items to the spec in a consolidated revision, and in the same change set update exported types, tests, README, `_docs/migration-v0.2-to-v0.3.md` if affected, CHANGELOG/changesets and the verification matrix (AGENTS.md "Sources of truth").
3. Code lands phase by phase under the roadmap, each commit scoped as `v1.0 phase N: <summary>` style with focused tests and a green coverage gate (95/95/95/85).
4. Security-sensitive items (A-13, A-14, A-15 key-pragma rejection, A-16 adapter network guard) receive a security review record before merge.

## 11. Approval record

| Item | Approved by | Date | Notes |
|---|---|---|---|
| A-01..A-20 | not yet reviewed | not yet reviewed | Draft only. Owner decisions D-01..D-08 (2026-12-08) settle direction, not item text. |

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-07 | Initial draft: items A-01..A-19, rev2 Open Question resolutions, compatibility summary. |
| 0.2.0 | 2026-12-11 | Recorded owner decisions D-01..D-08; A-17 records the `>=22` floor (D-05); A-19 decided (D-04). Added A-20 (erasure hygiene). A-18 covers error messages. Open owner decisions marked on A-11, A-15 and A-20. Downstream program references replaced by neutral wording. Agent-doc references point to AGENTS.md. |
