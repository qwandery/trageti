#!/usr/bin/env node
// Cross-platform database portability check (TRG-T3-007).
//
// A database written on one operating system must open on another and answer
// the same queries identically. One CI job runs `create` and uploads the
// output directory; jobs on the other systems download it and run `verify`.
//
//   node scripts/portability-fixture.mjs create <dir>
//   node scripts/portability-fixture.mjs verify <dir>
//
// Uses the built package (dist/), so run `npm run build` first.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const NAMESPACE = 'portability';
const DIM = 8;
const DB_FILE = 'portability.db';
const GOLDEN_FILE = 'golden.json';

/** Deterministic unit-length vector for item `i`. */
function vector(i) {
  const v = new Float32Array(DIM);
  for (let k = 0; k < DIM; k++) v[k] = Math.sin((i + 1) * (k + 1));
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

const TOPICS = ['sleep', 'work', 'family', 'exercise', 'appetite'];

async function openStore(dir) {
  const { TragetiStore } = await import(pathToFileURL(resolve('dist/index.js')).href);
  return TragetiStore.create({ database: join(dir, DB_FILE), namespace: NAMESPACE, embeddingDimension: DIM });
}

async function populate(store) {
  for (let e = 0; e < 5; e++) {
    await store.writeEpisode({
      id: `ep-${e}`,
      namespace: NAMESPACE,
      position: e + 1,
      occurredAt: `2026-01-0${e + 1}T00:00:00Z`,
      type: 'note',
      content: `episode ${e} about ${TOPICS[e]}`,
    });
    for (let a = 0; a < 6; a++) {
      const i = e * 6 + a;
      const id = `a-${i}`;
      await store.writeAssertion({
        id,
        namespace: NAMESPACE,
        type: 'fact',
        content: `${TOPICS[e]} observation ${a}: ünïcödé and emoji-free text item ${i}`,
        // Strictly increasing, so a superseding assertion is later than its predecessor.
        validFrom: e * 10 + a + 1,
        confidence: 0.5 + (a % 5) / 10,
        sourceEpisodeId: `ep-${e}`,
        // Each topic's second assertion supersedes its first.
        ...(a === 1 && { supersedesId: `a-${i - 1}` }),
        citations: [{ id: `c-${i}`, episodeId: `ep-${e}`, sourceRef: `ref-${i}`, excerpt: `excerpt ${i}` }],
      });
      await store.indexAssertion(id, vector(i));
    }
    if (e > 0) {
      await store.writeLink({
        id: `l-${e}`,
        namespace: NAMESPACE,
        fromId: `a-${e * 6 + 2}`,
        toId: `a-${(e - 1) * 6 + 2}`,
        linkType: 'related',
        // Not earlier than either endpoint.
        validFrom: e * 10 + 3,
        validUntil: null,
        sourceEpisodeId: `ep-${e}`,
      });
    }
  }
}

/** The golden queries: every retrieval strategy, a past anchor, and graph expansion. */
async function goldenResults(store) {
  const queries = [
    {
      name: 'bm25',
      query: { queryText: 'sleep observation', retrievalStrategy: 'bm25', temporalAnchor: 100, limit: 5 },
    },
    {
      name: 'vector',
      query: { queryEmbedding: vector(7), retrievalStrategy: 'vector', temporalAnchor: 100, limit: 5 },
    },
    { name: 'hybrid', query: { queryText: 'family', queryEmbedding: vector(14), temporalAnchor: 100, limit: 5 } },
    {
      name: 'past-anchor',
      query: { queryText: 'observation', retrievalStrategy: 'bm25', temporalAnchor: 15, limit: 20 },
    },
    {
      name: 'superseded',
      query: { queryText: 'work', retrievalStrategy: 'bm25', temporalAnchor: 100, includeSuperseded: true, limit: 20 },
    },
    {
      name: 'expanded',
      query: {
        queryText: 'exercise observation 2',
        retrievalStrategy: 'bm25',
        temporalAnchor: 100,
        limit: 3,
        expandLinks: true,
        maxDepth: 2,
      },
    },
  ];
  const out = {};
  for (const { name, query } of queries) {
    const { results, meta } = await store.retrieve({ namespace: NAMESPACE, ...query });
    out[name] = {
      matchedCount: meta.matchedCount,
      results: results.map((r) => ({
        id: r.id,
        // Scores are floating point; six decimals is far below any real difference.
        score: Number(r.score.toFixed(6)),
        linked: (r.linkedAssertions ?? []).map((l) => l.id),
      })),
    };
  }
  const stats = await store.getStats(NAMESPACE);
  out.stats = { assertionCount: stats.assertionCount, indexedCount: stats.indexedCount };
  return out;
}

async function create(dir) {
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, DB_FILE))) throw new Error(`${join(dir, DB_FILE)} already exists`);
  const store = await openStore(dir);
  await populate(store);
  const golden = await goldenResults(store);
  // Fold the write-ahead log into the main file so one file carries everything.
  await store.purgeErasedData();
  await store.close();
  writeFileSync(
    join(dir, GOLDEN_FILE),
    `${JSON.stringify({ platform: process.platform, arch: process.arch, golden }, null, 2)}\n`,
  );
  console.log(`portability-fixture: created on ${process.platform}/${process.arch}`);
}

async function verify(dir) {
  const recorded = JSON.parse(readFileSync(join(dir, GOLDEN_FILE), 'utf8'));
  const store = await openStore(dir);
  const actual = await goldenResults(store);
  await store.close();
  const expected = JSON.stringify(recorded.golden);
  if (JSON.stringify(actual) !== expected) {
    console.error(
      `portability-fixture: results on ${process.platform}/${process.arch} differ from ${recorded.platform}/${recorded.arch}`,
    );
    for (const key of Object.keys(recorded.golden)) {
      if (JSON.stringify(actual[key]) !== JSON.stringify(recorded.golden[key])) {
        console.error(
          `  ${key}:\n    expected ${JSON.stringify(recorded.golden[key])}\n    actual   ${JSON.stringify(actual[key])}`,
        );
      }
    }
    return 1;
  }
  console.log(`portability-fixture: ${process.platform}/${process.arch} matches ${recorded.platform}/${recorded.arch}`);
  return 0;
}

const [command, dir] = process.argv.slice(2);
if ((command !== 'create' && command !== 'verify') || !dir) {
  console.error('usage: portability-fixture.mjs <create|verify> <dir>');
  process.exitCode = 2;
} else {
  process.exitCode = (await (command === 'create' ? create(dir) : verify(dir))) ?? 0;
}
