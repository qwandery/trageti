# trageti: repository guidelines

Guidance for AI agents working in this repository. `CLAUDE.md` imports this file (`@AGENTS.md`); this file is the canonical source. Nested `AGENTS.md` files supplement this one and cannot weaken it. Put detailed documentation under `_docs/`.

`trageti` is a TypeScript library for temporally-aware retrieval-augmented generation over SQLite. It stores episodic assertions with explicit validity windows. It retrieves them by temporal position alongside semantic (vector) and full-text (BM25) similarity. The core library is the npm package at the repository root, published under the MIT licence. Its entry point is `src/index.ts` and its public facade is `TragetiStore` (`src/store/TragetiStore.ts`). First-party companion packages, such as embedding adapters, live under `packages/` as npm workspaces (`_docs/adr/0001-embedding-adapter-packaging.md`). The core never imports them, and they never import the core at runtime.

## Sources of truth

- **The active specification is the source of truth.** [`_docs/specs/README.md`](_docs/specs/README.md) names the active contract, its precedence rule and its verification matrix. Read that index first. Do not rely on a spec filename remembered from elsewhere, including this file. Do not diverge from the active contract unless an explicit spec amendment is part of the task.
- **A contract change keeps everything aligned in the same change:**
  - code and exported types
  - tests
  - `README.md`
  - the migration guide
  - `CHANGELOG.md` and changesets
  - the verification matrix named in the specs index
- **The verification matrix** maps every invariant to its implementation and test. Update it whenever you change a verified surface.
- **`_docs/plans/`** holds the current roadmap. Review it before starting a task, and do not change its scope unless asked. Plan rules:
  - **Every plan includes an "Invariants to Preserve" section** before any phase or task breakdown. List only invariants relevant to the task: public API contracts, schema and data integrity, migration safety, error and log code contracts, spec decisions, backward compatibility and verification requirements. For each one, state how the implementation or verification preserves it. If an invariant is intentionally changed, say so explicitly and name the affected docs, tests and compatibility surfaces.
  - **Never overwrite an existing plan blind.** Read it first and summarise its contents, decisions, assumptions and open risks. If replacing it is still right, state what is preserved, changed and discarded.
- **`README.md` and `_docs/`** must stay accurate. Update them in the same change that alters behaviour. Document what is true now, not what was intended.
- **Decision records.** trageti decisions are recorded in the roadmap (`_docs/plans/`) and the spec drafts (`_docs/specs/`). Everything a contributor needs is in this repository.

## Project structure

| Path                                                               | Contents                                                                                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/`                                                             | Library source: `TragetiStore`, retrieval engine, schema migrations (`src/db/migrations/`), errors (`src/errors/`), logger (`src/internal/logger.ts`)                          |
| `test/`                                                            | `unit/`, `integration/` (real `better-sqlite3` and `sqlite-vec`) and `e2e/`                                                                                                    |
| `packages/`                                                        | Companion packages (npm workspaces), each with its own build, tests and coverage gate. `packages/trageti-embed-openai-compatible/` is the OpenAI-compatible embedding adapter. |
| `demos/`                                                           | Demo applications (see the demos spec)                                                                                                                                         |
| `_docs/specs/`                                                     | Specifications; the index is `README.md`                                                                                                                                       |
| `_docs/plans/`, `_docs/reviews/`, `_docs/proposals/`, `_docs/dev/` | Roadmap, code reviews, proposals, engineer guide                                                                                                                               |
| `.changeset/`                                                      | Changesets release management                                                                                                                                                  |

- **Adapt, do not duplicate.** Search the repository before adding a system, service or persistence path. Extend the existing seam so that each role has one authoritative implementation.
- **Follow the patterns already present**: naming, layering, error handling and test style.

## Contracts

- **Error and log codes.** Stable `ErrorCode` values live in `src/errors/`. `TRGT_`-prefixed log codes live in `src/internal/logger.ts`. Both are public contract: never rename or repurpose an existing code; add a new one instead. Error messages never embed content (IDs, namespaces and types only). Namespaces may be personal identifiers (for example a patient or client ID), so treat them as identifier-class in error messages exactly as in log fields: add one only where the code's existing contract already carries it.
- **Migrations.** Migrations live in `src/db/migrations/v00N_*.ts` and are applied by `runner.ts`. Once shipped, a migration is append-only and idempotent. Live tables use the `trageti_` prefix. Legacy `trl_` names survive only in historical docs, fixtures and demo material.
- **Coverage gate.** Thresholds are 95% for lines, functions and statements, and 85% for branches (`vitest.config.ts`). Keep it green.

## Commands

- Install: `npm install`
- Build: `npm run build` (tsup)
- Lint / format: `npm run lint`, `npm run format:check` (`npm run format` to write)
- Typecheck: `npm run typecheck` (library, tests and demos)
- Tests: `npm test`; unit `npm run test:unit`; integration `npm run test:integration`; e2e `npm run test:e2e`; one file `npx vitest run path/to/file.test.ts`
- Coverage: `npm run test:coverage`
- Companion packages: `npm run packages:verify` (build, typecheck, lint and coverage for every workspace). One step: `npm run packages:test` and the like. One package: `npm run <script> -w packages/<name>`.
- Release metadata: `npm run check:release`
- Full gate (as run by `prepublishOnly`): `npm run check:release && npm run lint && npm run typecheck && npm run test:coverage && npm run build && npm run test:e2e && npm run packages:verify`

## Engineering standards

- Adhere to professional-grade, production-quality patterns, principles and best practices at all times. This is not a prototype.
- Keep solutions simple, explicit and debuggable:
  - Prefer clear code over clever abstractions, and keep hidden magic to a minimum.
  - Build incrementally.
  - Use assertions and invariants to catch impossible states; the `INTERNAL_INVARIANT` error code exists for this.
  - Optimise only after correctness is established.
- Use TypeScript strict mode. No `any` or untyped escape without a stated reason. Handle errors explicitly; never swallow them.
- Validate input at boundaries. Apply least privilege and secure defaults.
- Never commit secrets, tokens, keys, credentials, or personal or client data. Tests use synthetic data. Never put sensitive data in logs.
- Do not add dependencies casually. Justify each one, declare it with a caret range as `package.json` does (the committed `package-lock.json` records exact versions), and check its licence for MIT compatibility.

## Testing

- Supply meaningful unit, regression and integration tests with every behaviour change. Add a regression test for every bug fix.
- Keep tests relevant: update or remove tests that no longer reflect behaviour. Never weaken assertions, thresholds or tolerances to get green.
- Prefer exercising the real database over mocking it. A suite that silently skips when its dependencies are missing is worse than none; fail loudly instead.
- When an error is opaque, find the real cause before changing code. Do not guess.

## Verification

- Before committing any stable change, run the relevant checks: lint, typecheck, tests and build.
- **Keep verification scoped to what the change could have affected.** Documentation-only changes need only documentation and diff checks.
- **Run the full gate only after a significant planned effort or a major milestone**, or when claiming release readiness.
- Report plainly which checks ran and which did not. Never describe an unrun check as passing.

## Git

- **Commit regularly.** Commit after each meaningful, working edit, not in one large batch. Every change an agent makes must be committed before the task is complete. Never leave created or modified files untracked or unstaged.
- Write descriptive, scoped commit subjects that match the existing style. The style is `<release line> <phase or remediation id>: <summary>`; examples are `v0.3 remediation RN: <summary>` and `v1.0 planning: <summary>`. Follow the subject with a body explaining what changed, why, the compatibility impact, and how it was verified.
- Keep commits focused. Stage explicit paths; do not `git add -A`. Preserve unrelated working-tree changes. Never use `git stash`, and never use destructive commands (`reset --hard`, `checkout --`, `clean`) to clear changes.
- **Do not open pull requests.** PR creation is left to the maintainer. Do not publish, change dist-tags or modify other remote state unless asked.
- See `CONTRIBUTING.md` for branching, changesets and release details.

## Agent operating rules

- **Never run more than one subagent at a time** unless the user explicitly requests it.
- **Clean up when work is done.** Commit first. Then delete the scratch files, temporary databases, logs and build outputs you created.
- Reuse existing installs and builds instead of making new copies.
- Be token-efficient: read only the parts of files you need, and keep tool output narrow.
- Other agents or sessions may be working in this repository. Check `git status` before editing, and do not touch work you did not start.
