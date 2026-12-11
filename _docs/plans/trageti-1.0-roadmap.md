---
id: TRG-PLAN-1.0
title: trageti 1.0 Roadmap — Phases T0–T6, Requirements, Gates
status: draft
owner: Qwandery, Inc. (trageti maintainers)
version: 0.3.0
last-reviewed: 2026-12-11
supersedes: []
---

# trageti 1.0 Roadmap

Defines trageti phases T0–T6 for the 1.0 release, with requirement IDs `TRG-T<n>-NNN`, phase gates and risks. Downstream consumers' own roadmaps, milestones and requirements are tracked privately by their owners and are not restated here.

Companion drafts (neither takes effect until the owner approves):

- [`../specs/trageti-spec-v0.4-addendum-draft.md`](../specs/trageti-spec-v0.4-addendum-draft.md): documents the 0.4.x surfaces as implemented (phase T0).
- [`../specs/trageti-spec-v1.0-amendment-draft.md`](../specs/trageti-spec-v1.0-amendment-draft.md): proposed normative changes for 1.0 (phases T1/T2).

This plan changes no code, spec or README. The same planning branch rewrote `AGENTS.md` and `CLAUDE.md` and added `_docs/specs/README.md` under owner decision D-08 (TRG-T0-004). No plan existed at `_docs/plans/` before this file, so the AGENTS.md rule never to overwrite a plan blind is not triggered.

## 1. Context

| Item | Value | Evidence |
|---|---|---|
| Repo state | `0.4.2-alpha.0`, Changesets pre mode tag `alpha` | `package.json:3`, `.changeset/pre.json` |
| Published on npm | only `0.4.1-alpha.0`; `latest` and `alpha` both point to it | `npm view trageti dist-tags versions` on 2026-12-07 |
| Authoritative spec | `_docs/specs/trageti-spec-v0.3-rev2.md` (header still says "implemented by `0.4.0-rev.0`") | `rev2:5` |
| Consumer | A downstream host application embeds trageti inside its own SQLCipher database, one namespace per data subject | downstream consumer requirements (tracked privately) |
| Licence | MIT, including first-party adapters | `package.json` |
| Hard boundary | trageti MUST NOT depend on any downstream host application | guarded by TRG-T2-032 |

Downstream dependencies: a downstream host integration needs the T2 outputs (SQLCipher profile, embedding adapter, multi-process writes, tenant/ID policy) and consumes the T5 release candidates.

## 2. Invariants to Preserve

This section precedes all phase breakdown, as the AGENTS.md plan rules require. Only invariants relevant to this plan are listed. "How preserved" names the mechanism that keeps the invariant true through T0–T6.

| Ref | Invariant | Source | How preserved | Status for 1.0 |
|---|---|---|---|---|
| INV-01 | Public API contract: every typed interface, MUST/MUST NOT invariant, error code, log code and migration in the spec is public. All `TragetiStore` methods are async. | rev2 "Contract Scope"; `src/index.ts` | Export-surface baseline captured from `0.4.2-alpha.0` (TRG-T2-031 api-extractor report). Changes are additive unless listed in §2.1. | Preserved, except §2.1 |
| INV-02 | `ErrorCode` string values and error classes are never renamed or repurposed; new codes are added. The value is the contract (e.g. key `INDEXING_ASSERTION_NOT_FOUND` has value `ASSERTION_NOT_FOUND`). | `src/errors/index.ts`; AGENTS.md "Contracts" | Contract snapshot test (TRG-T2-029). New codes in this plan: `RERANKER_TIMEOUT`, `STORE_BUSY`, `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`; new warning/log code `TRGT_RERANKER_FALLBACK`. | Preserved |
| INV-03 | `TRGT_*` log codes and `trageti.*` metric names are public. Today 17 log-code literals and 6 metric names exist in `src/`. Rev2 lacks `TRGT_NAMESPACE_LOCK_STALE_CLEARED`, `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` and `TRGT_MISSING_INDEXING_VECTORLESS`; the addendum records them. | `src/internal/logger.ts`; rev2 "Logging" table; rev2 "Metrics" | Same snapshot test; freeze at 1.0 (TRG-T2-029). | Preserved and frozen |
| INV-04 | Migrations are forward-only, append-only, idempotent; live tables use the `trageti_` prefix; v001–v003 are never edited. Schema version lives in `trageti_schema_version` and not in `PRAGMA user_version`, so a host runner can coexist. | `src/db/migrations/*`; `runner.ts:7` | No schema change is planned for 1.0. Any unavoidable one lands as `v004_*` with an upgrade fixture (TRG-T2-034) and an ADR. | Preserved |
| INV-05 | Retrieval determinism: same `(database state, query)` returns the same results in the same order; tie-break `(score DESC, validFrom DESC, createdAt ASC, id ASC)`. | rev2 §"Step 6" | Extended, not weakened: TRG-T2-004 applies the tuple to post-rerank ties. Golden-query tests also run on the SQLCipher job (TRG-T2-022). | Preserved; extended to rerank |
| INV-06 | Temporal semantics: an assertion is valid at anchor `a` iff `validFrom <= a` and (`validUntil` null or `> a`); supersession closes the predecessor at the successor's `validFrom`; graph traversal is strict by default. | rev2 Assertion section; `CTEGraphAdapter.ts:61-90` | T1 tightens link writes and source-side traversal (TRG-T1-001, -003, -004). It changes no assertion validity rule. | Tightened for links (§2.1) |
| INV-07 | Citations: every assertion has at least one citation; citation episode shares the assertion's namespace; `requireCitationExcerpt` hard-fails when set; `TRGT_CITATION_EXCERPT_MISSING` warns otherwise. Replacing the validator array never bypasses structural checks. | `src/store/TragetiStore.ts:515`, `:1647`; rev2 | Untouched. Regression tests are retained. Regulated examples (TRG-T4-010..012) use `requireCitationExcerpt: true`. | Preserved |
| INV-08 | Namespace isolation and deletion: namespaces own their rows; `deleteNamespace()` cascades through extension tables that declare `namespaceColumn`; ordinary data paths take no cross-namespace shortcuts. | `TragetiStore.ts:1173-1206` | Erasure residue and hygiene tests (TRG-T2-009, -035, -036). Optional hard cross-namespace link rejection (TRG-T2-008). | Preserved; hardened |
| INV-09 | Defaults make no network calls, emit no telemetry and do not log assertion/episode content, excerpts, embeddings or query text. | rev2 "Security Considerations" | Log-sensitivity canary test (TRG-T2-030). Adapter is a separate MIT package with opt-in network use (TRG-T2-024..026). Core never imports it. | Preserved |
| INV-10 | Encryption is out of scope: trageti has no key handling and no encryption flag. | rev2 "Does Not Do" | SQLCipher is a compatibility profile only (TRG-T2-018..022). `prepareDatabase` rejects key-material pragmas (TRG-T2-020). | Preserved |
| INV-11 | Backward compatibility of 0.x consumers: breaking changes in 0.y ship with a migration guide; from 1.0, only majors break; deprecated symbols (`NewAssertion`, `DefaultScorer`, `RetrievalScorer`, `store.advanced.closeAssertion`) live for at least one minor and emit `TRGT_DEPRECATED_USAGE` once per process. | rev2 "Versioning Policy"; `src/index.ts` | All deprecated symbols are kept through 1.x. Migration guide `_docs/migration-v0.4-to-v1.0.md` (TRG-T5-008). | Preserved; breaks listed in §2.1 |
| INV-12 | Coverage gate: lines/functions/statements 95%, branches 85%. | `vitest.config.ts` | Every requirement below carries tests. The gate is not lowered; any waiver needs an ADR. | Preserved |
| INV-13 | Single-package, zero-runtime-dependency core with peers `better-sqlite3` (required) and `sqlite-vec` (optional). | `package.json`; rev2 "Peer Dependencies" | Companion adapter packages are separate (TRG-T2-028). `better-sqlite3` import becomes lazy (TRG-T2-019), which relaxes load-time, not runtime, requirements. | Changed (§2.1) |

### 2.1 Invariants intentionally changed for 1.0

Each row names the affected docs, tests and compatibility surfaces. Each change is specified in the amendment draft; none takes effect before owner approval.

| Change | Invariant | What changes | Affected docs | Affected tests | Compatibility surface |
|---|---|---|---|---|---|
| CH-01 Score semantics under rerank | INV-01, INV-05 | `RetrievedAssertion.score` becomes the final ordering score; adds `scores.{firstStage,rerank}`. Without a reranker `score` is unchanged. Reranker ties use the determinism tuple. | rev2 §Step 5–6; README retrieval/reranker sections; addendum | new reranker score/monotonicity tests; update existing reranker tests | Alpha-only: the reranker is not in rev2 and not in the only published version (`0.4.1-alpha.0`). Consumers on the unpublished `0.4.2-alpha.0` that read `score` of reranked results see a different value. |
| CH-02 `rerankCandidateLimit < limit` rejected | INV-01 | New `RetrievalInputError` code. Previously accepted (tail results kept first-stage scores). | addendum, README | new validation test | Alpha-only. |
| CH-03 Link write lower bound | INV-06 | `writeLink`/bundle links with `validFrom < max(from.validFrom, to.validFrom)` fail with `ValidationError`. | rev2 AssertionLink section; README graph section | link write tests, bundle parity | Behavioural tightening; callers importing "dirty" history must order data. Existing rows are never rewritten or deleted (TRG-T1-001). |
| CH-04 Traversal validates source | INV-06 | `getConnected`/`findPath` ignore links whose origin assertion is not valid at the anchor. | rev2 GraphQueryAdapter; `_docs/dev/README.md` | graph tests | Custom `GraphQueryAdapter`s MUST match (TRG-T1-006). |
| CH-05 `closeAssertion` lock | INV-08 | `advanced.closeAssertion()` throws `NAMESPACE_OPERATION_LOCKED` while a namespace op lock is held. | rev2 Maintenance; addendum | new lock tests | Previously succeeded during reindex (a bug). |
| CH-06 `explain()` parity | INV-01 | `explain()` throws what `retrieve()` throws for `retrievalStrategy: 'vector'` readiness failures; previously noted in `notes`. | rev2 explain description | parity matrix test | Behavioural change for UI code that read the note. |
| CH-07 Multi-process writes supported | INV-01 | "does not coordinate multi-process writes" becomes a supported single-host pattern. Mutations use `BEGIN IMMEDIATE`; busy errors become typed `STORE_BUSY`; the lock-stale default drops from 24 h to 15 min with a configurable time-based heartbeat. | rev2 "Does Not Do", Open Questions | multi-process suite | Additive plus a lock-recovery timing change. Network filesystems stay unsupported. |
| CH-08 Extension values on assertion write | INV-01 | Reverses the 0.4.0 choice that core writers do not accept extension values (assertions only). Needed for metadata filters (TRG-T2-010/011). | rev2 SchemaExtensions; CHANGELOG 0.4.0 note | extension-column write/filter tests | Additive optional field. |
| CH-09 Lazy `better-sqlite3` load, optional peer | INV-13 | The peer becomes `optional: true`; a missing binding throws `MissingPeerDependencyError` only when trageti must open a file path. | rev2 "Peer Dependencies" | e2e test with no `better-sqlite3` resolvable | Additive. |
| CH-10 Node floor 22 | INV-11 | `engines.node` `>=18` becomes `>=22.0.0`; tsup target `node22` (D-05). | README, rev2 "Target runtime", CHANGELOG | CI matrix | Breaking for Node 18 and Node 20 consumers (allowed in 0.x to 1.0; in migration guide). |
| CH-11 Spec 1.0 adoption gate | INV-11 | Only if the owner picks option B/C in §7. | rev2 "1.0 Stabilization Criteria" | none | Governance only. |

## 3. Baseline

Evidence gathered 2026-12-07 from the 1.0 planning branch. The test gate was not re-run in this session (no `node_modules`); the last recorded gate is the verification matrix header (`0.4.0-rev.0`: 385 tests, 95.08/88.43/98.8/95.08).

### 3.1 Repository facts

| Area | Fact | Evidence |
|---|---|---|
| Source layout | `src/{db,defaults,domain,errors,internal,pipeline,store}`, single entry `src/index.ts`; `TragetiStore.ts` is 2071 lines | `wc -l` |
| Tests | 12 unit, 31 integration, 1 e2e file; fixtures through legacy v005 steady state | `test/` |
| Migrations | v001 baseline, v002 namespace operation locks, v003 lock heartbeat (`heartbeat_at`, index) | `src/db/migrations/index.ts:6-11` |
| CI | ubuntu-latest only; Node 18.x/20.x/22.x; coverage and e2e on 20.x only; no OS matrix, no audit, no CodeQL | `.github/workflows/ci.yml` |
| Publish | `changesets/action`, `NPM_CONFIG_PROVENANCE: true`, but no `permissions:` block (no `id-token: write`); published `0.4.1-alpha.0` carries signatures but no `attestations` entry | `.github/workflows/publish.yml`; `npm view trageti@0.4.1-alpha.0 dist` |
| Runtime floor | `engines.node >=18`; tsup target `node18`; peers `better-sqlite3 >=9.0.0`, `sqlite-vec >=0.1.0` (open-ended) | `package.json`, `tsup.config.ts` |
| Hard imports | `better-sqlite3` is value-imported at module load by `prepareDatabase.ts:1`, which `src/index.ts` re-exports | `prepareDatabase.ts:1` |
| Write transactions | `db.transaction(...)` (deferred BEGIN), no `.immediate()`; only the migration runner uses `BEGIN IMMEDIATE` | `grep` of `src/` |
| Lock model | `trageti_namespace_locks` row per namespace; stale after 24 h by `COALESCE(heartbeat_at, acquired_at)`; heartbeat refreshed per reindex batch | `TragetiStore.ts:103`, `:1735`, `reindex.ts:160,234` |
| Pragmas | `prepareDatabase({pragmas})` accepts any identifier key, so `key`/`rekey` pass validation | `prepareDatabase.ts:10-26` |
| Spec drift | `_docs/dev/README.md` still points to `trageti-spec-v0.3.md`, but rev2 is the actual contract (TRG-T0-007). `AGENTS.md` and `CLAUDE.md` no longer drift: this branch made them defer to `_docs/specs/README.md` (D-08, TRG-T0-004). | `_docs/dev/README.md:3`; `AGENTS.md` "Sources of truth" |
| 0.4.x features not in rev2 | `IRetrievalReranker`/`rerankCandidateLimit`, `selfCitation`, `TokenCounter`/`FormatterTokenOptions`, `retrievalLimit`/`retrievalExpansion`, `AssembledContext.coverage`, union candidate generation, `RetrievalMeta.matchedCount`, v002/v003, 9 error-code values and 3 log codes absent from rev2 | `src/domain/types.ts:248,370-378,418-442`; `src/index.ts:93-94` |

### 3.2 Open-findings table

Sources: `_docs/reviews/trageti-v0.4.2-alpha.0-codex-code-review.md` (review) and `_docs/reviews/trageti-claudeai-v0.4.1-alpha.1-audit.md` (audit). Status was checked against `src/` at HEAD `f4f7537`.

| Ref | Finding | Source | Status | Evidence at HEAD | Closed by |
|---|---|---|---|---|---|
| BL-01 | P1: link temporal consistency. `validateLinkReferences` checks existence and namespace only; CTE base term joins only the target assertion. | review P1-1 | OPEN | `TragetiStore.ts:1847-1881` (no validity check); `CTEGraphAdapter.ts:74-75` and `:176-177` join `target` only; recursive terms `:91-92`, `:193-194` likewise | TRG-T1-001..006 |
| BL-02 | P1: `advanced.closeAssertion()` bypasses namespace locks. | review P1-2 | OPEN | `TragetiStore.ts:539-548`, `:550-571` contain no `requireNamespaceUnlocked`; compare `:374,392,467,502,576,595,1173,1383` | TRG-T1-007, -008 |
| BL-03 | P1: reranked order not reflected in `score`. | review P1-3 | OPEN | `retrieve.ts:539` strips `rerankScore`; `:551` emits `score: c.score` | TRG-T1-009, TRG-T2-001..004 |
| BL-04 | P2: `explain()` vector-readiness parity. | review P2-1 | OPEN | `TragetiStore.ts:1462` pushes `retrievalStrategy 'vector' would fail: ${blocker}` into `notes`; `retrieve()` throws (`:1020`, `:1925`) | TRG-T1-010 |
| BL-05 | P2: stale lockfile version. | review P2-2 | OPEN | `package-lock.json:3,9` = `0.4.1-alpha.1`; `package.json:3` = `0.4.2-alpha.0` | TRG-T1-011, -012 |
| BL-06 | P2: IDs are database-global but undocumented. | review P2-3 | OPEN | `v001_baseline.ts:39,49` `id TEXT PRIMARY KEY`; README has no ID-scope text | TRG-T1-013, TRG-T2-007 |
| BL-07 | P3: comments and README drift (`retrieve.ts` comments, `matchedCount`, reserved-word claim). | review P3-1 | OPEN | review cites `retrieve.ts:337,371`, `README.md:230,532`; not re-edited since | TRG-T1-014 |
| BL-08 | P3: demos lack 0.4.2 surfaces; `contextOptionsFromQuery` drops reranker fields. | review P3-2 | OPEN | `demos/shared/synthesis.ts:129` (per review); no demo imports `IRetrievalReranker` | TRG-T4-014 |
| BL-09 | P3: spec still names `0.4.0-rev.0`. | review P3-3 | OPEN | `rev2:5`; verification matrix title `0.4.0-rev.0` | TRG-T0-001..005 |
| BL-10 | Audit F9: prerelease on `latest` dist-tag. | audit F9 | OPEN (registry) | `npm view trageti dist-tags` returns `{alpha:'0.4.1-alpha.0', latest:'0.4.1-alpha.0'}` | TRG-T0-006, TRG-T5-010 |
| BL-11 | Audit F1 hybrid recall bounded to vector set. | audit F1 | CLOSED (review verdict "mostly resolved") | independent BM25 and vector candidates are unioned (changeset `alpha-two-release.md`); code comments stale (BL-07) | n/a |
| BL-12 | Audit F8 cross-process races. | audit F8 | PARTIAL | heartbeat v003 and `BEGIN IMMEDIATE` migrations exist; write transactions deferred; lock check not atomic with writes | TRG-T2-013..017 |
| BL-13 | New: `prepareDatabase` accepts `key`/`rekey` pragmas, so key material could pass through trageti. | this plan | OPEN | `prepareDatabase.ts:10-26` | TRG-T2-020 |
| BL-14 | New: provenance not produced by publish workflow. | this plan | OPEN | no `permissions:`; no `attestations` in registry `dist` | TRG-T3-016 |
| BL-15 | New: static `better-sqlite3` import blocks hosts that ship only a drop-in fork. | this plan | OPEN | `prepareDatabase.ts:1`; `src/index.ts` re-export | TRG-T2-019 |
| BL-16 | New: `sqlite-vec >=0.1.0` peer range is unbounded for a 0.x package. | this plan | OPEN | `package.json` peerDependencies | TRG-T3-008 |
| BL-17 | New: stale-lock window 24 h; heartbeat is per-batch, so a crashed reindex blocks the namespace for up to 24 h and a slow batch has no time guarantee. | this plan | OPEN | `TragetiStore.ts:103`; `reindex.ts:160,234` | TRG-T2-017 |

## 4. Phase overview

| Phase | Name | Size | Entry |
|---|---|---|---|
| T0 | Spec rebaseline | S | this plan `proposed` |
| T1 | Correctness | M | T0 gate |
| T2 | 1.0 API decisions | L | T1 gate; owner decisions D-01..D-07 |
| T3 | Platform | M | T2 gate (SQLCipher job exists) |
| T4 | Proof and DX | M | T3 gate |
| T5 | RC to 1.0.0 GA | S | T4 gate; adoption gate decided (§7) |
| T6 | 1.x line | ongoing | GA |

```mermaid
flowchart LR
  T0[T0 Rebaseline] --> T1[T1 Correctness]
  T1 --> T2[T2 1.0 API decisions]
  T2 --> T3[T3 Platform]
  T3 --> T4[T4 Proof and DX]
  T4 --> T5[T5 RC / GA]
  T5 --> T6[T6 1.x]
  T2 -. SQLCipher profile, embed adapter, multi-process writes .-> H[Downstream host integration]
  T5 -. RC consumed .-> H
  H -. consumer evidence .-> AG{{1.0 adoption gate}}
  X[External integrations] -. design-partner evidence .-> AG
  AG --> T5
```

Parallelism allowed: T3 CI work (OS matrix, supply chain) may start once TRG-T2-021 exists; T4 benchmark harness may start at T3 entry; docs-site scaffolding may start at T2 exit. No phase gate may be passed out of order.

Verification prefixes below: `test:`, `review:`, `evidence:`, `legal:`.

## 5. Phases

### T0. Spec rebaseline

**Objective.** Make the written contract match the implemented 0.4.x behaviour before any 1.0 decision builds on it. Spec first (AGENTS.md "Sources of truth").

**Entry.** Owner reviews this plan and the two drafts.

**Deliverables.** Accepted addendum (`_docs/specs/trageti-spec-v0.4-addendum.md`, promoted from the draft); refreshed verification matrix; the `_docs/dev/README.md` pointer fix (TRG-T0-007; agent docs already defer to the specs index under TRG-T0-004, addendum §11); recorded npm/provenance state.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T0-001 | The v0.4 addendum MUST be accepted by the owner and MUST document every 0.4.x surface listed in §3.1 "0.4.x features not in rev2" exactly as implemented, with `src/` citations. | review: owner approval record; addendum checklist |
| TRG-T0-002 | The verification matrix MUST be refreshed to the addendum's package version and MUST contain a row (implementation and test) for every `ErrorCode` value, every `TRGT_*` literal and every metric name found in `src/`; surfaces with no referencing test (`TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED`, `SUPERSESSION_DEPTH_EXCEEDED`) MUST gain a test. | review: matrix diff against `src/` |
| TRG-T0-003 | A contract script MUST fail CI if an `ErrorCode` value, `TRGT_*` literal or `trageti.*` metric name exists in `src/` and is absent from the verification matrix. | test: `test/unit/contract-docs.test.ts` |
| TRG-T0-004 | `CLAUDE.md` and `AGENTS.md` MUST be adapted from the maintainers' agent-guidance templates. They MUST name no specific spec version and MUST defer to `_docs/specs/README.md`, the single index of the active contract, its precedence rule and its verification matrix. When the addendum is accepted, only the index changes. (D-08, applied 2026-12-08.) | review: diff of the agent docs and the specs index |
| TRG-T0-005 | The addendum MUST state the spec precedence rule (addendum over rev2 over v0.3) and mark `trageti-spec-v0.3.md` as superseded in its own header. | review: addendum §1 |
| TRG-T0-006 | The release manager MUST record `npm view trageti dist-tags versions dist` output and a disposition for BL-10 (leave `latest` until GA and add a README prerelease banner, or deprecate `0.4.1-alpha.0`). | evidence: archived command output and disposition |
| TRG-T0-007 | `_docs/dev/README.md` MUST reference `_docs/specs/README.md` instead of `trageti-spec-v0.3.md`. | review: diff |

**Exit gate.** All T0 IDs verified; the doc set is aligned with code; owner sign-off.

**Risks.** TRK-01: the owner defers addendum approval, which blocks T1 spec wording. Mitigation: T1 code fixes need no spec text to start; only the final amendment application waits.

### T1. Correctness

**Objective.** Close all open P1 and P2 findings (BL-01..BL-06) with regression tests. No new features.

**Entry.** T0 gate passed. D-01 (score recommendation, §8) decided or defaulted to the recommendation.

**Deliverables.** Code and test fixes; README ID-scope section; release-metadata check script; findings-closure record `_docs/reviews/trageti-v1.0-findings-closure.md`.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T1-001 | `writeLink` MUST reject (`ValidationError`) a link whose `validFrom` is less than `max(from.validFrom, to.validFrom)`. Existing rows MUST NOT be rewritten or deleted by upgrade. | test: `test/integration/graph-traversal.test.ts` (new cases) |
| TRG-T1-002 | The same rule MUST apply to links inside `writeEpisodeBundle`, using in-flight assertion `validFrom` values. | test: `test/integration/write-episode-bundle.test.ts` |
| TRG-T1-003 | `CTEGraphAdapter.findConnected` MUST join the origin assertion in the base term and require `source.valid_from <= anchor` and, unless `includeSuperseded`, `source.valid_until IS NULL OR > anchor`. | test: origin-future and origin-expired cases return no links |
| TRG-T1-004 | `CTEGraphAdapter.findPath` MUST apply the same origin check, returning `null` when the first hop starts from a future or expired source. | test: same file |
| TRG-T1-005 | With `includeSuperseded: true`, traversal MUST still exclude future assertions at both ends and relax only expiry. | test: includeSuperseded matrix (past/closed/future) |
| TRG-T1-006 | The `GraphQueryAdapter` contract text MUST state that custom adapters validate source and target temporal validity; the default adapter's cross-namespace continuation tests MUST still pass. | review: spec text in amendment; test: existing cross-namespace cases |
| TRG-T1-007 | `advanced.closeAssertion()` MUST call `requireNamespaceUnlocked(existing.namespace, 'advanced.closeAssertion')` after hydrating the assertion and before any mutation. | test: pre-inserted lock row yields `NAMESPACE_OPERATION_LOCKED` |
| TRG-T1-008 | A deferred-provider reindex test MUST show `closeAssertion` rejected while the reindex is in flight and accepted after release. | test: `test/integration/reindex-options.test.ts` |
| TRG-T1-009 | Interim score fix: results MUST satisfy the CH-01 contract (`score` equals final ordering score; `scores.firstStage` preserved) before T1 exits. | test: reranker promotion test; monotonic scores |
| TRG-T1-010 | `explain()` MUST throw the same typed error as `retrieve()` for each vector-strategy blocker (vectorless namespace, no provider, sqlite-vec missing, vec0 table missing); hybrid keeps fallback notes. | test: parity matrix, 4 blockers x 3 strategies, asserting equal `code` between `retrieve()` and `explain()` |
| TRG-T1-011 | A release-metadata script MUST fail CI unless `package.json` version, `package-lock.json` root versions, top `CHANGELOG.md` entry, `.changeset/pre.json` mode/tag and `publishConfig.tag` agree. | test: `scripts/check-release-metadata.mjs` run in CI with a failing fixture |
| TRG-T1-012 | `package-lock.json` MUST be regenerated to the package version with no dependency changes. | review: lockfile diff limited to version lines |
| TRG-T1-013 | README MUST gain a "Choosing IDs" section stating that episode, assertion, link and citation IDs are database-global, with a prefixing recommendation and a multi-tenant warning. | review: README diff; example snippet compiled in docs tests |
| TRG-T1-014 | Stale comments (`retrieve.ts:337,371`), README `RetrievalMeta` (`matchedCount`) the reserved-word claim for extension columns, and the `rerankCandidateLimit` doc comment (says `limit * 4`; code uses 3 at `retrieve.ts:493`) MUST be corrected. | review: diff against implementation |
| TRG-T1-015 | Every closed finding MUST have a regression test that fails on the pre-fix code, and the coverage gate (95/95/95/85) MUST stay green. | test: CI coverage job; review: PR checklist |
| TRG-T1-016 | The findings-closure record MUST list every BL-01..BL-17 item with disposition and evidence path. | evidence: `_docs/reviews/trageti-v1.0-findings-closure.md` |

**Exit gate.** No open P1 or P2; BL-01..BL-06 closed with tests; coverage green; closure record archived; owner sign-off.

**Risks.** TRK-02: CH-03 rejects imports that previously worked. Mitigation: error message names both endpoint `validFrom` values; migration-guide entry; traversal-side pruning (TRG-T1-003/004) protects already-stored dirty links.

### T2. 1.0 API decisions

**Objective.** Decide and implement every 1.0 contract question that blocks downstream host integration, and freeze the public surface for beta API reports.

**Entry.** T1 gate passed; owner decisions D-01..D-07 recorded (§8; D-07 covers CH-08).

**Deliverables.** Score contract; tenant/ID policy; metadata filters; multi-process write model; SQLCipher compatibility profile and CI job; OpenAI-compatible embedding adapter package; reranker timeout; contract snapshots; api-extractor report; accepted amendment applied to the spec.

#### 5.T2.1 Score contract (recommendation R-01)

Options considered: (A) `score` is the final ordering score and `scores.{firstStage,rerank}` carries the breakdown; (B) keep `score` first-stage and add `rerankScore`. **Recommended: A.** It makes `results` order explainable from `score` (monotonic non-increasing), which is what thresholds, UIs and synthesis helpers assume. B leaves every consumer reading a field that contradicts the order. The cost of A is a changed value only for reranked queries (alpha-only surface, CH-01). Raw `scoreComponents` is untouched.

#### 5.T2.2 Tenant/ID policy (recommendation R-02)

Options: (A) keep database-global IDs as a documented, normative design; add an opt-in `idPolicy` that enforces namespace-prefixed IDs; (B) composite keys `(namespace, id)` with endpoint-namespace columns on links. **Recommended: A for 1.x.** B needs a table-rebuild migration, changes link semantics and breaks every cross-namespace consumer; it is a 2.0 candidate. Hosts that already use globally unique IDs (for example UUIDs) pay nothing for A. Cross-namespace links stay allowed by default (`warn`, as rev2) with an opt-in `crossNamespaceLinks: 'reject'` for tenant-isolated hosts.

#### 5.T2.3 Multi-process write coordination (recommendation R-03)

Options: (A) a single-writer lease with heartbeat in the v003 lock table, extended from per-namespace operation locks to every write; (B) SQLite-native serialization: WAL plus `BEGIN IMMEDIATE` for every mutation, `busy_timeout` retry, a typed busy error, and the namespace-lock check moved inside the same transaction. **Recommended: B.** A reimplements what SQLite already guarantees, adds a liveness problem (a killed writer leaves a lease that only wall-clock expiry clears, and clock skew between processes can expire a live lease), and adds a write on every write. B is crash-safe by construction and needs no new schema. The v003 lock table remains only for the long multi-transaction operation that acquires it (`reindexNamespace`), where it already serves; its heartbeat becomes time-based (TRG-T2-017). Scope: processes on one host sharing a local filesystem (WAL needs shared memory); network filesystems and multi-host writers are documented as unsupported.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T2-001 | `RetrievedAssertion.score` MUST equal the score that determined its position in `results`. Without a reranker it MUST equal the first-stage score. | test: reranked and non-reranked retrieve tests |
| TRG-T2-002 | `RetrievedAssertion.scores` MUST be present as `{ firstStage: number; rerank?: number }`; `rerank` MUST be present iff a reranker scored that candidate. | test: shape test in `semantic-retrieval` suite |
| TRG-T2-003 | `rerankCandidateLimit` smaller than the effective `limit` MUST throw `RetrievalInputError` with new code `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`, so every returned result is reranked. | test: validation test |
| TRG-T2-004 | With a reranker, results MUST be ordered by `(score DESC, validFrom DESC, createdAt ASC, id ASC)`, and the determinism contract tests MUST cover reranker ties. | test: tie fixture, repeated runs identical |
| TRG-T2-005 | `RetrievalQuery` and `TragetiStoreOptions` MUST accept `rerankTimeoutMs`. The reranker MUST receive an `AbortSignal` that aborts on timeout or on the caller's `signal`, and the call MUST fail with new code `RERANKER_TIMEOUT` even when the reranker ignores the signal (result discarded). Composition MAY use `AbortSignal.any`, which the Node `>=22` floor (D-05) guarantees. | test: stub reranker that ignores abort; fake timers |
| TRG-T2-006 | `rerankFailureMode: 'throw' \| 'fallback'` (default `'throw'`) MUST select behaviour on reranker error or timeout. `'fallback'` MUST return first-stage order, add a `RetrievalWarning` with code `TRGT_RERANKER_FALLBACK` and set `meta.rerankApplied` to false. | test: both modes |
| TRG-T2-007 | The spec MUST declare IDs database-global as a 1.x contract, and `ValidationOptions.idPolicy: 'none' \| 'namespace-prefix'` (default `'none'`) MUST, when set to `'namespace-prefix'`, reject episode, assertion, link and citation IDs not starting with `<namespace>:`. | test: write-path tests for all four ID kinds |
| TRG-T2-008 | `TragetiStoreOptions.crossNamespaceLinks: 'warn' \| 'reject'` (default `'warn'`) MUST, when `'reject'`, make `writeLink` and bundle links fail unless link, source and target namespaces are equal. | test: write tests; `TRGT_CROSS_NAMESPACE_LINK` unchanged under `'warn'` |
| TRG-T2-009 | An erasure test MUST create a namespace with episodes, assertions, citations, links (including inbound links from another namespace), FTS rows, a vec0 table, an extension table with `namespaceColumn` and a lock row, call `deleteNamespace`, and assert no row, FTS shadow row or vec0 row referencing the namespace's IDs or content remains. It MUST also cover the extension-table configuration in TRG-T2-036 and the physical-remnant checks in TRG-T2-035. | test: `test/integration/erasure-residue.test.ts` |
| TRG-T2-010 | `RetrievalQuery.where` MUST accept equality, `in`, and range (`gt`,`gte`,`lt`,`lte`) predicates over declared assertion `ColumnExtension` columns only. Unknown columns MUST throw `RETRIEVAL_INVALID_FILTER`. Predicates MUST be parameterized, applied in the temporal-filter step of both vector and BM25 branches, reflected in `matchedCount` and reported by `explain()`. | test: filter tests per strategy; injection attempt test |
| TRG-T2-011 | `NewAssertionInput.extensions` (optional) MUST be validated against declared assertion columns and written in the same transaction and namespace-lock check as the assertion (CH-08). | test: write/read round trip; undeclared column rejected |
| TRG-T2-012 | The maintainers MUST decide, by T2 mid-point, how a host gates retrieval on an extension-table predicate such as a host-defined approvals table (candidate: a declared `existsIn` predicate bound to a `TableExtension` with an `assertionIdColumn`) and MUST either implement it or document a tested alternative (approved-only index/write pattern). After-the-fact middleware filtering MUST NOT be the only documented path because it distorts `limit`. | review: decision record in amendment §A-11; test: approval-gating fixture |
| TRG-T2-013 | Every mutating public method MUST run its writes in an immediate transaction (`BEGIN IMMEDIATE`). | test: statement-trace test over all mutators |
| TRG-T2-014 | The namespace-lock check MUST execute inside the same immediate transaction as the write it guards (no check-then-write gap). | test: two-connection interleaving test |
| TRG-T2-015 | `SQLITE_BUSY` surviving `busy_timeout` MUST surface as `TragetiError` with new code `STORE_BUSY` preserving the driver code as cause metadata. No untyped `SQLITE_BUSY` may escape a public method. | test: forced contention test |
| TRG-T2-016 | A multi-process suite MUST run at least 4 writer processes against one file DB and show: no lost writes, no untyped errors, one successor per superseded assertion, citation-per-assertion invariant intact, `PRAGMA integrity_check` and `foreign_key_check` clean. It MUST also show a cross-process reindex lock rejecting writes and a `SIGKILL`ed holder being recovered. | test: `test/integration/multi-process.test.ts` (child processes) |
| TRG-T2-017 | Lock heartbeat MUST be time-based (default 30 s) and the stale threshold MUST be configurable (default 15 min, at least 5x the heartbeat). `TRGT_NAMESPACE_LOCK_STALE_CLEARED` semantics MUST NOT change. A reindex whose heartbeat update matches zero rows (lock lost) MUST abort before any swap. | test: fake-timer heartbeat and stale tests |
| TRG-T2-018 | A SQLCipher compatibility profile document MUST define the contract (host opens and keys the handle, then passes it; trageti never touches keys), list tested driver and version pairs, and list unsupported cases (network filesystems, drivers without `loadExtension`). | review: `_docs/guides/sqlcipher-profile.md` checklist |
| TRG-T2-019 | `import 'trageti'` MUST NOT require `better-sqlite3` to resolve when the host passes its own handle; the binding MUST load lazily and throw `MissingPeerDependencyError` only when trageti must open a path. `better-sqlite3` MUST become an optional peer. An npm-alias install of a drop-in fork MUST be documented as the primary supported route. | test: e2e in a fixture project without `better-sqlite3` |
| TRG-T2-020 | `prepareDatabase({ pragmas })` MUST reject `key`, `rekey`, `hexkey`, `textkey` and `cipher*` pragmas with `ValidationError`, without echoing the value. | test: unit test |
| TRG-T2-021 | CI MUST run the complete unit, integration and e2e suites on a SQLCipher-keyed database through a driver switch in `test/helpers/openTestDb.ts`. | test: CI job `sqlcipher` |
| TRG-T2-022 | On the SQLCipher job the following MUST pass: `sqlite-vec` loads and vec0 insert/KNN works; FTS5 works; WAL mode holds; golden-query results equal the plain-driver results; `PRAGMA rekey` then reopen preserves retrieval results; a backup-API copy of the keyed database retrieves identically with the key and cannot be opened or read without the key or with a wrong key. | test: `test/integration/sqlcipher-profile.test.ts` |
| TRG-T2-023 | A contract test MUST apply trageti's migrations and a stand-in host migration runner in both orders and show that both version tables are intact and `PRAGMA user_version` is untouched by trageti. | test: `test/integration/host-runner-coexistence.test.ts` |
| TRG-T2-024 | An MIT companion package `trageti-embed-openai-compatible` MUST implement `EmbeddingProvider` against `POST {baseUrl}/v1/embeddings` (`model`, `input: string[]`, `encoding_format: "float"`), order results by `index`, support batching (`maxBatchSize`), per-purpose text prefixes (`prefixes.query`, `prefixes.assertion`), `AbortSignal`, `timeoutMs` and bounded retries (default 2, idempotent only), with zero runtime dependencies. | test: package suite with an in-process `node:http` fake |
| TRG-T2-025 | The adapter MUST refuse non-loopback hosts unless listed in an explicit `allowedHosts` option, so a misconfiguration cannot send content off-device. | test: refused and allowed host cases |
| TRG-T2-026 | The adapter MUST NOT log or embed request text, response vectors or credentials in errors, and an `apiKey` MUST be sent only when supplied. | test: canary-string test over thrown errors and logger output |
| TRG-T2-027 | The adapter MUST validate response count, dimension and finite values and throw typed errors that the store wraps as `EmbeddingProviderError`. | test: malformed-response matrix |
| TRG-T2-028 | An ADR MUST record the packaging decision (R-04, below), and the repository MUST be converted to npm workspaces if companion packages are chosen, with Changesets covering all packages. AGENTS.md "single-package" wording is then updated by owner-approved change. | review: ADR; AGENTS.md diff |
| TRG-T2-029 | A checked-in contract snapshot (`test/contract/contract-snapshot.json`) MUST list every `ErrorCode` value, `TRGT_*` literal and `trageti.*` metric name; CI MUST fail on any removal or rename and MUST require a changeset for additions. | test: `test/unit/contract-snapshot.test.ts` |
| TRG-T2-030 | A canary test MUST run the integration suite with a capturing `Logger` and `Metrics` and assert that no logged field or metric tag contains seeded assertion text, excerpt, query text or vector values. Namespace identifiers MUST be classified in the spec as identifier-class fields, and the same rule MUST cover thrown error messages and error metadata (namespaces may be personal identifiers such as a patient or client ID). | test: `test/integration/log-sensitivity.test.ts` |
| TRG-T2-031 | An `api-extractor` report MUST be checked in; every export MUST carry `@public`, `@beta` or `@internal`; an API diff without a changeset MUST fail CI. | test: CI api-report job |
| TRG-T2-032 | A guard test MUST fail if `package.json` dependencies or any `src/` import reference `@qwandery/*` or any downstream host application package, and the licence job MUST show no copyleft in runtime dependencies. | test: guard and licence-check jobs |
| TRG-T2-033 | The 1.0 amendment draft MUST be accepted and applied to the spec (promoted to the next spec revision) before T2 exits. | review: owner approval; spec diff |
| TRG-T2-034 | Upgrade fixture tests MUST open databases created at schema v001, v002 and v003 and migrate them to head with data intact. | test: `test/integration/migrations.test.ts` fixtures |
| TRG-T2-035 | Erasure MUST cover physical remnants, not only rows. The spec MUST define, and a test MUST show, that after `deleteNamespace` plus the documented hygiene steps (`PRAGMA secure_delete` enabled before the deletes, FTS5 `'optimize'` on trageti's full-text index, then `PRAGMA wal_checkpoint(TRUNCATE)`), a byte scan of the database file and its `-wal` file finds none of the namespace's seeded canary content. The docs MUST tell hosts that backups and copies taken before erasure still contain the erased data and that their retention and expiry are the host's responsibility. Who runs the hygiene steps is an open owner decision (below). | test: `test/integration/erasure-hygiene.test.ts` (canary byte scan, plain driver); review: erasure guide |
| TRG-T2-036 | `deleteNamespace` MUST NOT silently skip an extension table registered with `referencesNamespace: true` and no `namespaceColumn`. Registration MUST reject that configuration (today `init()` does, `src/db/schema/extensions.ts:63`; keep it), and `deleteNamespace` MUST throw a typed error before deleting anything if it meets such a table anyway (for example options mutated after `init()`), instead of the current `continue` (`src/store/TragetiStore.ts:1185`). | test: registration rejection; forced-configuration `deleteNamespace` throws and leaves the namespace intact |

> **Open owner decision:** whether erasure (`deleteNamespace`) overrides a held namespace operation lock. Today it throws `NAMESPACE_OPERATION_LOCKED`, and a crashed holder can block it until the lock goes stale (24 h today; TRG-T2-017 shortens this). The same decision covers how mutators, `deleteNamespace` included, behave when called inside a transaction the host already holds (nesting versus the `BEGIN IMMEDIATE` rule in TRG-T2-013).

> **Open owner decision:** whether trageti or the host owns physical deletion (TRG-T2-035): trageti runs the hygiene steps inside or after `deleteNamespace`, offers an opt-in helper, or documents them for the host to run, given that `secure_delete` and WAL checkpoints act on the whole database the host shares.

> **Open owner decision:** whether the SQLCipher profile should refuse a string path (which opens, or creates, an unencrypted file through the plain driver) or a handle that is not keyed. Refusing would require trageti to detect keying, which is in tension with INV-10 ("encryption is out of scope").

> **Open owner decision:** approval gating. A-11 (TRG-T2-012) is "design pending", but a downstream host treats approval gating before ranking as required. The owner decides whether it becomes a 1.0 requirement that blocks T2 exit or stays optional with the documented alternative.

**R-04 Embedding-adapter packaging (rev2 Open Question).** Options: (A) subpath exports of core (`trageti/embed/openai-compatible`); (B) companion packages in the same repo. **Recommended: B.** Core is `sideEffects: false` with no network capability; a network-capable adapter in the core tarball enlarges every consumer's audit surface and ties adapter semver to core. Provider APIs drift faster than the storage contract. Cost: repo conversion to workspaces and an AGENTS.md wording change (TRG-T2-028). The first adapter is `trageti-embed-openai-compatible`; the `trageti-sqlcipher` helper package is **not** created, because trageti holds no key logic and the profile is a document, a test helper and a CI job. Revisit only if a concrete helper need appears.

**Exit gate.** All T2 IDs verified; API reports recorded as beta; amendment applied; ADRs for R-03 and R-04 recorded; owner sign-off.

**Risks.**

| Ref | Risk | Mitigation |
|---|---|---|
| TRK-03 | `better-sqlite3-multiple-ciphers` cannot load `sqlite-vec` or lacks FTS5 | Spike first in T2 (TRG-T2-022 is the acceptance test). Fallback: document a vectorless/BM25 profile for SQLCipher hosts until resolved; escalate to the owner. |
| TRK-04 | Immediate transactions raise contention for many writers | Measure in T4 benchmarks; document single-writer-per-namespace guidance. |
| TRK-05 | Metadata filter design grows into a query language | Equality/in/range, AND-only, declared columns only. Anything richer is T6. |
| TRK-06 | Companion packages stall adoption | Keep the adapter small, document it in the quickstart, publish under the same release train. |

### T3. Platform

**Objective.** Prove trageti installs and behaves identically on every supported platform, and lift the supply-chain bar (TRG-T3-013..017).

**Entry.** T2 gate passed (the SQLCipher job exists).

**Deliverables.** Cross-OS CI; prebuild verification; Node 22 floor; sqlite-vec risk controls; Electron/Tauri guide; security and supply-chain CI; corrected publish workflow.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T3-001 | CI MUST run lint, typecheck, the full test suites and e2e on Linux x64 (glibc), macOS arm64 (`macos-14`) and Windows x64 (`windows-latest`). | test: CI matrix |
| TRG-T3-002 | CI MUST run the full suites in a Linux musl environment (`node:*-alpine` container). If `sqlite-vec` has no musl build, the job MUST assert graceful `MissingPeerDependencyError` and full BM25 operation, and the limitation MUST be documented as unsupported for vectors. | test: CI musl job |
| TRG-T3-003 | The Node matrix MUST be 22 and 24 (Node 18 and 20 removed); coverage and e2e run on one designated Node version per OS. | test: CI matrix |
| TRG-T3-004 | `engines.node` MUST be `>=22.0.0` and the tsup target `node22` (CH-10, D-05); CHANGELOG and migration guide MUST record the break. | test: e2e `engines` assertion; review: docs |
| TRG-T3-005 | A prebuild job MUST run `npm ci` in a clean directory per platform and fail if `node-gyp` or a compiler is invoked for `better-sqlite3` or `sqlite-vec`. | test: CI prebuild job (install log assertion) |
| TRG-T3-006 | A consumer-smoke job MUST `npm pack` trageti, install the tarball into an empty project on each OS and run the built-package e2e. | test: CI job |
| TRG-T3-007 | A portability test MUST create a populated file DB (including vec0 and FTS) on Linux, upload it, and on macOS and Windows open it and obtain identical golden-query results. | test: CI cross-job artifact test |
| TRG-T3-008 | `peerDependencies["sqlite-vec"]` MUST be bounded to the tested 0.x range (caret on 0.x), and a scheduled non-blocking canary job MUST run the suite against `sqlite-vec@latest` and open an issue on failure. | test: CI canary; review: package.json |
| TRG-T3-009 | All vec0 SQL MUST remain confined to `EmbeddingRepository` and `ensureVectorReady` paths, enforced by a guard test. Vector tables are rebuildable only by re-embedding, so the sqlite-vec upgrade path MUST be documented as staging-swap reindex. | test: grep guard; review: upgrade note |
| TRG-T3-010 | CI MUST test the lowest declared and the latest `better-sqlite3` major; the peer floor MUST be raised to the lowest tested version. | test: CI matrix |
| TRG-T3-011 | `prepareDatabase` MUST accept `sqliteVecPath` (absolute path to the loadable extension) for bundled sidecars, validating existence before `loadExtension`. | test: unit and e2e with copied extension |
| TRG-T3-012 | A guide `_docs/guides/electron-tauri-sidecar.md` MUST cover native-module ABI rebuild for Electron, `asarUnpack` and extension path resolution, and a Tauri sidecar (Node subprocess) bundling recipe; the recipe MUST be smoke-tested on the three OSes with a bundled minimal app. | review: guide checklist; test: CI sidecar smoke |
| TRG-T3-013 | CodeQL, dependency review on PRs, and Renovate (grouped, weekly) MUST be enabled. | test: CI workflow presence and runs |
| TRG-T3-014 | `npm audit --omit=dev` MUST gate releases against high/critical advisories with a dated waiver file, and a licence inventory job MUST run. | test: CI jobs |
| TRG-T3-015 | `publint` and `@arethetypeswrong/cli` MUST pass for the dual ESM/CJS package. | test: CI job |
| TRG-T3-016 | The publish workflow MUST declare `permissions` including `id-token: write` and produce npm provenance, verified with `npm audit signatures` on a pre-release (BL-14). | evidence: archived workflow run and `npm view ... dist.attestations` |
| TRG-T3-017 | `SECURITY.md` MUST state acknowledgement within 3 business days (current 48 h text satisfies), fix targets critical 14 days and high 30 days, and a documented CVE process. | review: SECURITY.md diff |

**Exit gate.** All T3 IDs verified; matrix green on all platforms for two consecutive weeks of CI; owner sign-off.

**Risks.**

| Ref | Risk | Mitigation |
|---|---|---|
| TRK-07 | sqlite-vec is pre-1.0 and may change its on-disk format or API | TRG-T3-008, -009; BM25 mode remains a first-class fallback; reindex path documented. |
| TRK-08 | No musl or arm64 sqlite-vec artifact | TRG-T3-002 assertion; documented support matrix. Unverified in this session: the npm package layout must be checked in the spike. |
| TRK-09 | ~~Node 20 is past upstream end-of-life~~ Closed by D-05: the floor is `>=22`, so Node 20 is no longer supported. | None needed. |
| TRK-10 | Windows file locking breaks WAL cleanup tests | Run full suite on Windows from the start; adjust test teardown, not library behaviour. |

### T4. Proof and DX

**Objective.** Produce measurable evidence (benchmarks), a documentation site, regulated-domain worked examples and an adoption program that supplies the 1.0 adoption gate.

**Entry.** T3 gate passed.

**Deliverables.** Benchmark harness and baselines; docs site with API reference; quickstart; three regulated-domain examples; demo updates; adoption program; governance files.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T4-001 | A seeded, deterministic benchmark harness (`bench/`) MUST generate datasets of 10k, 100k and 1M assertions (default 384-dimension vectors, configurable) with episodes, citations and temporal supersession chains. | test: generator determinism test; evidence: dataset manifest |
| TRG-T4-002 | The harness MUST record, per size and strategy (`bm25`, `vector`, `hybrid`, hybrid+reranker stub, trajectory): recall@10 against an exhaustive oracle, p50 and p95 retrieve latency, ingest throughput, reindex time (staging-swap), and on-disk DB size. | evidence: results JSON per run |
| TRG-T4-003 | 10k MUST run on every PR, 100k nightly, 1M weekly, on a fixed runner class. | test: CI schedule |
| TRG-T4-004 | A regression of more than 10% on a tracked metric against the checked-in baseline MUST fail the job unless waived. | test: bench job with synthetic regression fixture |
| TRG-T4-005 | Published performance targets MUST be ratified by the maintainers from the first measured baseline and recorded with the limits of the graph adapter and of brute-force vec0 scans. | review: docs page; owner approval |
| TRG-T4-006 | A docs site (recommended: VitePress) MUST be built in CI and contain quickstart, guides, migration guides and the generated API reference. | evidence: docs build artifact |
| TRG-T4-007 | The API reference MUST be generated by TypeDoc from the public entry point, alongside the api-extractor report from TRG-T2-031. | evidence: generated reference in docs build |
| TRG-T4-008 | The quickstart MUST be at most 25 lines and executed in CI. | test: docs example test |
| TRG-T4-009 | Every runnable example in docs and `demos/` MUST be type-checked and executed in CI. | test: examples job |
| TRG-T4-010 | A mental-health worked example MUST show: namespace per subject, `requireCitationExcerpt: true`, `idPolicy`, `crossNamespaceLinks: 'reject'`, SQLCipher profile, local embeddings via the adapter, erasure via `deleteNamespace`, `explain()` plus determinism for audit reproducibility, and logger configuration; data MUST be synthetic. | test: example suite; review: trust-boundary checklist |
| TRG-T4-011 | A legal worked example (matter-scoped namespaces, privilege-aware extension column filter, supersession of case-law positions) MUST meet the same checklist. | test: example suite; review: checklist |
| TRG-T4-012 | A medical worked example (medication and diagnosis timelines, trajectory mode, confidence thresholds) MUST meet the same checklist. | test: example suite; review: checklist |
| TRG-T4-013 | Wording of regulated-domain claims on the docs site and README MUST state what trageti does not do (no compliance certification, no clinical or legal judgement) and be approved by counsel. | legal: counsel sign-off |
| TRG-T4-014 | Demos MUST cover `selfCitation()`, vectorless BM25 production flow, a reranker stub, a custom `TokenCounter`, retrieval expansion and a schema extension; `contextOptionsFromQuery` MUST either propagate reranker fields or document that it does not (BL-08). | test: demo smoke tests |
| TRG-T4-015 | An adoption program MUST be live: public `ADOPTERS.md` (entries only with written consent), an issue template for production reports, a case-study template (configuration, scale, issues, outcome) and a feedback triage label scheme. | evidence: repository files and first triage record |
| TRG-T4-016 | Case studies required by the owner-approved adoption gate (§7) MUST be published, each reviewed for privacy (no customer identifiers without consent, no PHI). | evidence: published pages; review: privacy checklist |
| TRG-T4-017 | Governance MUST be in place: DCO enforcement on PRs, `CODEOWNERS`, a trademark policy for the name "trageti", and a support policy naming which versions receive security fixes. | review: files present and enforced |

**Exit gate.** All T4 IDs verified; benchmark baselines archived; docs site published; adoption-gate evidence per §7 collected; owner and counsel sign-off.

**Risks.**

| Ref | Risk | Mitigation |
|---|---|---|
| TRK-11 | 1M assertions exceeds the hosted-runner disk/time | Weekly job on a larger runner; if unavailable, publish a measured 1M result from a documented machine and gate 100k in CI. |
| TRK-12 | Brute-force vec0 latency at 1M misses expectations | Publish honestly (TRG-T4-005); quantization (T6) is the lever. |
| TRK-13 | Design partners do not materialize | §7 time-box and fallback. |

### T5. RC to 1.0.0 GA

**Objective.** Release candidates that downstream hosts consume, then GA with a complete evidence bundle.

**Entry.** T4 gate passed; §7 decision recorded.

**Deliverables.** `1.0.0-rc.N` series; final spec and matrix; migration guide; evidence bundle; GA release.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T5-001 | Changesets MUST exit the `alpha` pre mode and enter `rc`; RCs MUST publish under the `rc` dist-tag. | evidence: `.changeset/pre.json` history; `npm view` dist-tags |
| TRG-T5-002 | At least one downstream host MUST consume the latest RC and file a compatibility report (host-contract tests, erasure, backup/restore, SQLCipher) back to this repo. | evidence: host report archived with the RC |
| TRG-T5-003 | The evidence bundle MUST contain eight items: test and coverage reports, API report diff, SBOM and provenance, benchmark results, soak and chaos reports, review records (independent security review; spec-conformance audit), open-findings list with dispositions, sign-offs. | evidence: `releases/trageti/<version>/` |
| TRG-T5-004 | A CycloneDX SBOM MUST be generated and attached per release. | evidence: SBOM artifact |
| TRG-T5-005 | RC and GA packages MUST carry verified npm provenance. | evidence: `npm audit signatures` output |
| TRG-T5-006 | A chaos/soak run MUST execute at least 8 hours of mixed multi-process workload on the 100k dataset with periodic `SIGKILL` of writers and a disk-full injection, ending with clean `integrity_check`, `foreign_key_check`, unchanged golden-query results and zero untyped errors. | evidence: soak report; test: chaos suite |
| TRG-T5-007 | The final spec (`trageti-spec-v1.0.md`, consolidating rev2, addendum and amendment) and a verification matrix for 1.0 MUST be accepted and aligned with code, README, CHANGELOG and migration guide. | review: owner approval; matrix diff |
| TRG-T5-008 | A migration guide `_docs/migration-v0.4-to-v1.0.md` MUST list every break in §2.1 with before/after code. | review: guide checklist |
| TRG-T5-009 | Upgrade fixtures MUST cover databases from every shipped version, including one produced by the published `0.4.1-alpha.0`. | test: migration fixture suite |
| TRG-T5-010 | GA MUST publish under `latest`, change `publishConfig.tag` accordingly in the GA commit, and deprecate all `alpha`/`rc` versions with a pointer message. | evidence: `npm view trageti dist-tags` after GA |
| TRG-T5-011 | No P1 or P2 finding MAY be open at GA; every open P3 MUST have a disposition. | review: findings list |
| TRG-T5-012 | The adoption gate as decided in §7 MUST be met with evidence. | evidence: gate checklist with links |
| TRG-T5-013 | Release manager and owner MUST sign the GA gate. | review: sign-off record |

> **Open owner decision:** when release candidates start. A downstream host wants an RC earlier than T5 (before T4 exits). The owner decides whether to publish an RC or another prerelease earlier, and how that changes TRG-T5-001 and the adoption-gate clock in §7.

**Exit gate.** All T5 IDs verified; 1.0.0 GA published.

**Risks.** TRK-14: an RC finds a host-blocking defect late. Mitigation: at least two RCs, each followed by a downstream compatibility run; no GA within two weeks of the last behavioural change.

### T6. 1.x line

**Objective.** Ship additive capabilities after GA without breaking 1.0 contracts.

**Entry.** GA. Sources: `_docs/proposals/trageti-tag-graph-brief.md`, `_docs/proposals/trageti-multidimensional-retrieval-brief-draft-1.1.md`, `_docs/discussions/*`. The RRF scorer proposals are already implemented (`src/defaults/scoring/RRFScorer.ts`) and are not repeated.

| ID | Requirement | Verification |
|---|---|---|
| TRG-T6-001 | Each 1.x feature MUST start with an accepted spec amendment or ADR and ship additive-only in a minor release, opt-in, with deprecation policy unchanged. | review: amendment record per feature |
| TRG-T6-002 | New persisted structures (tag chains, tag graph, entities and relationships, spatial properties) MUST arrive as append-only `v004+` migrations with `trageti_` tables and upgrade fixtures. | test: migration fixtures |
| TRG-T6-003 | The tag-graph and multidimensional layers MUST be delivered one layer at a time in the brief's order (tag chains and cascade scoring, tag graph, entities and relationships, spatial, polish), each independently shippable. | review: per-layer release notes |
| TRG-T6-004 | Graph adapter scaling work (alternative adapter such as a closure table, bounded expansion) MUST be justified by T4 benchmark data and gated by the same 10% regression rule. | test: bench job |
| TRG-T6-005 | The deferred items in the amendment's Open Question table (async validators, quantized vectors, relevance filtering, citation-span verification, `TRGT_RETRIEVE_PARTIAL`, constrained extension builder) MUST each receive a keep/drop decision at the first 1.x planning review. | review: decision log |

**Exit.** Ongoing; reviewed at each minor release.

## 6. Verification and evidence mapping

| Area | Where satisfied |
|---|---|
| Code and test | INV-12; TRG-T1-015; existing lint, typecheck, coverage jobs |
| Persisted formats | TRG-T2-034, TRG-T5-009 |
| API report and contract | TRG-T2-029, TRG-T2-031 |
| Semver and deprecation | INV-11; TRG-T5-008 |
| Supply chain | TRG-T3-013..017, TRG-T5-004, -005, TRG-T2-032 |
| Privacy defaults | INV-09; TRG-T2-024..026, -030 |
| Security review | Security-sensitive changes (key-pragma rejection, adapter network guard, lock/transaction changes, erasure) need a security review record in the evidence bundle |
| Documentation | TRG-T4-006..009, TRG-T5-007 |
| Performance and reliability | TRG-T4-003, -004, TRG-T5-006 |

## 7. 1.0 adoption gate (owner decision D-04: Option B with C backstop)

Rev2 requires: "Three independent consumers have reported production use of v0.3.x without filing P1 regressions for two consecutive minor versions" (`rev2` "1.0 Stabilization Criteria"). Facts against that bar on 2026-12-07: one alpha version is on npm; the only planned consumer is a downstream host that the maintainers also own (so not "independent"). As written, the criterion cannot be met before GA with the consumers that exist today.

| Option | Definition | For | Against |
|---|---|---|---|
| A. Keep | 3 independent production consumers across 2 consecutive minors | Strongest signal | GA has no date; depends on consumers that do not yet exist; incentive to relabel consumers |
| B. Revise (recommended) | 1 early-production consumer (may be maintainer-owned) plus 2 external design-partner or OSS integrations, each running at least two consecutive RCs over at least 8 weeks, with a published case study (TRG-T4-016) and no open P1 regressions | Achievable; evidence is public and checkable; keeps independence requirement for 2 of 3 | Weaker than 3 production users; depends on recruiting partners |
| C. Time-boxed beta | GA after a fixed 12-week RC window with zero P1s and full evidence bundle; consumer evidence becomes a post-GA metric | Unblocks GA | Contradicts rev2 as written; stable API with unproven adoption |

**Decided 2026-12-08 (D-04): B, with C as the backstop.** If fewer than two external integrations exist 12 weeks after T4 exit, the owner chooses between extending the RC window and shipping under C with the adoption status stated in the release notes. Choosing B or C requires CH-11, applied through the amendment draft (item A-19).

## 8. Owner decisions (recorded 2026-12-08)

This table is the trageti record of these decisions.

| Ref | Decision | Outcome |
|---|---|---|
| D-01 | Score contract after rerank (CH-01, CH-02) | Accepted: R-01 option A |
| D-02 | Tenant/ID policy (R-02) | Accepted |
| D-03 | Multi-process model (R-03): WAL + `BEGIN IMMEDIATE` | Accepted |
| D-04 | 1.0 adoption gate (§7) | Accepted: Option B, Option C backstop. Applied through A-19. Case-study consent wording needs legal review (TRG-T4-013, -016). |
| D-05 | Node floor `>=22` | Accepted |
| D-06 | Packaging (R-04): companion packages and workspace conversion | Accepted |
| D-07 | CH-08 reversal (extension values in core writers) | Accepted |
| D-08 | Agent-doc pointer | Accepted with changes. Rather than re-pointing at rev2, `CLAUDE.md` and `AGENTS.md` were adapted from the maintainers' agent-guidance templates and stay version-agnostic. They defer to `_docs/specs/README.md` (TRG-T0-004). |

## 9. Downstream host compatibility

Generic needs of a host that embeds trageti in its own encrypted database. Downstream consumer requirements are tracked privately by their owners and may reference the rows below; this plan does not define them.

| Host need | trageti provision | Requirement |
|---|---|---|
| Handle opened and keyed by host; trageti never keys | `new TragetiStore(db, ...)` and `create({database: handle})` already accept a host handle; `prepareDatabase` runs WAL, busy timeout, FK on and loads sqlite-vec | TRG-T2-018..022 |
| Driver is SQLCipher-capable | Lazy `better-sqlite3` load or npm alias | TRG-T2-019 |
| One namespace per data subject; erasure via `deleteNamespace` | `deleteNamespace` plus extension cascade; residue and hygiene tests; backups predating erasure stay the host's responsibility | TRG-T2-009, -035, -036 |
| Host-defined approvals extension table with a `namespaceColumn` | Existing `TableExtension.referencesNamespace`/`namespaceColumn`; approval gating at retrieval | TRG-T2-012 |
| Schema versions tracked separately; backup manifest records both | `trageti_schema_version`, no `user_version` use | TRG-T2-023, TRG-T2-034 |
| Local embeddings via a loopback OpenAI-compatible server, optionally on allow-listed LAN hosts | OpenAI-compatible adapter, loopback default, explicit `allowedHosts` | TRG-T2-024..027 |
| Hybrid retrieval, snapshot and trajectory, `requireCitationExcerpt` | Existing; determinism preserved | INV-05, INV-07 |
| No sensitive content in logs or error messages | Log canary; identifier-class namespace fields (hosts should use opaque identifiers as namespaces) | TRG-T2-030 |
| Multi-process writes on one host and tenant/ID policy | Immediate transactions, typed busy, multi-process suite, `idPolicy`, `crossNamespaceLinks` | TRG-T2-007, -008, -013..017 |
| Bundled Node sidecar (Electron or Tauri) | `sqliteVecPath`; sidecar guide and smoke | TRG-T3-011, -012 |
| trageti stays independent and MIT | Dependency guard and licence job | TRG-T2-032 |
| Pinning to an RC then GA | `rc` dist-tag, compatibility report | TRG-T5-001, -002 |

## 10. Risk summary

| Ref | Risk | Phase | Likelihood | Impact | Owner |
|---|---|---|---|---|---|
| TRK-01 | Addendum approval delayed | T0 | Medium | Low | trageti maintainers |
| TRK-02 | CH-03 rejects previously accepted imports | T1 | Medium | Medium | trageti maintainers |
| TRK-03 | SQLCipher driver cannot load sqlite-vec or FTS5 | T2 | Medium | High | trageti maintainers with downstream hosts |
| TRK-04 | Immediate-transaction contention | T2 | Low | Medium | trageti maintainers |
| TRK-05 | Filter design creep | T2 | Medium | Medium | trageti maintainers |
| TRK-06 | Companion packages slow adoption | T2 | Low | Low | trageti maintainers |
| TRK-07 | sqlite-vec pre-1.0 churn | T3 | Medium | High | trageti maintainers |
| TRK-08 | No musl/arm64 sqlite-vec artifact | T3 | Medium | Medium | trageti maintainers |
| TRK-09 | Node 20 end-of-life (closed by D-05) | T3 | n/a | n/a | owner |
| TRK-10 | Windows WAL file handling | T3 | Medium | Low | trageti maintainers |
| TRK-11 | 1M benchmark resources | T4 | Medium | Low | trageti maintainers |
| TRK-12 | Brute-force vector latency at scale | T4 | Medium | Medium | trageti maintainers |
| TRK-13 | No design partners | T4/T5 | Medium | High | owner |
| TRK-14 | Late host-blocking RC defect | T5 | Low | High | release manager |

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1.0 | 2026-12-07 | Initial draft: invariants, baseline with evidence-checked findings, phases T0–T6 with requirements TRG-T0-001..007, TRG-T1-001..016, TRG-T2-001..034, TRG-T3-001..017, TRG-T4-001..017, TRG-T5-001..013, TRG-T6-001..005; adoption gate options; owner decisions D-01..D-08. |
| 0.2.0 | 2026-12-08 | Recorded owner decisions D-01 to D-08 (§7, §8). TRG-T0-004 and TRG-T0-007 now target the version-agnostic specs index. |
| 0.3.0 | 2026-12-11 | Review fixes. Node floor `>=22` applied throughout (CH-10, TRG-T3-003, -004, TRG-T2-005); TRK-09 closed by D-05. Downstream program references replaced by neutral wording; §6 and §9 made generic; §8 is the trageti decision record. Added TRG-T2-035 (erasure hygiene) and TRG-T2-036 (no silent skip of extension tables); TRG-T2-009, -022 and -030 extended. Open owner decisions marked inline in T2 and T5. T2 entry names D-01..D-07. Stale statements about agent docs and spec drift corrected. |
