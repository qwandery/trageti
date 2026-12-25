---
'trageti': minor
---

`RRFScorer` gains two recency modes whose results do not depend on the candidate pool size: `recencyMode: 'position-boost'` and `'anchor-boost'`, with a `recencyBoost` option (default 0.25). Recency multiplies relevance instead of being fused as a third ranked list, so it reorders relevant assertions without promoting irrelevant ones. The default mode is unchanged.
