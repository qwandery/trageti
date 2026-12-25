---
'trageti': patch
---

Close the open P1 findings on link temporal consistency and `closeAssertion` locking.

- `writeLink` and `writeEpisodeBundle` now reject a link whose `validFrom` is earlier than the later of its two endpoints' `validFrom` (`VALIDATION_ERROR`; the message names both endpoint values). Stored links are never rewritten.
- Graph traversal (`getConnected`, `findPath`, retrieval link expansion) no longer starts from an origin assertion that is still in the future at the temporal anchor or, unless `includeSuperseded` is set, has already expired. This also prunes links stored before the write rule existed.
- `advanced.closeAssertion()` now honours namespace operation locks and throws `NAMESPACE_OPERATION_LOCKED` while a reindex or other namespace operation is in flight.
