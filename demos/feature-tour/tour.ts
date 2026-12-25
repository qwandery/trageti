/**
 * Feature tour: small, self-contained uses of trageti surfaces that the
 * scenario demos do not exercise. Each function is independent and uses an
 * in-memory database with synthetic data.
 *
 *  - `selfCitation()` for assertions whose source is their own text
 *  - a vectorless namespace: keyword (BM25) retrieval with no embeddings
 *  - a reranker supplied by the host
 *  - a custom token counter and retrieval expansion in context assembly
 *  - a host schema extension used as a retrieval filter
 */
import { TragetiStore, selfCitation } from 'trageti';
import type { IRetrievalReranker, SchemaExtensions, TokenCounter } from 'trageti';

const NS = 'tour';

async function seededStore(schemaExtensions?: SchemaExtensions): Promise<TragetiStore> {
  // No embeddingDimension: the namespace is vectorless and needs no sqlite-vec.
  const store = await TragetiStore.create({
    database: ':memory:',
    namespace: NS,
    prepare: { loadSqliteVec: false },
    ...(schemaExtensions && { schemaExtensions }),
  });
  await store.writeEpisode({
    id: 'ep-1',
    namespace: NS,
    position: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    type: 'note',
    content: 'Synthetic planning notes.',
  });
  const facts: Array<[string, string, string]> = [
    ['a-budget', 'The budget review is scheduled for March.', 'finance'],
    ['a-hiring', 'Hiring for the support team opens in April.', 'people'],
    ['a-budget-risk', 'The budget has a risk from supplier price increases.', 'finance'],
    ['a-office', 'The office lease renews in June.', 'facilities'],
  ];
  for (const [id, content, team] of facts) {
    await store.writeAssertion({
      id,
      namespace: NS,
      type: 'fact',
      content,
      validFrom: 1,
      confidence: 0.9,
      sourceEpisodeId: 'ep-1',
      // The assertion text is its own evidence: selfCitation builds the citation.
      citations: [selfCitation({ assertionId: id, episodeId: 'ep-1', content })],
      ...(schemaExtensions && { extensions: { team } }),
    });
  }
  return store;
}

/** `selfCitation()` fills the excerpt from the assertion's own text. */
export async function selfCitationTour(): Promise<{ excerpt: string | null; sourceRef: string }> {
  const store = await seededStore();
  const assertion = (await store.getAssertions(NS)).find((a) => a.id === 'a-budget');
  const citation = assertion?.citations[0];
  await store.close();
  return { excerpt: citation?.excerpt ?? null, sourceRef: citation?.sourceRef ?? '' };
}

/** Keyword retrieval on a namespace that has no embeddings at all. */
export async function vectorlessTour(): Promise<{ ids: string[]; vectorApplied: boolean; bm25Applied: boolean }> {
  const store = await seededStore();
  const { results, meta } = await store.retrieve({ namespace: NS, queryText: 'budget', temporalAnchor: 1 });
  await store.close();
  return { ids: results.map((r) => r.id), vectorApplied: meta.vectorApplied, bm25Applied: meta.bm25Applied };
}

/**
 * A host reranker. A real one would call a local cross-encoder; this stub
 * prefers candidates that mention "risk". `score` becomes the reranker's
 * score and the first-stage score stays available in `scores.firstStage`.
 */
export async function rerankerTour(): Promise<{
  firstStageOrder: string[];
  rerankedOrder: string[];
  rerankApplied: boolean;
  topScores: { score: number; firstStage: number; rerank: number | undefined };
}> {
  const store = await seededStore();
  const preferRisk: IRetrievalReranker = {
    rerank: (candidates) => candidates.map((candidate) => (candidate.assertion.content.includes('risk') ? 1 : 0)),
  };
  const query = { namespace: NS, queryText: 'budget', temporalAnchor: 1 };
  const plain = await store.retrieve(query);
  const reranked = await store.retrieve({
    ...query,
    reranker: preferRisk,
    rerankTimeoutMs: 2000,
    rerankFailureMode: 'fallback' as const,
  });
  await store.close();
  const top = reranked.results[0];
  return {
    firstStageOrder: plain.results.map((r) => r.id),
    rerankedOrder: reranked.results.map((r) => r.id),
    rerankApplied: reranked.meta.rerankApplied,
    topScores: { score: top?.score ?? NaN, firstStage: top?.scores.firstStage ?? NaN, rerank: top?.scores.rerank },
  };
}

/**
 * Context assembly with the host's own tokenizer and a retrieval limit derived
 * from the token budget (retrieval expansion).
 */
export async function contextTour(): Promise<{
  counterCalls: number;
  tokenEstimate: number;
  withinBudget: boolean;
  included: number;
  total: number;
}> {
  const store = await seededStore();
  let counterCalls = 0;
  // Stand-in for a model tokenizer: one token per whitespace-separated word.
  const wordCounter: TokenCounter = (text) => {
    counterCalls += 1;
    return text.split(/\s+/).filter(Boolean).length;
  };
  const tokenBudget = 40;
  const context = await store.assembleContext({
    namespace: NS,
    queryText: 'budget OR hiring OR office',
    queryTextMode: 'fts5',
    temporalAnchor: 1,
    tokenBudget,
    tokenCounter: wordCounter,
    // Fetch more candidates than the default floor so the budget, not the
    // retrieval limit, decides what is included.
    retrievalExpansion: { tokensPerAssertion: 10, maxLimit: 50 },
  });
  await store.close();
  return {
    counterCalls,
    tokenEstimate: context.tokenEstimate,
    withinBudget: context.tokenEstimate <= tokenBudget,
    included: context.coverage.includedAssertions,
    total: context.coverage.totalAssertions,
  };
}

/** A host column on the assertions table, written with the row and used as a filter. */
export async function schemaExtensionTour(): Promise<{ financeOnly: string[]; notFinance: string[] }> {
  const extensions: SchemaExtensions = {
    columns: [{ table: 'trageti_assertions', column: 'team', definition: 'TEXT' }],
  };
  const store = await seededStore(extensions);
  const query = {
    namespace: NS,
    queryText: 'budget OR hiring OR office',
    queryTextMode: 'fts5' as const,
    temporalAnchor: 1,
  };
  const finance = await store.retrieve({ ...query, where: { team: 'finance' } });
  const others = await store.retrieve({ ...query, where: { team: { in: ['people', 'facilities'] } } });
  await store.close();
  return { financeOnly: finance.results.map((r) => r.id).sort(), notFinance: others.results.map((r) => r.id).sort() };
}
