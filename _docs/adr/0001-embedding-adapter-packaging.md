---
id: TRG-ADR-0001
title: Embedding adapters ship as companion packages in an npm workspace
status: accepted
owner: trageti maintainers
version: 1.0.0
last-reviewed: 2026-12-25
supersedes: []
---

# ADR-0001: Embedding adapters ship as companion packages in an npm workspace

## Context

The active contract leaves one question open: where first-party embedding adapters live. Hosts need a maintained way to connect an `EmbeddingProvider` to a local model server, and the first one targets the OpenAI-compatible `POST /v1/embeddings` format.

Three properties of the core package must not change:

- It performs no network I/O.
- It declares `sideEffects: false`.
- Its only peer dependencies are the SQLite driver and `sqlite-vec`.

## Options

| Option | Description                                                       | For                                                                                                          | Against                                                                                                                                        |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A      | Subpath export of core, such as `trageti/embed/openai-compatible` | One package to install and version                                                                           | Puts networking code and its audit surface inside every core install. An adapter fix forces a core release. The subpath becomes core contract. |
| B      | Companion packages in this repository, in an npm workspace        | Core stays network-free. Each adapter versions on its own schedule. A consumer audits only what it installs. | A second package to publish and version. The repository becomes a workspace.                                                                   |
| C      | Companion packages in separate repositories                       | Full isolation                                                                                               | Contract changes need coordinated releases across repositories, and the interface tests run apart from the interface.                          |

## Decision

**Option B**, approved by the owner as decision D-06 (roadmap §8, recommendation R-04).

- The core package stays at the repository root. Its source, tests and build are unchanged.
- Companion packages live under `packages/<name>/` and are npm workspaces of the root package. There is one root `package-lock.json`.
- Each companion package has its own build, lint, typecheck and test configuration and its own coverage thresholds. The root scripts `packages:build`, `packages:typecheck`, `packages:lint`, `packages:test` and `packages:verify` run them. CI and `prepublishOnly` call `packages:verify`.
- A companion package must not import the core at runtime. It declares the structural types it needs, and lists `trageti` as an optional peer dependency.
- Changesets versions and publishes every package. Packages are versioned independently (the `fixed` and `linked` lists stay empty).
- Adapter import paths are outside the core contract. The core contract covers only the `EmbeddingProvider` interface.

The first companion package is `trageti-embed-openai-compatible` (roadmap TRG-T2-024 to TRG-T2-027).

## Consequences

- The root `vitest` run excludes `packages/**`. The core coverage gate measures the core only.
- A companion package may require a newer Node version than the core does. `trageti-embed-openai-compatible` requires Node 22, so CI runs `packages:verify` on Node 22 only, until the core floor rises to 22 (roadmap TRG-T3-003).
- Merging a release to the publishing branch now publishes each package that has a pending changeset. A new package's first publish is therefore a release decision for the maintainers, visible in the Changesets release pull request.
- A helper package for SQLCipher is not created. The SQLCipher profile is a document, a test helper and a CI job (amendment item A-15).

## Change log

| Version | Date       | Change                                                                           |
| ------- | ---------- | -------------------------------------------------------------------------------- |
| 1.0.0   | 2026-12-25 | Accepted (owner decision D-06). Workspace conversion applied in the same change. |
