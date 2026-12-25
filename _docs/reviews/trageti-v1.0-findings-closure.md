---
id: TRG-REV-CLOSURE
title: trageti 1.0 Findings Closure Record
status: draft
owner: trageti maintainers
version: 0.1.0
last-reviewed: 2026-12-25
supersedes: []
---

# trageti 1.0 findings closure record

This record lists every baseline finding (BL-01 to BL-17, roadmap §3) with its disposition and evidence (roadmap TRG-T1-016). It also records the T0 and T1 requirement status and the registry state required by TRG-T0-006.

Commits are on branch `claude/delve-trageti-cairn-roadmap-a9rnou`.

## 1. Baseline findings

| Finding | Summary                                                  | Disposition                                 | Evidence                                                                                                                                                                                                                                                                         |
| ------- | -------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BL-01   | P1: link temporal consistency                            | **Closed**                                  | Commit `67a03ec`. Write rule in `src/store/TragetiStore.ts` `validateLinkReferences`; origin check in `src/defaults/graph/CTEGraphAdapter.ts`. Tests: `test/integration/graph-traversal.test.ts` ("link temporal consistency"), `test/integration/write-episode-bundle.test.ts`. |
| BL-02   | P1: `advanced.closeAssertion()` bypasses namespace locks | **Closed**                                  | Commit `67a03ec`. `closeAssertionInternal` calls `requireNamespaceUnlocked`. Tests: `test/integration/reindex-options.test.ts` ("namespace operation lock").                                                                                                                     |
| BL-03   | P1: reranked order not reflected in `score`              | **Closed**                                  | Commit `cdbb710`. Owner decision D-01, option A. Tests: `test/integration/rerank-score-contract.test.ts`. The remaining T2 items for this finding (TRG-T2-001 to -004) were implemented in the same change.                                                                      |
| BL-04   | P2: `explain()` vector-readiness parity                  | **Closed**                                  | Commit `cdbb710`. Shared `vectorRoutingBlocker`. Tests: `test/integration/explain-retrieve-parity.test.ts` (4 blockers × 3 strategies, plus the caller-embedding path).                                                                                                          |
| BL-05   | P2: stale lockfile version                               | **Closed**                                  | Commit `1fc4d76`. `scripts/check-release-metadata.mjs` in CI and `prepublishOnly`. Tests: `test/unit/check-release-metadata.test.ts`.                                                                                                                                            |
| BL-06   | P2: IDs are database-global but undocumented             | **Closed for T1**                           | Commit `cdbb710`. README "Choosing IDs". Tests: `test/integration/id-scope.test.ts`. The opt-in `idPolicy` is T2 (TRG-T2-007).                                                                                                                                                   |
| BL-07   | P3: comment and README drift                             | **Closed**                                  | Commit `cdbb710`. `retrieve.ts` comments, README `matchedCount` and reserved-word text, `rerankCandidateLimit` doc comment.                                                                                                                                                      |
| BL-08   | P3: demos lack 0.4.2 surfaces                            | Open                                        | Scheduled for T4 (TRG-T4-014).                                                                                                                                                                                                                                                   |
| BL-09   | P3: spec still names `0.4.0-rev.0`                       | **Partly closed**                           | Commit `0b97bc6`: verification matrix refreshed to `0.4.2-alpha.0`. The rev2 header changes only when the owner accepts the 0.4 addendum (TRG-T0-001).                                                                                                                           |
| BL-10   | Prerelease on the `latest` dist-tag                      | Open: needs an owner action on the registry | See §3.                                                                                                                                                                                                                                                                          |
| BL-11   | Hybrid recall bounded to the vector set                  | Closed before this record                   | Stale code comments fixed under BL-07.                                                                                                                                                                                                                                           |
| BL-12   | Cross-process races                                      | Open                                        | T2 (TRG-T2-013 to -017).                                                                                                                                                                                                                                                         |
| BL-13   | `prepareDatabase` accepts `key`/`rekey` pragmas          | Open                                        | T2 (TRG-T2-020).                                                                                                                                                                                                                                                                 |
| BL-14   | No provenance from the publish workflow                  | Open                                        | T3 (TRG-T3-016).                                                                                                                                                                                                                                                                 |
| BL-15   | Static `better-sqlite3` import                           | Open                                        | T2 (TRG-T2-019).                                                                                                                                                                                                                                                                 |
| BL-16   | Unbounded `sqlite-vec` peer range                        | Open                                        | T3 (TRG-T3-008).                                                                                                                                                                                                                                                                 |
| BL-17   | 24-hour stale-lock window                                | Open                                        | T2 (TRG-T2-017).                                                                                                                                                                                                                                                                 |

### Found while closing

| Finding                                                                                                                                                                               | Disposition | Evidence                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup cleanup of orphaned staging tables also matched vec0 shadow tables. One orphan produced five `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` warnings and four redundant drops. | **Closed**  | Commit `0b97bc6`. `EmbeddingRepository.listOrphanStagingTables` returns virtual tables only. Test: `test/integration/contract-log-codes.test.ts`. |
| Eighteen contract surfaces had no test reference: eleven log codes, `SUPERSESSION_DEPTH_EXCEEDED` and all six metric names. The roadmap expected two.                                 | **Closed**  | Commit `0b97bc6`. `test/integration/contract-log-codes.test.ts`; `test/unit/contract-docs.test.ts` keeps the matrix complete.                     |
| `npm run format:check` (a CI step) fails on files that predate this work.                                                                                                             | **Closed**  | The formatting commit that follows this record.                                                                                                   |
| CI still runs Node 18 and 20. The owner decided on a `>=22` floor (D-05).                                                                                                             | Open        | T3 (TRG-T3-003, -004).                                                                                                                            |

## 2. Requirement status

| Status                                             | Requirement        | Evidence                                                                                                                                                                                                                     |
| -------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting for the owner**                          | TRG-T0-001         | The 0.4 addendum draft needs an explicit acceptance before it is promoted and the specs index is updated.                                                                                                                    |
| Done                                               | TRG-T0-002         | Commit `0b97bc6`; matrix section "Contract surfaces".                                                                                                                                                                        |
| Done                                               | TRG-T0-003         | `test/unit/contract-docs.test.ts`.                                                                                                                                                                                           |
| Done                                               | TRG-T0-004         | Applied 2026-12-08 (D-08).                                                                                                                                                                                                   |
| Waiting on TRG-T0-001                              | TRG-T0-005         | The precedence rule is already stated in the specs index.                                                                                                                                                                    |
| Evidence recorded; disposition waits for the owner | TRG-T0-006         | §3.                                                                                                                                                                                                                          |
| Done                                               | TRG-T0-007         | Commit `0b97bc6`; `_docs/dev/README.md`.                                                                                                                                                                                     |
| Done                                               | TRG-T1-001 to -005 | Commit `67a03ec`.                                                                                                                                                                                                            |
| Text drafted; applies with the amendment           | TRG-T1-006         | Amendment item A-02 holds the adapter-contract text. The cross-namespace continuation tests still pass.                                                                                                                      |
| Done                                               | TRG-T1-007, -008   | Commit `67a03ec`.                                                                                                                                                                                                            |
| Done                                               | TRG-T1-009, -010   | Commit `cdbb710`.                                                                                                                                                                                                            |
| Done                                               | TRG-T1-011, -012   | Commit `1fc4d76`.                                                                                                                                                                                                            |
| Done                                               | TRG-T1-013, -014   | Commit `cdbb710`.                                                                                                                                                                                                            |
| Done                                               | TRG-T1-015         | Each fix has a regression test. The link, lock and origin tests were run against the previous source and failed there (9 of 9). Coverage: 96.02 statements, 88.43 branches, 98.69 functions, 96.02 lines (gate 95/85/95/95). |
| Done                                               | TRG-T1-016         | This record.                                                                                                                                                                                                                 |

## 3. Registry state (TRG-T0-006)

Recorded on 2026-12-25 with `npm view trageti dist-tags versions --json`:

```json
{
  "dist-tags": { "alpha": "0.4.1-alpha.0", "latest": "0.4.1-alpha.0" },
  "versions": ["0.4.1-alpha.0"]
}
```

`npm view trageti dist.attestations` returned nothing, so the published version has no provenance attestation (BL-14).

**Disposition of BL-10: open.** The only published version is a prerelease, and npm points `latest` at it because no stable version exists. The options are:

1. Leave `latest` as it is until GA and keep a prerelease notice at the top of the README.
2. Deprecate `0.4.1-alpha.0` with a message that points to the `alpha` tag.

Either one changes the public registry or the public README, so the owner decides. `scripts/check-release-metadata.mjs` now prevents a new prerelease from being published without its dist-tag.

## Change log

| Version | Date       | Change                                 |
| ------- | ---------- | -------------------------------------- |
| 0.1.0   | 2026-12-25 | Initial record after phases T0 and T1. |
