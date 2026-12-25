---
id: TRG-SPECS-INDEX
title: trageti Specification Index
status: accepted
owner: trageti maintainers
version: 1.0.1
last-reviewed: 2026-12-11
supersedes: []
---

# trageti specification index

This file is the **only** place that names the active trageti contract. Agent guidance (`AGENTS.md`, `CLAUDE.md`) and contributor docs refer here rather than to a versioned filename. When a spec version or amendment is accepted, update this file in the same change. Nothing else needs to change.

## Active contract

| Role                | Document                                                                 | Notes                                                                                                            |
| ------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Active contract     | [`trageti-spec-v0.3-rev2.md`](trageti-spec-v0.3-rev2.md)                 | Authoritative for behaviour, public API, schema, error codes and log codes.                                      |
| Verification matrix | [`trageti-spec-v0.3-verification.md`](trageti-spec-v0.3-verification.md) | Maps invariants to implementation and tests. It is stale against the 0.4.x line until the refresh in TRG-T0-002. |
| Migration guide     | [`../migration-v0.2-to-v0.3.md`](../migration-v0.2-to-v0.3.md)           | Consumer migration guidance.                                                                                     |

**Precedence.** An accepted addendum or amendment overrides the active contract wherever the two conflict. The active contract in turn overrides superseded versions.

## Drafts awaiting acceptance

Drafts are **not** contract. When a draft is accepted, move its row to "Active contract" and record the acceptance in its change log.

| Document                                                                       | Scope                                      | Status                          |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------- |
| [`trageti-spec-v0.4-addendum-draft.md`](trageti-spec-v0.4-addendum-draft.md)   | Folds the 0.4.x surfaces into the contract | draft; acceptance is TRG-T0-001 |
| [`trageti-spec-v1.0-amendment-draft.md`](trageti-spec-v1.0-amendment-draft.md) | 1.0 changes A-01 to A-20                   | draft                           |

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
