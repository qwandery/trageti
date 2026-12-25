---
'trageti': patch
---

Filter retrieval on host-declared schema, before ranking.

- `RetrievalQuery.where`: equality, `in` (at most 500 values) and numeric range predicates on declared assertion extension columns. Applied with the temporal filter in both the vector and keyword branches, reflected in `meta.matchedCount`, reported by `explain()`.
- `RetrievalQuery.existsIn`: keep only assertions that have a matching row in a declared extension table (new `TableExtension.assertionIdColumn`). This lets a host gate retrieval on its own table, such as approvals, so that `limit` is filled from gated assertions.
- `NewAssertionInput.extensions`: values for declared assertion extension columns, written in the same transaction as the assertion. `NormalizedNewAssertion` now carries `extensions` (an empty object when none were supplied), so custom validators receive them and hand-built `NormalizedNewAssertion` objects must add the field.
- `assembleContext` accepts and forwards `where` and `existsIn`.
- Undeclared columns or tables, unknown operators and unsupported values throw `RETRIEVAL_INVALID_FILTER`. Values are always bound parameters and never appear in error messages.
- A database constraint failure on an assertion write that is not a duplicate ID is no longer reported as "already exists".
