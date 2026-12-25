import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { LinearScorer, RRFScorer, TragetiStore } from '../../src/index.js';
import type { RetrievalQuery } from '../../src/index.js';

/**
 * The nearest-neighbour vector path (amendment A-20) and the candidate pool
 * option (A-19).
 *
 * A namespace whose vec0 table declares the cosine metric is searched with
 * sqlite-vec's nearest-neighbour query. A table created by an earlier version
 * declares no metric and keeps the full scan. Both must return the same
 * results: every case below runs the same query on two stores holding
 * identical data, one of each kind, and compares IDs and scores.
 */
const NS = 'knn';
const DIM = 8;
const COUNT = 400;

const open: TragetiStore[] = [];
afterEach(async () => {
  for (const store of open.splice(0)) await store.close();
});

/** Deterministic unit vector for item `i`, clustered into 8 topics. */
function vector(i: number): Float32Array {
  const v = new Float32Array(DIM);
  for (let k = 0; k < DIM; k++) v[k] = Math.sin((i % 8) * 1.7 + k * 0.9) + Math.sin(i * 0.37 + k * 1.3) * 0.25;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

interface Built {
  store: TragetiStore;
  db: Database.Database;
  /** SQL text of every statement prepared against the embedding table. */
  statements: string[];
}

function embeddingTable(db: Database.Database): { name: string; sql: string } {
  const row = db
    .prepare<
      [],
      { name: string; sql: string }
    >("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%vec0%'")
    .get();
  if (!row) throw new Error('no vec0 table found');
  return row;
}

/**
 * Build a store with COUNT assertions: varied confidence, validity windows,
 * one in five closed, one in seven superseded. With `legacy`, the vec0 table
 * is recreated without a distance metric, as versions before A-20 created it.
 */
async function build(legacy: boolean): Promise<Built> {
  const db = new Database(':memory:');
  sqliteVec.load(db);
  const store = await TragetiStore.create({ database: db, namespace: NS, embeddingDimension: DIM });
  open.push(store);
  for (let e = 0; e < 4; e++) {
    await store.writeEpisode({
      id: `ep-${String(e)}`,
      namespace: NS,
      position: e + 1,
      occurredAt: '',
      type: 'doc',
      content: 'e',
    });
  }
  for (let i = 0; i < COUNT; i++) {
    const episode = i % 4;
    const supersedes = i % 7 === 0 && i >= 7;
    await store.writeAssertion({
      id: `a-${String(i)}`,
      namespace: NS,
      type: i % 3 === 0 ? 'goal' : 'fact',
      content: `item ${String(i)} topic${String(i % 8)}`,
      validFrom: i + 1,
      confidence: 0.2 + (i % 9) / 10,
      sourceEpisodeId: `ep-${String(episode)}`,
      ...(supersedes && { supersedesId: `a-${String(i - 7)}` }),
      citations: [{ id: `c-${String(i)}`, episodeId: `ep-${String(episode)}`, sourceRef: 'r', excerpt: 'x' }],
    });
    await store.indexAssertion(`a-${String(i)}`, vector(i));
  }
  for (let i = 3; i < COUNT; i += 5) {
    if (i % 7 === 0 || (i + 7) % 7 === 0) continue;
    await store.advanced.closeAssertion(`a-${String(i)}`, { validUntil: 650 });
  }

  const table = embeddingTable(db).name;
  if (legacy) {
    // Recreate the table as earlier versions declared it, with the same rows.
    const rows = db
      .prepare<[], { assertion_id: string; embedding: Buffer }>(`SELECT assertion_id, embedding FROM "${table}"`)
      .all();
    db.exec(`DROP TABLE "${table}"`);
    db.exec(
      `CREATE VIRTUAL TABLE "${table}" USING vec0(assertion_id TEXT PRIMARY KEY, embedding FLOAT[${String(DIM)}])`,
    );
    const insert = db.prepare(`INSERT INTO "${table}"(assertion_id, embedding) VALUES (?, ?)`);
    for (const row of rows) insert.run(row.assertion_id, row.embedding);
  }

  const statements: string[] = [];
  const original = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    if (sql.includes(table)) statements.push(sql);
    return original(sql);
  };
  return { store, db, statements };
}

const usedKnn = (built: Built): boolean => built.statements.some((sql) => /embedding MATCH/.test(sql));
const usedScan = (built: Built): boolean => built.statements.some((sql) => /vec_distance_cosine/.test(sql));

async function both(): Promise<{ fast: Built; legacy: Built }> {
  return { fast: await build(false), legacy: await build(true) };
}

/** IDs with scores rounded far below any real difference between the two paths. */
async function ranked(built: Built, query: Omit<RetrievalQuery, 'namespace'>): Promise<Array<[string, number]>> {
  built.statements.length = 0;
  const { results } = await built.store.retrieve({ namespace: NS, ...query });
  return results.map((r) => [r.id, Number(r.score.toFixed(6))]);
}

const ANCHOR = 1000;
const QUERIES: Array<[string, Omit<RetrievalQuery, 'namespace'>]> = [
  ['vector, default pool', { queryEmbedding: vector(5), retrievalStrategy: 'vector', temporalAnchor: ANCHOR }],
  ['vector, limit 25', { queryEmbedding: vector(11), retrievalStrategy: 'vector', temporalAnchor: ANCHOR, limit: 25 }],
  ['hybrid', { queryEmbedding: vector(3), queryText: 'topic3', temporalAnchor: ANCHOR }],
  [
    'trajectory',
    { queryEmbedding: vector(14), queryText: 'topic6', temporalAnchor: ANCHOR, mode: 'trajectory', limit: 5 },
  ],
  [
    'superseded included',
    { queryEmbedding: vector(7), retrievalStrategy: 'vector', temporalAnchor: ANCHOR, includeSuperseded: true },
  ],
  ['after closures', { queryEmbedding: vector(8), retrievalStrategy: 'vector', temporalAnchor: 700 }],
  ['early anchor (few valid rows)', { queryEmbedding: vector(2), retrievalStrategy: 'vector', temporalAnchor: 12 }],
  [
    'selective confidence',
    { queryEmbedding: vector(4), retrievalStrategy: 'vector', temporalAnchor: ANCHOR, minConfidence: 0.95 },
  ],
  [
    'selective type',
    {
      queryEmbedding: vector(6),
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
      assertionTypes: ['goal'],
      limit: 40,
    },
  ],
  [
    'large pool',
    { queryEmbedding: vector(9), retrievalStrategy: 'vector', temporalAnchor: ANCHOR, candidatePoolSize: 300 },
  ],
  [
    'semantic-only scorer',
    {
      queryEmbedding: vector(1),
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
      scorer: new LinearScorer({ weights: { semantic: 1, keyword: 0, recency: 0 } }),
    },
  ],
];

describe('nearest-neighbour vector path', () => {
  it('new namespaces declare the cosine metric; a legacy table declares none', async () => {
    const { fast, legacy } = await both();
    expect(embeddingTable(fast.db).sql).toMatch(/distance_metric=cosine/);
    expect(embeddingTable(legacy.db).sql).not.toMatch(/distance_metric/);
  });

  it.each(QUERIES)('returns the same results as the full scan: %s', async (_name, query) => {
    const { fast, legacy } = await both();
    const fromKnn = await ranked(fast, query);
    const fromScan = await ranked(legacy, query);
    expect(fromKnn.length).toBeGreaterThan(0);
    expect(fromKnn).toEqual(fromScan);
    expect(usedKnn(fast)).toBe(true);
    expect(usedScan(legacy)).toBe(true);
    expect(usedKnn(legacy)).toBe(false);
  });

  it('matches an independent brute-force cosine ranking', async () => {
    const fast = await build(false);
    const query = vector(21);
    const { results } = await fast.store.retrieve({
      namespace: NS,
      queryEmbedding: query,
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
      limit: 10,
      scorer: new LinearScorer({ weights: { semantic: 1, keyword: 0, recency: 0 } }),
    });
    const valid = new Set(
      (await fast.store.getAssertions(NS))
        .filter((a) => a.validUntil === null || a.validUntil > ANCHOR)
        .map((a) => a.id),
    );
    const expected = Array.from({ length: COUNT }, (_unused, i) => i)
      .filter((i) => valid.has(`a-${String(i)}`))
      .map((i): [string, number] => [`a-${String(i)}`, vector(i).reduce((sum, x, k) => sum + x * (query[k] ?? 0), 0)])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    // Compare by similarity value: items of the same topic can tie exactly.
    const got = results.map((r) =>
      Number(
        vector(Number(r.id.slice(2)))
          .reduce((sum, x, k) => sum + x * (query[k] ?? 0), 0)
          .toFixed(5),
      ),
    );
    expect(got).toEqual(expected.map(([, similarity]) => Number(similarity.toFixed(5))));
  });

  it('widens the search when the nearest rows are mostly invalid, and still matches the scan', async () => {
    const { fast, legacy } = await both();
    // Only the first dozen assertions are valid this early, so the nearest
    // rows of the whole table are almost all filtered out.
    const query = { queryEmbedding: vector(250), retrievalStrategy: 'vector', temporalAnchor: 12, limit: 5 } as const;
    const fromKnn = await ranked(fast, query);
    expect(fromKnn).toEqual(await ranked(legacy, query));
    expect(fromKnn).toHaveLength(5);
    // More than one nearest-neighbour statement execution is not observable
    // through prepare(), so assert the outcome and the path instead.
    expect(usedKnn(fast)).toBe(true);
  });

  it('uses the full scan when the candidate pool exceeds the nearest-neighbour limit', async () => {
    const fast = await build(false);
    const results = await ranked(fast, {
      queryEmbedding: vector(2),
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
      candidatePoolSize: 5000,
    });
    expect(results).toHaveLength(10);
    expect(usedScan(fast)).toBe(true);
    expect(usedKnn(fast)).toBe(false);
  });

  it('a staging-swap reindex moves a legacy table onto the fast path', async () => {
    const legacy = await build(true);
    const before = await ranked(legacy, {
      queryEmbedding: vector(5),
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
    });
    expect(usedScan(legacy)).toBe(true);

    const provider = {
      name: 'fixture',
      dimension: DIM,
      embed: (texts: readonly string[]): Promise<Float32Array[]> =>
        Promise.resolve(texts.map((text) => vector(Number(/item (\d+)/.exec(text)?.[1])))),
    };
    await legacy.store.reindexNamespace(NS, {
      strategy: 'staging-swap',
      embeddingProvider: provider,
      includeSuperseded: true,
    });
    expect(embeddingTable(legacy.db).sql).toMatch(/distance_metric=cosine/);

    const after = await ranked(legacy, {
      queryEmbedding: vector(5),
      retrievalStrategy: 'vector',
      temporalAnchor: ANCHOR,
    });
    expect(after).toEqual(before);
    expect(usedKnn(legacy)).toBe(true);
    expect(usedScan(legacy)).toBe(false);
  });
});

describe('candidatePoolSize', () => {
  it('rejects a value below limit, above the maximum, or not a positive integer', async () => {
    const fast = await build(false);
    const base = { namespace: NS, queryEmbedding: vector(1), temporalAnchor: ANCHOR, limit: 10 };
    for (const candidatePoolSize of [9, 10_001, 0, -5, 12.5, Number.NaN]) {
      await expect(fast.store.retrieve({ ...base, candidatePoolSize })).rejects.toMatchObject({
        code: 'RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE',
      });
    }
    await expect(fast.store.retrieve({ ...base, candidatePoolSize: 10 })).resolves.toBeDefined();
    await expect(fast.store.retrieve({ ...base, candidatePoolSize: 10_000 })).resolves.toBeDefined();
  });

  it('the default equals limit times three', async () => {
    const fast = await build(false);
    const query = { queryEmbedding: vector(3), queryText: 'topic3', temporalAnchor: ANCHOR, limit: 7 };
    expect(await ranked(fast, query)).toEqual(await ranked(fast, { ...query, candidatePoolSize: 21 }));
  });

  it('a pool that covers every candidate agrees with exhaustive scoring', async () => {
    const fast = await build(false);
    const query = { queryEmbedding: vector(3), retrievalStrategy: 'vector', temporalAnchor: ANCHOR } as const;
    const exhaustive = (await ranked(fast, { ...query, limit: COUNT })).slice(0, 10).map(([id]) => id);
    const narrow = (await ranked(fast, { ...query, limit: 10 })).map(([id]) => id);
    const wide = (await ranked(fast, { ...query, limit: 10, candidatePoolSize: COUNT })).map(([id]) => id);
    expect(wide).toEqual(exhaustive);
    // The default scorer's scores do not depend on the pool, so the default
    // pool already gives the exhaustive answer.
    expect(narrow).toEqual(exhaustive);
    // The rank-based recency mode, the default before 1.0, does not have that property.
    const rankBased = { ...query, scorer: new RRFScorer({ recencyMode: 'position-rank' }) };
    const rankExhaustive = (await ranked(fast, { ...rankBased, limit: COUNT })).slice(0, 10).map(([id]) => id);
    const rankNarrow = (await ranked(fast, { ...rankBased, limit: 10 })).map(([id]) => id);
    expect(rankNarrow).not.toEqual(rankExhaustive);
  });

  it('is forwarded by assembleContext and reported as invalid there too', async () => {
    const fast = await build(false);
    const options = {
      namespace: NS,
      queryEmbedding: vector(3),
      temporalAnchor: ANCHOR,
      tokenBudget: 200,
      retrievalLimit: 10,
    };
    await expect(fast.store.assembleContext({ ...options, candidatePoolSize: 3 })).rejects.toMatchObject({
      code: 'RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE',
    });
    await expect(fast.store.assembleContext({ ...options, candidatePoolSize: 200 })).resolves.toBeDefined();
  });
});
