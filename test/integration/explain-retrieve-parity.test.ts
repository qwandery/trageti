import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { MockEmbeddingProvider } from '../../src/defaults/providers/MockEmbeddingProvider.js';
import type { RetrievalQuery, RetrievalStrategy } from '../../src/domain/types.js';
import { namespaceToEmbeddingTable } from '../../src/internal/hash.js';
import { quoteIdent } from '../../src/internal/sql-ident.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * explain() and retrieve() parity for vector-branch blockers (TRG-T1-010).
 *
 * `retrievalStrategy: 'vector'` cannot fall back: both calls must throw the
 * same typed error. `hybrid` falls back to BM25 and `bm25` never needs the
 * vector branch: both calls must succeed, and explain() reports the fallback.
 */
const NS = 'parity';
const DIM = 4;

type Blocker = 'vectorless' | 'no-provider' | 'no-sqlite-vec' | 'vec0-table-missing';

function openDbWithoutSqliteVec(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

async function blockedStore(blocker: Blocker): Promise<TragetiStore> {
  const provider = new MockEmbeddingProvider({ dimension: DIM });
  const db = blocker === 'no-sqlite-vec' ? openDbWithoutSqliteVec() : openTestDb();
  const store = new TragetiStore(db, {
    namespace: NS,
    ...(blocker !== 'vectorless' && { embeddingDimension: DIM }),
    ...(blocker !== 'no-provider' && blocker !== 'vectorless' && { embeddingProvider: provider }),
  });
  await store.init();
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  await store.writeAssertion({
    id: 'a-1',
    namespace: NS,
    type: 'fact',
    content: 'searchable content',
    validFrom: 1,
    validUntil: null,
    confidence: 1,
    sourceEpisodeId: 'ep-1',
    supersedesId: null,
    entityId: null,
    entityType: null,
    citations: [citationFor('a-1', 'ep-1')],
  });
  if (blocker === 'vec0-table-missing') {
    db.exec(`DROP TABLE IF EXISTS ${quoteIdent(namespaceToEmbeddingTable(NS))}`);
  }
  return store;
}

/** The error code a call fails with, or 'ok' when it resolves. */
async function outcome(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code !== 'string') throw err;
    return code;
  }
}

const BLOCKERS: Array<{ blocker: Blocker; vectorCode: string; note: string }> = [
  { blocker: 'vectorless', vectorCode: 'RETRIEVAL_NAMESPACE_VECTORLESS', note: 'NAMESPACE_VECTORLESS' },
  { blocker: 'no-provider', vectorCode: 'RETRIEVAL_REQUIRES_VECTOR_INPUT', note: 'NO_PROVIDER' },
  { blocker: 'no-sqlite-vec', vectorCode: 'MISSING_PEER_DEPENDENCY', note: 'NO_SQLITE_VEC' },
  { blocker: 'vec0-table-missing', vectorCode: 'RETRIEVAL_VECTOR_INDEX_NOT_READY', note: 'VECTOR_TABLE_MISSING' },
];
const STRATEGIES: RetrievalStrategy[] = ['vector', 'hybrid', 'bm25'];

describe('explain() / retrieve() parity for vector blockers (TRG-T1-010)', () => {
  for (const { blocker, vectorCode, note } of BLOCKERS) {
    for (const retrievalStrategy of STRATEGIES) {
      it(`${blocker} + ${retrievalStrategy}: queryText only`, async () => {
        const store = await blockedStore(blocker);
        const query: RetrievalQuery = { namespace: NS, queryText: 'searchable', temporalAnchor: 5, retrievalStrategy };

        const retrieved = await outcome(() => store.retrieve(query));
        const explained = await outcome(() => store.explain(query));
        expect(explained).toBe(retrieved);
        expect(retrieved).toBe(retrievalStrategy === 'vector' ? vectorCode : 'ok');

        if (retrievalStrategy === 'hybrid') {
          const plan = await store.explain(query);
          expect(plan.wouldApplyVector).toBe(false);
          expect(plan.wouldApplyBm25).toBe(true);
          expect(plan.notes.some((n) => n.includes(note))).toBe(true);
        }
        await store.close();
      });
    }
  }

  // With a caller-supplied embedding no provider is needed, so that blocker
  // does not apply; the other three must still agree under 'vector'.
  for (const { blocker, vectorCode } of BLOCKERS.filter((b) => b.blocker !== 'no-provider')) {
    it(`${blocker} + vector: caller-supplied queryEmbedding`, async () => {
      const store = await blockedStore(blocker);
      const query: RetrievalQuery = {
        namespace: NS,
        queryEmbedding: new Float32Array([1, 0, 0, 0]),
        temporalAnchor: 5,
        retrievalStrategy: 'vector',
      };
      const retrieved = await outcome(() => store.retrieve(query));
      expect(await outcome(() => store.explain(query))).toBe(retrieved);
      expect(retrieved).toBe(vectorCode);
      await store.close();
    });
  }

  it('an unblocked vector query succeeds in both', async () => {
    const store = new TragetiStore(openTestDb(), {
      namespace: NS,
      embeddingDimension: DIM,
      embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
    });
    await store.init();
    await store.writeEpisode({
      id: 'ep-1',
      namespace: NS,
      position: 1,
      occurredAt: '',
      type: 'doc',
      content: 'episode',
    });
    await store.writeAssertion({
      id: 'a-1',
      namespace: NS,
      type: 'fact',
      content: 'searchable content',
      validFrom: 1,
      validUntil: null,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      supersedesId: null,
      entityId: null,
      entityType: null,
      citations: [citationFor('a-1', 'ep-1')],
    });
    // The vec0 table is created on first index.
    await store.indexAssertion('a-1');
    const query: RetrievalQuery = {
      namespace: NS,
      queryText: 'anything',
      temporalAnchor: 5,
      retrievalStrategy: 'vector',
    };
    expect(await outcome(() => store.retrieve(query))).toBe('ok');
    expect(await outcome(() => store.explain(query))).toBe('ok');
    await store.close();
  });
});
