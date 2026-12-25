import { RRFScorer } from '../../src/defaults/scoring/RRFScorer.js';
import { describe, expect, it } from 'vitest';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { IRetrievalReranker, RetrievalQuery } from '../../src/domain/types.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Score contract after rerank (TRG-T1-009; amendment items A-05 and A-06).
 *
 * `score` is the value that determined a result's position. `scores` carries
 * the breakdown. Every returned result of a reranked query has been reranked.
 */
const NS = 'rerank';
const DIM = 4;

async function seededStore(reranker?: IRetrievalReranker): Promise<TragetiStore> {
  const store = new TragetiStore(openTestDb(), {
    namespace: NS,
    embeddingDimension: DIM,
    ...(reranker && { reranker }),
  });
  await store.init();
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  const rows: Array<[string, string, number, number[]]> = [
    ['a-near', 'alpha apple', 1, [1, 0, 0, 0]],
    ['a-mid', 'beta banana', 2, [0.8, 0.6, 0, 0]],
    ['a-far', 'gamma keyword zebra', 3, [0, 1, 0, 0]],
  ];
  for (const [id, content, validFrom, embedding] of rows) {
    await store.writeAssertion({
      id,
      namespace: NS,
      type: 'fact',
      content,
      validFrom,
      validUntil: null,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      supersedesId: null,
      entityId: null,
      entityType: null,
      citations: [citationFor(id, 'ep-1')],
    });
    await store.indexAssertion(id, new Float32Array(embedding));
  }
  return store;
}

const query: RetrievalQuery = {
  namespace: NS,
  queryEmbedding: new Float32Array([1, 0, 0, 0]),
  retrievalStrategy: 'vector',
  temporalAnchor: 10,
  limit: 3,
};

/** Fixed reranker scores, independent of the first stage. */
const RERANK_SCORES: Record<string, number> = { 'a-far': 10, 'a-mid': 30, 'a-near': 20 };
const fixedReranker: IRetrievalReranker = {
  rerank: (candidates) => candidates.map((c) => RERANK_SCORES[c.assertion.id] ?? 0),
};
const RERANKED_ORDER = ['a-mid', 'a-near', 'a-far'];

/** First-stage result order and scores, from a store with no reranker. */
async function firstStageBaseline(): Promise<{ ids: string[]; scoreById: Map<string, number> }> {
  const plain = await seededStore();
  const { results } = await plain.retrieve(query);
  await plain.close();
  return { ids: results.map((r) => r.id), scoreById: new Map(results.map((r) => [r.id, r.score])) };
}

describe('score contract after rerank (TRG-T1-009)', () => {
  it('without a reranker, score is the first-stage score and scores has no rerank entry', async () => {
    const store = await seededStore();
    const { results } = await store.retrieve(query);
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.scores).toEqual({ firstStage: r.score });
      expect('rerank' in r.scores).toBe(false);
    }
    await store.close();
  });

  it('a promoted result reports the reranker score as score and keeps its first-stage score', async () => {
    const baseline = await firstStageBaseline();
    // The reranker must actually reorder, or the test proves nothing.
    expect(baseline.ids).not.toEqual(RERANKED_ORDER);

    const store = await seededStore(fixedReranker);
    const { results } = await store.retrieve(query);
    expect(results.map((r) => r.id)).toEqual(RERANKED_ORDER);
    expect(results.map((r) => r.score)).toEqual([30, 20, 10]);
    for (const r of results) {
      expect(r.scores.rerank).toBe(r.score);
      expect(r.scores.firstStage).toBe(baseline.scoreById.get(r.id));
    }
    await store.close();
  });

  it('results are ordered by non-increasing score, with and without truncation', async () => {
    const store = await seededStore(fixedReranker);
    for (const limit of [1, 2, 3]) {
      const { results } = await store.retrieve({ ...query, limit });
      expect(results).toHaveLength(limit);
      for (let i = 1; i < results.length; i++) {
        expect(results[i]!.score).toBeLessThanOrEqual(results[i - 1]!.score);
      }
      expect(results.every((r) => r.scores.rerank !== undefined)).toBe(true);
    }
    await store.close();
  });

  it('reranker ties are ordered by the determinism tuple, not by first-stage position', async () => {
    const store = await seededStore({ rerank: (candidates) => candidates.map(() => 5) });
    // Relevance only in the first stage, so its order (nearest first) is the
    // reverse of the tuple order and the two cannot be confused.
    const byRelevance = { ...query, scorer: new RRFScorer({ includeRecency: false }) };
    const { results } = await store.retrieve(byRelevance);
    // On a full tie the tuple (validFrom DESC, createdAt ASC, id ASC) applies:
    // validFrom 3, 2, 1. The first stage orders these differently.
    const tupleOrder = ['a-far', 'a-mid', 'a-near'];
    const plain = await seededStore();
    expect((await plain.retrieve(byRelevance)).results.map((r) => r.id)).toEqual(['a-near', 'a-mid', 'a-far']);
    await plain.close();
    expect(results.map((r) => r.id)).toEqual(tupleOrder);
    await store.close();
  });

  it('reranker: null disables a store-level reranker for one call', async () => {
    const store = await seededStore(fixedReranker);
    const { results } = await store.retrieve({ ...query, reranker: null });
    expect(results.map((r) => r.id)).toEqual((await firstStageBaseline()).ids);
    expect(results.every((r) => r.scores.rerank === undefined)).toBe(true);
    await store.close();
  });

  it('rejects a rerank pool smaller than limit, or not a positive integer', async () => {
    const store = await seededStore(fixedReranker);
    for (const rerankCandidateLimit of [2, 0, -1, 1.5]) {
      await expect(store.retrieve({ ...query, rerankCandidateLimit })).rejects.toMatchObject({
        code: ErrorCode.RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT,
      });
      await expect(store.explain({ ...query, rerankCandidateLimit })).rejects.toMatchObject({
        code: ErrorCode.RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT,
      });
    }
    const atLimit = await store.retrieve({ ...query, rerankCandidateLimit: 3 });
    expect(atLimit.results).toHaveLength(3);
    await store.close();
  });

  it('a pool larger than limit reranks the whole pool before truncating', async () => {
    const store = await seededStore(fixedReranker);
    const { results } = await store.retrieve({ ...query, limit: 1, rerankCandidateLimit: 3 });
    expect(results.map((r) => r.id)).toEqual(['a-mid']);
    expect(results[0]!.score).toBe(30);
    await store.close();
  });
});
