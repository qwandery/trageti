import { describe, expect, it } from 'vitest';
import type { Database } from 'better-sqlite3';
import { TragetiStore } from '../../src/index.js';
import type { EmbeddingProvider } from '../../src/domain/types.js';
import { quoteIdent } from '../../src/internal/sql-ident.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Writing an embedding for an assertion that already has one must replace it.
 *
 * vec0 virtual tables do not honour `INSERT OR REPLACE` on a text primary key:
 * the second insert fails with a UNIQUE constraint error. Every path that can
 * meet an existing row is covered here: single index, batch index, and
 * in-place reindex of a populated namespace.
 */
const NS = 'reembed';
const DIM = 4;

/** Embeds every text as the same fixed vector. */
function fixedProvider(vector: number[]): EmbeddingProvider {
  return {
    name: 'fixed',
    dimension: DIM,
    embed: (texts) => Promise.resolve(texts.map(() => new Float32Array(vector))),
  };
}

async function seeded(): Promise<{ store: TragetiStore; db: Database }> {
  const db = openTestDb();
  const store = await TragetiStore.create({ database: db, namespace: NS, embeddingDimension: DIM });
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  for (const id of ['a-1', 'a-2']) {
    await store.writeAssertion({
      id,
      namespace: NS,
      type: 'fact',
      content: `content ${id}`,
      validFrom: 1,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      citations: [citationFor(id, 'ep-1')],
    });
  }
  return { store, db };
}

/** The namespace's live vec0 table. A staging-swap reindex changes its name. */
function liveTable(db: Database): string {
  const row = db
    .prepare<
      [string],
      { embedding_table: string | null }
    >('SELECT embedding_table FROM trageti_namespaces WHERE namespace = ?')
    .get(NS);
  if (!row?.embedding_table) throw new Error('namespace has no embedding table');
  return quoteIdent(row.embedding_table);
}

/** Cosine distance from the stored embedding of `id` to `probe`. */
function distance(db: Database, id: string, probe: number[]): number {
  const row = db
    .prepare<
      [Float32Array, string],
      { d: number }
    >(`SELECT vec_distance_cosine(embedding, ?) AS d FROM ${liveTable(db)} WHERE assertion_id = ?`)
    .get(new Float32Array(probe), id);
  if (!row) throw new Error(`no embedding stored for ${id}`);
  return row.d;
}

function rowCount(db: Database): number {
  const row = db.prepare<[], { c: number }>(`SELECT COUNT(*) AS c FROM ${liveTable(db)}`).get();
  return row?.c ?? 0;
}

const X = [1, 0, 0, 0];
const Y = [0, 1, 0, 0];

describe('re-embedding an assertion that is already indexed', () => {
  it('indexAssertion replaces the stored vector', async () => {
    const { store, db } = await seeded();
    await store.indexAssertion('a-1', new Float32Array(X));
    await store.indexAssertion('a-1', new Float32Array(Y));
    expect(rowCount(db)).toBe(1);
    expect(distance(db, 'a-1', Y)).toBeCloseTo(0, 6);
    expect(distance(db, 'a-1', X)).toBeCloseTo(1, 6);
    await store.close();
  });

  it('indexBatch replaces stored vectors and indexes new ones in the same call', async () => {
    const { store, db } = await seeded();
    await store.indexAssertion('a-1', new Float32Array(X));
    const result = await store.indexBatch([
      { assertionId: 'a-1', embedding: new Float32Array(Y) },
      { assertionId: 'a-2', embedding: new Float32Array(Y) },
    ]);
    expect(result).toMatchObject({ indexed: 2, skipped: [] });
    expect(rowCount(db)).toBe(2);
    expect(distance(db, 'a-1', Y)).toBeCloseTo(0, 6);
    await store.close();
  });

  for (const onProviderError of ['fail-fast', 'skip'] as const) {
    it(`in-place reindex of a populated namespace replaces every vector (${onProviderError})`, async () => {
      const { store, db } = await seeded();
      await store.indexBatch([
        { assertionId: 'a-1', embedding: new Float32Array(X) },
        { assertionId: 'a-2', embedding: new Float32Array(X) },
      ]);

      const result = await store.reindexNamespace(NS, {
        strategy: 'in-place',
        embeddingProvider: fixedProvider(Y),
        onProviderError,
      });
      expect(result.reindexed).toBe(2);
      expect(result.skipped).toEqual([]);
      expect(rowCount(db)).toBe(2);
      for (const id of ['a-1', 'a-2']) expect(distance(db, id, Y)).toBeCloseTo(0, 6);

      // Retrieval uses the new vectors.
      const { results } = await store.retrieve({
        namespace: NS,
        queryEmbedding: new Float32Array(Y),
        retrievalStrategy: 'vector',
        temporalAnchor: 5,
      });
      expect(results.map((r) => r.id).sort()).toEqual(['a-1', 'a-2']);
      expect(results.every((r) => (r.scoreComponents.semanticDistance ?? 1) < 1e-6)).toBe(true);
      await store.close();
    });
  }

  it('staging-swap reindex of a populated namespace still works', async () => {
    const { store, db } = await seeded();
    await store.indexAssertion('a-1', new Float32Array(X));
    const result = await store.reindexNamespace(NS, { embeddingProvider: fixedProvider(Y) });
    expect(result.reindexed).toBe(2);
    expect(distance(db, 'a-1', Y)).toBeCloseTo(0, 6);
    await store.close();
  });
});
