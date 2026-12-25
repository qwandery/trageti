---
'trageti': minor
---

**The default ranking changed.** `RRFScorer` now applies recency as a boost on relevance (`recencyMode: 'position-boost'`, `recencyBoost: 0.25`) instead of fusing it as a third ranked list. A result's score no longer depends on which other candidates were fetched, so results are the same at every candidate pool size, and recent but weakly relevant assertions no longer displace relevant ones. The same query can return a different order than before, and `score` values differ.

To keep the earlier ordering, pass `scorer: new RRFScorer({ recencyMode: 'position-rank' })`. `'anchor-boost'` is the boost equivalent of `'anchor-distance'`.
