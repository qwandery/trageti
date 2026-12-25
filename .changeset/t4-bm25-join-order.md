---
'trageti': patch
---

Keyword (BM25) retrieval no longer scans every assertion in the namespace. The candidate query now always starts from the full-text index, so its cost follows the number of matching rows instead of the namespace size. On a 10,000-assertion namespace a keyword query dropped from about 150 ms to about 2 ms. Results are unchanged.
