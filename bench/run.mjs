#!/usr/bin/env node
// Benchmark runner (TRG-T4-002).
//
//   node bench/run.mjs --size 10k [--dimension 384] [--queries 50] [--pool N] [--scorer default|rank] [--boost N] [--skip-oracle] [--out results.json] [--keep-db]
//
// Builds a deterministic dataset in a temporary database using the built
// package (run `npm run build` first) and records, per retrieval strategy:
// recall@10 against an exhaustive oracle, p50 and p95 retrieve latency; and
// ingest throughput, index throughput, staging-swap reindex time and database
// size.
//
// Recall has two oracles:
//  - "exhaustive": the same query with a limit that covers every assertion, so
//    nothing is cut off before scoring. Measured for every strategy.
//  - "cosine": an independent brute-force cosine ranking computed here,
//    compared with vector retrieval under a semantic-only scorer.

import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { SIZES, createDataset } from './lib/dataset.mjs';

const NAMESPACE = 'bench';
const TOP_K = 10;

function parseArgs(argv) {
  const value = (name, fallback) => {
    const i = argv.indexOf(name);
    return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const sizeName = value('--size', '10k').toLowerCase();
  const size = SIZES[sizeName];
  if (!size) throw new Error(`unknown --size "${sizeName}" (expected one of ${Object.keys(SIZES).join(', ')})`);
  return {
    sizeName,
    size,
    dimension: Number(value('--dimension', '384')),
    queryCount: Number(value('--queries', '50')),
    // candidatePoolSize for the measured queries; unset uses the library default (limit * 3).
    pool: value('--pool', null) === null ? null : Number(value('--pool', null)),
    out: value('--out', null),
    keepDb: argv.includes('--keep-db'),
    // 'default' uses the library's default scorer; 'rank' uses RRFScorer's rank-based recency (the default before 1.0).
    scorer: value('--scorer', 'default'),
    skipOracle: argv.includes('--skip-oracle'),
    // recencyBoost for the default scorer; unset uses the library default.
    boost: value('--boost', null) === null ? null : Number(value('--boost', null)),
  };
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const round = (n, digits = 3) => Number(n.toFixed(digits));

function overlap(expected, actual) {
  if (expected.length === 0) return 1;
  const set = new Set(actual);
  return expected.filter((id) => set.has(id)).length / expected.length;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { TragetiStore, LinearScorer, RRFScorer } = await import(pathToFileURL(resolve('dist/index.js')).href);
  const dataset = createDataset({ size: options.size, dimension: options.dimension });
  const dir = mkdtempSync(join(tmpdir(), 'trageti-bench-'));
  const file = join(dir, 'bench.db');
  const log = (message) => console.error(`bench[${options.sizeName}]: ${message}`);

  // Deterministic provider for reindexing: the vector is a function of the item
  // number embedded in the assertion text.
  const provider = {
    name: 'bench-deterministic',
    dimension: options.dimension,
    embed: (texts) => Promise.resolve(texts.map((text) => dataset.vector(Number(/item (\d+)$/.exec(text)[1])))),
  };

  const store = await TragetiStore.create({
    database: file,
    namespace: NAMESPACE,
    embeddingDimension: options.dimension,
  });
  const metrics = {};

  // ── Ingest ────────────────────────────────────────────────────────────────
  let started = performance.now();
  for (let e = 0; e < dataset.episodeCount; e++) await store.writeEpisodeBundle(dataset.bundle(NAMESPACE, e));
  let seconds = (performance.now() - started) / 1000;
  metrics.ingest = { assertionsPerSecond: round(options.size / seconds, 1), seconds: round(seconds) };
  log(`ingested ${String(options.size)} assertions in ${seconds.toFixed(1)}s`);

  // ── Index ─────────────────────────────────────────────────────────────────
  started = performance.now();
  const BATCH = 500;
  for (let first = 0; first < options.size; first += BATCH) {
    const items = [];
    for (let index = first; index < Math.min(first + BATCH, options.size); index++) {
      items.push({ assertionId: `a-${String(index)}`, embedding: dataset.vector(index) });
    }
    await store.indexBatch(items, { batchSize: BATCH });
  }
  seconds = (performance.now() - started) / 1000;
  metrics.index = { vectorsPerSecond: round(options.size / seconds, 1), seconds: round(seconds) };
  log(`indexed in ${seconds.toFixed(1)}s`);

  // ── Retrieval ─────────────────────────────────────────────────────────────
  const anchor = dataset.maxAnchor;
  const queries = dataset.queries(options.queryCount);
  const rerankStub = { rerank: (candidates) => candidates.map((_unused, i) => candidates.length - i) };
  const strategies = {
    bm25: (q) => ({ queryText: q.text, retrievalStrategy: 'bm25' }),
    vector: (q) => ({ queryEmbedding: q.embedding, retrievalStrategy: 'vector' }),
    hybrid: (q) => ({ queryText: q.text, queryEmbedding: q.embedding, retrievalStrategy: 'hybrid' }),
    hybridRerank: (q) => ({
      queryText: q.text,
      queryEmbedding: q.embedding,
      retrievalStrategy: 'hybrid',
      reranker: rerankStub,
    }),
    trajectory: (q) => ({ queryText: q.text, queryEmbedding: q.embedding, mode: 'trajectory' }),
  };
  metrics.latencyMs = {};
  metrics.recallAt10 = {};
  // Share of the top 10 that are on the query's topic: a relevance measure that
  // does not depend on any scorer's own idea of the right answer.
  metrics.topicPrecisionAt10 = {};
  // Share of the top 10 that is unchanged when the candidate pool is four times larger.
  metrics.poolStabilityAt10 = {};
  const scorerOptions =
    options.scorer === 'rank'
      ? { recencyMode: 'position-rank' }
      : options.boost !== null
        ? { recencyMode: 'position-boost', recencyBoost: options.boost }
        : null;
  const experimental = scorerOptions ? { scorer: new RRFScorer(scorerOptions) } : {};
  const defaultPool = TOP_K * 3;
  for (const [name, build] of Object.entries(strategies)) {
    const base = (q) => ({ namespace: NAMESPACE, temporalAnchor: anchor, ...experimental, ...build(q) });
    const measured = (q) => ({
      ...base(q),
      limit: TOP_K,
      ...(options.pool !== null && { candidatePoolSize: options.pool }),
    });
    // Warm-up, not measured.
    for (const q of queries.slice(0, 3)) await store.retrieve(measured(q));
    const timings = [];
    let recall = 0;
    let onTopic = 0;
    let stable = 0;
    for (const q of queries) {
      const t0 = performance.now();
      const top = await store.retrieve(measured(q));
      timings.push(performance.now() - t0);
      const ids = top.results.map((r) => r.id);
      onTopic += ids.filter((id) => dataset.topicOf(Number(id.slice(2))) === q.topic).length / Math.max(1, ids.length);
      const wider = await store.retrieve({ ...measured(q), candidatePoolSize: (options.pool ?? defaultPool) * 4 });
      stable += overlap(
        ids,
        wider.results.map((r) => r.id),
      );
      if (options.skipOracle) continue;
      // Exhaustive oracle: no candidate is cut off before scoring. The reranker
      // stub depends on candidate order, so its oracle is the plain hybrid one.
      const oracleQuery = name === 'hybridRerank' ? { ...base(q), reranker: null } : base(q);
      const oracle = await store.retrieve({ ...oracleQuery, limit: options.size });
      if (name !== 'hybridRerank') {
        recall += overlap(
          oracle.results.slice(0, TOP_K).map((r) => r.id),
          top.results.map((r) => r.id),
        );
      }
    }
    timings.sort((a, b) => a - b);
    metrics.latencyMs[name] = { p50: round(percentile(timings, 50)), p95: round(percentile(timings, 95)) };
    if (name !== 'hybridRerank' && !options.skipOracle) metrics.recallAt10[name] = round(recall / queries.length, 4);
    metrics.topicPrecisionAt10[name] = round(onTopic / queries.length, 4);
    metrics.poolStabilityAt10[name] = round(stable / queries.length, 4);
    log(`${name}: p50 ${metrics.latencyMs[name].p50}ms, p95 ${metrics.latencyMs[name].p95}ms`);
  }

  // Independent cosine oracle for the vector path.
  {
    const semanticOnly = new LinearScorer({ weights: { semantic: 1, keyword: 0, recency: 0 } });
    const current = [];
    for (let index = 0; index < options.size; index++) if (!dataset.isSuperseded(index)) current.push(index);
    const sample = queries.slice(0, Math.min(queries.length, options.size >= 100_000 ? 5 : 20));
    let recall = 0;
    for (const q of sample) {
      const scored = current.map((index) => {
        const v = dataset.vector(index);
        let dot = 0;
        for (let i = 0; i < v.length; i++) dot += v[i] * q.embedding[i];
        return [index, dot];
      });
      scored.sort((a, b) => b[1] - a[1]);
      const expected = scored.slice(0, TOP_K).map(([index]) => `a-${String(index)}`);
      const { results } = await store.retrieve({
        namespace: NAMESPACE,
        temporalAnchor: anchor,
        queryEmbedding: q.embedding,
        retrievalStrategy: 'vector',
        scorer: semanticOnly,
        limit: TOP_K,
      });
      recall += overlap(
        expected,
        results.map((r) => r.id),
      );
    }
    metrics.recallAt10.vectorVsCosineOracle = round(recall / sample.length, 4);
  }

  // ── Reindex (staging-swap) ────────────────────────────────────────────────
  started = performance.now();
  const reindex = await store.reindexNamespace(NAMESPACE, {
    strategy: 'staging-swap',
    embeddingProvider: provider,
    batchSize: 500,
  });
  seconds = (performance.now() - started) / 1000;
  metrics.reindex = { seconds: round(seconds), vectorsPerSecond: round(reindex.reindexed / seconds, 1) };
  log(`reindexed ${String(reindex.reindexed)} in ${seconds.toFixed(1)}s`);

  // ── Size ──────────────────────────────────────────────────────────────────
  await store.purgeErasedData({ vacuum: false });
  const stats = await store.getStats(NAMESPACE);
  await store.close();
  metrics.dbSizeBytes = statSync(file).size;

  const results = {
    schema: 1,
    dataset: dataset.manifest(),
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    options: { candidatePoolSize: options.pool, scorer: options.scorer, recencyBoost: options.boost },
    counts: {
      assertions: stats.assertionCount,
      indexed: stats.indexedCount,
      reindexed: reindex.reindexed,
      queries: queries.length,
    },
    metrics,
  };
  const json = `${JSON.stringify(results, null, 2)}\n`;
  if (options.out) writeFileSync(options.out, json);
  else process.stdout.write(json);
  if (!options.keepDb) rmSync(dir, { recursive: true, force: true });
  else log(`database kept at ${file}`);
}

await main();
