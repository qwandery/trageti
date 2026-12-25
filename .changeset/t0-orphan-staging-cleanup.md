---
'trageti': patch
---

Startup cleanup of orphaned reindex staging tables no longer treats vec0 shadow tables as orphans. One leftover staging table now produces one `TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED` warning instead of five.
