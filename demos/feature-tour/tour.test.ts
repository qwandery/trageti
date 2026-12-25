import { describe, expect, it } from 'vitest';
import type { IRetrievalReranker, RetrievalQuery } from 'trageti';
import { contextOptionsFromQuery } from '../shared/synthesis.js';
import { contextTour, rerankerTour, schemaExtensionTour, selfCitationTour, vectorlessTour } from './tour.js';

/** The feature tour runs and shows what it says it shows (TRG-T4-014). */
describe('feature tour', () => {
  it('selfCitation uses the assertion text as the excerpt', async () => {
    expect(await selfCitationTour()).toEqual({
      excerpt: 'The budget review is scheduled for March.',
      sourceRef: 'self:a-budget',
    });
  });

  it('a vectorless namespace retrieves by keyword', async () => {
    const result = await vectorlessTour();
    expect(result.ids.sort()).toEqual(['a-budget', 'a-budget-risk']);
    expect(result).toMatchObject({ vectorApplied: false, bm25Applied: true });
  });

  it('a host reranker reorders results and keeps the first-stage score', async () => {
    const result = await rerankerTour();
    expect(result.rerankedOrder[0]).toBe('a-budget-risk');
    expect([...result.rerankedOrder].sort()).toEqual([...result.firstStageOrder].sort());
    expect(result.rerankApplied).toBe(true);
    expect(result.topScores.score).toBe(1);
    expect(result.topScores.rerank).toBe(1);
    expect(result.topScores.firstStage).not.toBe(1);
  });

  it('context assembly uses the host token counter and stays within budget', async () => {
    const result = await contextTour();
    expect(result.counterCalls).toBeGreaterThan(0);
    expect(result.withinBudget).toBe(true);
    expect(result.total).toBe(4);
    expect(result.included).toBeGreaterThan(0);
  });

  it('a host column filters candidates', async () => {
    expect(await schemaExtensionTour()).toEqual({
      financeOnly: ['a-budget', 'a-budget-risk'],
      notFinance: ['a-hiring', 'a-office'],
    });
  });
});

describe('contextOptionsFromQuery (BL-08)', () => {
  it('carries the reranker fields and the pre-ranking filters into context assembly', () => {
    const reranker: IRetrievalReranker = { rerank: (candidates) => candidates.map(() => 0) };
    const query: RetrievalQuery = {
      namespace: 'n',
      temporalAnchor: 3,
      queryText: 'q',
      reranker,
      rerankCandidateLimit: 40,
      rerankTimeoutMs: 1500,
      rerankFailureMode: 'fallback',
      where: { team: 'finance' },
      existsIn: [{ table: 'approvals', equals: { status: 'approved' } }],
    };
    expect(contextOptionsFromQuery(query, 500)).toMatchObject({
      namespace: 'n',
      temporalAnchor: 3,
      tokenBudget: 500,
      reranker,
      rerankCandidateLimit: 40,
      rerankTimeoutMs: 1500,
      rerankFailureMode: 'fallback',
      where: { team: 'finance' },
      existsIn: [{ table: 'approvals', equals: { status: 'approved' } }],
    });
  });

  it('leaves unset fields out', () => {
    const options = contextOptionsFromQuery({ namespace: 'n', temporalAnchor: 1 });
    expect(Object.keys(options).sort()).toEqual(['namespace', 'temporalAnchor', 'tokenBudget']);
  });
});
