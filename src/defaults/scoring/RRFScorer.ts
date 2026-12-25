import type { IRetrievalScorer, ScoredCandidate, ScoringContext } from '../../domain/types.js';

/** @public */
export interface RRFScorerOptions {
  k?: number;
  includeRecency?: boolean;
  /**
   * How recency enters the score.
   *
   * - `'position-boost'` (default) and `'anchor-boost'`: recency is an absolute value
   *   in [0, 1] that multiplies relevance: `relevance * (1 + recencyBoost *
   *   recency)`. A candidate's score does not depend on the other candidates,
   *   so results are stable across pool sizes, and recency reorders relevant
   *   candidates without promoting irrelevant ones. `position-boost` measures
   *   recency by position within the namespace's range; `anchor-boost` by
   *   closeness to the query's temporal anchor.
   * - `'position-rank'` (the default before 1.0) and `'anchor-distance'`:
   *   recency is a third ranked list fused with equal weight. A candidate's
   *   recency rank depends on which other candidates were fetched, so results
   *   change with the candidate pool size.
   */
  recencyMode?: 'position-rank' | 'anchor-distance' | 'position-boost' | 'anchor-boost';
  /**
   * Strength of the boost modes: the most recent candidate's relevance is
   * multiplied by `1 + recencyBoost`. Default 0.25. Must be finite and not
   * negative. Ignored by the rank modes.
   */
  recencyBoost?: number;
}

type RankDirection = 'asc' | 'desc';

function rankBy(
  candidates: ScoredCandidate[],
  getValue: (candidate: ScoredCandidate) => number | null,
  direction: RankDirection,
): Array<number | null> {
  const valid = candidates
    .map((candidate, index) => ({ index, value: getValue(candidate) }))
    .filter((item): item is { index: number; value: number } => item.value !== null);

  valid.sort((a, b) => {
    const byValue = direction === 'asc' ? a.value - b.value : b.value - a.value;
    return byValue !== 0 ? byValue : a.index - b.index;
  });

  const ranks: Array<number | null> = new Array<number | null>(candidates.length).fill(null);
  valid.forEach((item, rank) => {
    ranks[item.index] = rank + 1;
  });
  return ranks;
}

/**
 * Recency in [0, 1] from the namespace's position range alone, so it is the
 * same whichever other candidates are being scored. With no usable range
 * (an empty or single-position namespace) every candidate is fully recent.
 */
function absoluteRecency(
  candidate: ScoredCandidate,
  context: ScoringContext,
  mode: 'position-boost' | 'anchor-boost',
): number {
  const { min, max } = context.namespacePositionRange;
  if (min === null || max === null || max <= min) return 1;
  const clamp = (value: number): number => Math.min(1, Math.max(0, value));
  if (mode === 'position-boost') return clamp((candidate.position - min) / (max - min));
  // Distance from the anchor, relative to the farthest the range allows.
  const farthest = Math.max(Math.abs(context.temporalAnchor - min), Math.abs(context.temporalAnchor - max));
  return farthest === 0 ? 1 : clamp(1 - Math.abs(context.temporalAnchor - candidate.position) / farthest);
}

/**
 * Reciprocal Rank Fusion scorer.
 *
 * RRF ignores raw score magnitudes and fuses ranked lists from semantic, BM25,
 * and optional recency signals.
 *
 * @public
 */
export class RRFScorer implements IRetrievalScorer {
  private readonly k: number;
  private readonly includeRecency: boolean;
  private readonly recencyMode: NonNullable<RRFScorerOptions['recencyMode']>;
  private readonly recencyBoost: number;

  constructor(options: RRFScorerOptions = {}) {
    this.k = options.k ?? 60;
    this.includeRecency = options.includeRecency ?? true;
    this.recencyMode = options.recencyMode ?? 'position-boost';
    this.recencyBoost = options.recencyBoost ?? 0.25;
    if (!Number.isFinite(this.recencyBoost) || this.recencyBoost < 0) {
      throw new RangeError('RRFScorer recencyBoost must be a finite number that is not negative');
    }
  }

  scoreBatch(candidates: ScoredCandidate[], context: ScoringContext): number[] {
    if (candidates.length === 0) return [];

    const semanticRanks = rankBy(candidates, (candidate) => candidate.semanticDistance, 'asc');
    const bm25Ranks = rankBy(candidates, (candidate) => candidate.bm25Score, 'asc');
    const mode = this.recencyMode;
    if (mode === 'position-boost' || mode === 'anchor-boost') {
      return candidates.map((candidate, i) => {
        let relevance = 0;
        const semanticRank = semanticRanks[i] ?? null;
        const bm25Rank = bm25Ranks[i] ?? null;
        if (semanticRank !== null) relevance += 1 / (this.k + semanticRank);
        if (bm25Rank !== null) relevance += 1 / (this.k + bm25Rank);
        if (!this.includeRecency) return relevance;
        const recency = absoluteRecency(candidate, context, mode);
        // A candidate with no relevance signal (a query with neither text nor
        // an embedding) is ordered by recency alone. The value stays below any
        // realistic relevance score, so it never outranks a relevant candidate.
        if (relevance === 0) return (this.recencyBoost * recency) / (this.k + 1);
        return relevance * (1 + this.recencyBoost * recency);
      });
    }

    const recencyRanks = this.includeRecency
      ? this.recencyMode === 'anchor-distance'
        ? rankBy(candidates, (candidate) => Math.abs(context.temporalAnchor - candidate.position), 'asc')
        : rankBy(candidates, (candidate) => candidate.position, 'desc')
      : null;

    return candidates.map((_, i) => {
      let score = 0;
      const semanticRank = semanticRanks[i] ?? null;
      const bm25Rank = bm25Ranks[i] ?? null;
      const recencyRank = recencyRanks?.[i] ?? null;

      if (semanticRank !== null) score += 1 / (this.k + semanticRank);
      if (bm25Rank !== null) score += 1 / (this.k + bm25Rank);
      if (recencyRank !== null) score += 1 / (this.k + recencyRank);

      return score;
    });
  }
}
