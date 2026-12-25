# Benchmarks

A seeded, deterministic benchmark for trageti. It measures the built package (`dist/`).

```bash
npm run bench -- --size 10k                 # print results as JSON
npm run bench -- --size 100k --out out.json # write them to a file
npm run bench:check                         # run 10k and compare with the baseline
```

Options: `--size 1k|10k|100k|1m`, `--dimension` (default 384), `--queries` (default 50), `--pool` (the `candidatePoolSize` for the measured queries; default is the library's `limit × 3`), `--out`, `--keep-db`.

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

## Reading the recall numbers

`vectorVsCosineOracle` is 1.0: the vector search finds the true nearest neighbours.

`recallAt10.vector` and `.hybrid` are well below 1.0 on this dataset (0.43 and 0.49 at 10k) with the default candidate pool. This is a property of two-stage retrieval, not a search error. `retrieve()` takes the `limit × 3` best candidates by first-stage relevance and then orders them with the scorer, which also weighs recency. An assertion that is slightly less similar but more recent can outrank everything in the candidate set, yet never enter it. The synthetic data makes the effect large because many assertions in a topic are almost equally similar.

The `candidatePoolSize` option controls this trade. Run the benchmark with `--pool` to measure it on this dataset, for example `npm run bench -- --size 10k --pool 200`.

## Regression gate

`bench/compare.mjs` compares a results file with `bench/baselines/<size>.json`. A tracked metric more than 10% worse fails. Only metrics present in the baseline are tracked. A regression can be waived in `bench/waivers.json` with a reason and an expiry date:

```json
[{ "metric": "latencyMs.vector.p95", "reason": "tracked in issue 123", "expires": "2027-03-31" }]
```

The 10k baseline currently tracks recall and database size only, which do not depend on the machine. Latency and throughput will be added once the maintainers ratify targets from runs on the CI runner. `bench/baselines/10k.reference.json` holds one full set of measurements from a development container, for orientation only.

## Schedule

`.github/workflows/bench.yml` runs 10k on every pull request, 100k nightly and 1M weekly, on the same runner class.

## Measured so far

One development container (Linux x64, shared CPU), 384 dimensions, default candidate pool. Full results are in `bench/baselines/*.reference.json`.

| Assertions | Keyword p50 | Vector p50 | Hybrid p50 | Vector p50 before the nearest-neighbour path |
| ---------- | ----------- | ---------- | ---------- | -------------------------------------------- |
| 10,000     | 1.4 ms      | 11 ms      | 11 ms      | 80 ms                                        |
| 100,000    | 12 ms       | 111 ms     | 99 ms      | 830 ms                                       |

Recall against exhaustive scoring was the same before and after the nearest-neighbour path at both sizes, as it should be: the two paths return the same candidates. At 100,000 assertions the default pool agrees with exhaustive scoring on 0.39 of the top 10 for vector queries and 0.20 for hybrid ones; `candidatePoolSize` is the control for that.

## Known limits

- **Vector search cost still grows with the namespace.** The nearest-neighbour query examines every vector in the namespace's table. It is exact, and about seven times faster than the earlier full scan. There is no approximate index.
- **A namespace created before the nearest-neighbour path was added keeps the full scan** until it is reindexed with the staging-swap strategy.
- The 1M size has not been run yet.
