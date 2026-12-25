---
id: TRG-SPECS-INDEX
title: trageti Specification Index
status: accepted
owner: trageti maintainers
version: 1.1.0
last-reviewed: 2026-12-25
supersedes: []
---

# trageti specification index

This file is the **only** place that names the active trageti contract. Agent guidance (`AGENTS.md`, `CLAUDE.md`) and contributor docs refer here rather than to a versioned filename. When a spec version or amendment is accepted, update this file in the same change. Nothing else needs to change.

## Active contract

| Role                                                  | Document                                                                 | Notes                                                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active contract                                       | [`trageti-spec-v0.3-rev2.md`](trageti-spec-v0.3-rev2.md)                 | Authoritative for behaviour, public API, schema, error codes and log codes.                                                                                       |
| Addendum (accepted 2026-12-25)                        | [`trageti-spec-v0.4-addendum.md`](trageti-spec-v0.4-addendum.md)         | Documents the 0.4.x behaviour that rev2 does not describe. Overrides rev2 on conflict.                                                                            |
| 1.0 amendment (accepted 2026-12-25, applied as built) | [`trageti-spec-v1.0-amendment.md`](trageti-spec-v1.0-amendment.md)       | Items A-01 to A-20. An item is contract once its §11 status is "Implemented". Overrides the addendum and rev2 on conflict.                                        |
| Verification matrix                                   | [`trageti-spec-v0.3-verification.md`](trageti-spec-v0.3-verification.md) | Maps invariants and every error code, log code and metric name to implementation and tests. Kept complete by `test/unit/contract-docs.test.ts`.                   |
| Migration guide                                       | [`../migration-to-1.0.md`](../migration-to-1.0.md)                       | Every change on the 1.0 track that can require a change in consumer code. The older [`../migration-v0.2-to-v0.3.md`](../migration-v0.2-to-v0.3.md) is historical. |

**Precedence.** Implemented amendment items, then the addendum, then rev2, then superseded versions.

## Drafts awaiting acceptance

None. A single consolidated spec text is produced for the first release candidate (phase T5).

## Historical (do not implement from these)

| Document                                                             | Status                  |
| -------------------------------------------------------------------- | ----------------------- |
| [`trageti-spec-v0.3.md`](trageti-spec-v0.3.md)                       | Superseded by v0.3 rev2 |
| [`trageti-spec-v0.2.md`](trageti-spec-v0.2.md)                       | Superseded              |
| [`trageti-spec-v0.1-DEPRECATED.md`](trageti-spec-v0.1-DEPRECATED.md) | Superseded              |

## Other specifications

| Document                                                   | Scope                                        |
| ---------------------------------------------------------- | -------------------------------------------- |
| [`trageti-demos-spec-v0.1.md`](trageti-demos-spec-v0.1.md) | Demo applications (not the library contract) |

## Change log

| Version | Date       | Change                                                                                                                |
| ------- | ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 1.0.0   | 2026-12-08 | Created as the single source naming the active contract (owner decision D-08: agent guidance stays version-agnostic). |
| 1.0.1   | 2026-12-11 | Amendment draft row now lists A-01 to A-20. Decision reference uses the trageti ID D-08.                              |
| 1.1.0   | 2026-12-25 | The 0.4 addendum and the 1.0 amendment are accepted and listed in the active contract.                                |
