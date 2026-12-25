---
'trageti': patch
---

The public API is now recorded in a checked-in API report (`etc/trageti.api.md`) and every exported symbol carries a release tag. Three types that appear in public signatures but could not be imported are now exported: `IndexBatchSkipped`, `IndexingStateOptions` and `SkippedEntry`.
