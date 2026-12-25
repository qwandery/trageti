# Benchmarks

A seeded, deterministic benchmark for trageti. It measures the built package (`dist/`).

```bash
npm run bench -- --size 10k                 # print results as JSON
npm run bench -- --size 100k --out out.json # write them to a file
npm run bench:check                         # run 10k and compare with the baseline
```

Options: `--size 1k|10k|100k|1m`, `--dimension` (default 384), `--queries` (default 50), `--pool` (the `candidatePoolSize` for the measured queries; default is the library's `limit × 3`), `--scorer default|rank`, `--boost`, `--skip-oracle`, `--out`, `--keep-db`.

## The dataset

`bench/lib/dataset.mjs` generates episodes of 20 assertions, each with a citation and a vector. Vectors cluster around 64 topics. Every fifth slot of an episode supersedes the same slot of the previous episode, so those slots form supersession chains. A chain restarts every 50 episodes, because trageti refuses to walk a chain deeper than 1000 versions (`SUPERSESSION_DEPTH_EXCEEDED`). The same seed, size and dimension always give the same data; the results record a fingerprint of it.

## What is measured

| Metric                             | Meaning                                                                                                                                                                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ingest.assertionsPerSecond`       | `writeEpisodeBundle`, one episode per call.                                                                                                                                                     |
| `index.vectorsPerSecond`           | `indexBatch` with supplied vectors, 500 per call.                                                                                                                                               |
| `latencyMs.<strategy>.p50`, `.p95` | `retrieve()` with `limit: 10`, for `bm25`, `vector`, `hybrid`, `hybridRerank` (hybrid plus a stub reranker) and `trajectory`.                                                                   |
| `recallAt10.<strategy>`            | Share of the exhaustive top 10 that the `limit: 10` query returns. The exhaustive result is the same query with a limit that covers every assertion, so no candidate is cut off before scoring. |
| `recallAt10.vectorVsCosineOracle`  | Vector retrieval with a semantic-only scorer, compared with a brute-force cosine ranking computed independently by the harness.                                                                 |
| `reindex.seconds`                  | `reindexNamespace` with the staging-swap strategy.                                                                                                                                              |
| `dbSizeBytes`                      | Database file size after the write-ahead log is folded in.                                                                                                                                      |

## Reading the numbers

| Metric                            | Meaning                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `topicPrecisionAt10.<strategy>`   | Share of the top 10 that is on the query's topic. A relevance measure that does not depend on any scorer. It cannot reach 1.0 on this data, because topics overlap. |
| `poolStabilityAt10.<strategy>`    | Share of the top 10 that is unchanged when the candidate pool is four times larger. 1.0 means the pool size does not affect the answer.                             |
| `recallAt10.vectorVsCosineOracle` | 1.0 means the vector search finds the true nearest neighbours.                                                                                                      |
| `recallAt10.<strategy>`           | Agreement with the same query scored over every assertion. Read it together with the scorer: see below.                                                             |

**Why the default scorer applies recency as a boost.** Until 1.0 the default fused a recency rank that was relative to the candidates fetched (`recencyMode: 'position-rank'`). Measured at 10,000 assertions, 20 queries:

| Recency mode               | Pool | On-topic (vector / hybrid) | Stable under 4× pool (vector / hybrid) |
| -------------------------- | ---- | -------------------------- | -------------------------------------- |
| `position-rank`            | 30   | 0.73 / 0.76                | 0.72 / 0.77                            |
| `position-rank`            | 100  | 0.64 / 0.70                | 0.71 / 0.77                            |
| `position-rank`            | 1000 | 0.48 / 0.61                | 0.59 / 0.66                            |
| `position-boost` (default) | 30   | 0.77 / 0.82                | 1.00 / 1.00                            |
| `position-boost` (default) | 100  | 0.77 / 0.82                | 1.00 / 0.98                            |
| `position-boost` (default) | 1000 | 0.77 / 0.83                | 1.00 / 0.99                            |

With the rank mode, a larger pool makes results less relevant, because it admits recent but weakly relevant assertions that receive a top recency rank; "scoring every assertion" is not a better answer for that mode, so its `recallAt10` is not a quality measure. With the boost mode, scores do not depend on the pool, the smallest pool already gives the final answer, and `recallAt10` is 1.0 for vector and 0.97 for hybrid queries.

The default boost strength, 0.25, is the largest value measured that did not reduce relevance (50 queries, on-topic share for vector / hybrid): 0 gives 0.77 / 0.83; 0.1 gives 0.78 / 0.83; 0.25 gives 0.78 / 0.83; 0.5 gives 0.75 / 0.80; 1 gives 0.73 / 0.77.

Run the earlier mode with `--scorer rank`, a different strength with `--boost N`, and any pool with `--pool N`. `--skip-oracle` skips the exhaustive comparison, which dominates the run time.

## Regression gate

`bench/compare.mjs` compares a results file with `bench/baselines/<size>.json`. A tracked metric more than 10% worse fails. Only metrics present in the baseline are tracked. A regression can be waived in `bench/waivers.json` with a reason and an expiry date:

```json
[{ "metric": "latencyMs.vector.p95", "reason": "tracked in issue 123", "expires": "2027-03-31" }]
```

The 10k baseline currently tracks recall, topic precision, pool stability and database size, which do not depend on the machine. Latency and throughput will be added once the maintainers ratify targets from runs on the CI runner. `bench/baselines/10k.reference.json` holds one full set of measurements from a development container, for orientation only.

## Schedule

`.github/workflows/bench.yml` runs 10k on every pull request, 100k nightly and 1M weekly, on the same runner class.

## Measured so far

One development container (Linux x64, shared CPU), 384 dimensions, default candidate pool. Full results are in `bench/baselines/*.reference.json`.

| Assertions | Keyword p50 | Vector p50 | Hybrid p50 | Vector p50 before the nearest-neighbour path |
| ---------- | ----------- | ---------- | ---------- | -------------------------------------------- |
| 10,000     | 1.4 ms      | 11 ms      | 11 ms      | 80 ms                                        |
| 100,000    | 12 ms       | 111 ms     | 99 ms      | 830 ms                                       |

Recall against exhaustive scoring was the same before and after the nearest-neighbour path at both sizes, as it should be: the two paths return the same candidates. See "Reading the numbers" above for why agreement with exhaustive scoring is not a quality measure for the default scorer.

## Known limits

- **Vector search cost still grows with the namespace.** The nearest-neighbour query examines every vector in the namespace's table. It is exact, and about seven times faster than the earlier full scan. There is no approximate index.
- **A namespace created before the nearest-neighbour path was added keeps the full scan** until it is reindexed with the staging-swap strategy.
- The 1M size has not been run yet.
