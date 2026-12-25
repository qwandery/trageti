import { describe, it, expect } from 'vitest';
import { DefaultScorer } from '../../src/defaults/scoring/DefaultScorer.js';
import { RRFScorer } from '../../src/defaults/scoring/RRFScorer.js';
import type { Assertion, ScoredCandidate, ScoringContext } from '../../src/domain/types.js';

const ctx: ScoringContext = {
  temporalAnchor: 10,
  namespacePositionRange: { min: 1, max: 10 },
  query: { namespace: 'x', temporalAnchor: 10 },
};

function candidate(partial: Partial<ScoredCandidate>): ScoredCandidate {
  return {
    assertion: {} as Assertion,
    semanticDistance: null,
    bm25Score: null,
    position: 1,
    ...partial,
  };
}

describe('RRFScorer', () => {
  it('returns an empty array for no candidates', () => {
    expect(new RRFScorer().scoreBatch([], ctx)).toEqual([]);
  });

  it('reproduces the semantic plus BM25 consensus ranking', () => {
    const scorer = new RRFScorer({ includeRecency: false });
    const candidates = [
      candidate({ assertion: { id: 'A' } as Assertion, semanticDistance: 0.1, bm25Score: -4, position: 1 }),
      candidate({ assertion: { id: 'B' } as Assertion, semanticDistance: 0.2, bm25Score: null, position: 1 }),
      candidate({ assertion: { id: 'C' } as Assertion, semanticDistance: 0.3, bm25Score: -5, position: 1 }),
      candidate({ assertion: { id: 'D' } as Assertion, semanticDistance: 0.4, bm25Score: -3, position: 1 }),
      candidate({ assertion: { id: 'E' } as Assertion, semanticDistance: null, bm25Score: -2, position: 1 }),
    ];

    const ranked = candidates
      .map((c, i) => ({ id: c.assertion.id, score: scorer.scoreBatch(candidates, ctx)[i] ?? 0 }))
      .sort((a, b) => b.score - a.score);

    expect(ranked.map((r) => r.id)).toEqual(['A', 'C', 'D', 'B', 'E']);
  });

  it('omits null semantic and BM25 signals from their rankers', () => {
    const scorer = new RRFScorer({ includeRecency: false });
    const scores = scorer.scoreBatch(
      [candidate({ semanticDistance: 0.1, bm25Score: null }), candidate({ semanticDistance: null, bm25Score: -10 })],
      ctx,
    );

    expect(scores[0]).toBeCloseTo(1 / 61);
    expect(scores[1]).toBeCloseTo(1 / 61);
  });

  it('can include or omit recency as a ranker', () => {
    const candidates = [
      candidate({ semanticDistance: null, bm25Score: null, position: 1 }),
      candidate({ semanticDistance: null, bm25Score: null, position: 10 }),
    ];
    const withRecency = new RRFScorer().scoreBatch(candidates, ctx);
    const withoutRecency = new RRFScorer({ includeRecency: false }).scoreBatch(candidates, ctx);

    expect(withRecency[1]).toBeGreaterThan(withRecency[0] ?? 0);
    expect(withoutRecency).toEqual([0, 0]);
  });

  it('uses custom k for score magnitude', () => {
    const candidates = [candidate({ semanticDistance: 0.1, bm25Score: -1, position: 1 })];
    const defaultScore = new RRFScorer().scoreBatch(candidates, ctx)[0] ?? 0;
    const customScore = new RRFScorer({ k: 10 }).scoreBatch(candidates, ctx)[0] ?? 0;

    expect(customScore).toBeGreaterThan(defaultScore);
  });

  it('keeps DefaultScorer as a deprecated RRF-compatible export', () => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- verifies deprecated compatibility export
    expect(new DefaultScorer().scoreBatch([candidate({ semanticDistance: 0.1 })], ctx)).toEqual(
      new RRFScorer().scoreBatch([candidate({ semanticDistance: 0.1 })], ctx),
    );
  });
});

describe('RRFScorer recency boost modes', () => {
  const pool = (count: number): ScoredCandidate[] =>
    Array.from({ length: count }, (_unused, i) =>
      candidate({
        assertion: { id: `c-${String(i)}` } as Assertion,
        // Relevance worsens with i; recency is scattered.
        semanticDistance: 0.05 + i * 0.01,
        bm25Score: i % 3 === 0 ? -10 + i * 0.1 : null,
        position: 1 + ((i * 7) % 10),
      }),
    );

  it.each(['position-boost', 'anchor-boost'] as const)(
    '%s: a candidate keeps its score when less relevant candidates are added to the pool',
    (recencyMode) => {
      const scorer = new RRFScorer({ recencyMode });
      const small = scorer.scoreBatch(pool(30), ctx);
      const large = scorer.scoreBatch(pool(300), ctx);
      expect(large.slice(0, 30)).toEqual(small);
    },
  );

  it('the rank modes do not have that property, which is why the boost modes are the default', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-rank' });
    const small = scorer.scoreBatch(pool(30), ctx);
    const large = scorer.scoreBatch(pool(300), ctx);
    expect(large.slice(0, 30)).not.toEqual(small);
  });

  it('position-boost multiplies relevance by 1 + boost * recency, with recency from the namespace range', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-boost', recencyBoost: 0.5 });
    const [oldest, middle, newest] = scorer.scoreBatch(
      [
        candidate({ semanticDistance: 0.1, position: 1 }),
        candidate({ semanticDistance: 0.2, position: 5.5 }),
        candidate({ semanticDistance: 0.3, position: 10 }),
      ],
      ctx,
    );
    expect(oldest).toBeCloseTo((1 / 61) * 1, 12);
    expect(middle).toBeCloseTo((1 / 62) * 1.25, 12);
    expect(newest).toBeCloseTo((1 / 63) * 1.5, 12);
  });

  it('anchor-boost favours candidates close to the temporal anchor', () => {
    const scorer = new RRFScorer({ recencyMode: 'anchor-boost', recencyBoost: 1 });
    const anchored = { ...ctx, temporalAnchor: 4 };
    const [atAnchor, far] = scorer.scoreBatch(
      [candidate({ semanticDistance: 0.1, position: 4 }), candidate({ semanticDistance: 0.1, position: 10 })],
      anchored,
    );
    // Same relevance rank order by index; the one at the anchor gets the full boost.
    expect(atAnchor).toBeCloseTo((1 / 61) * 2, 12);
    expect(far).toBeCloseTo((1 / 62) * 1, 12);
  });

  it('recency cannot lift a candidate above one with much better relevance', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-boost' });
    const candidates = pool(200).map((c, i) => ({ ...c, position: i === 150 ? 10 : 1 }));
    const scores = scorer.scoreBatch(candidates, ctx);
    // Candidate 150 is the newest by far; with the default boost it still ranks below the top 10 by relevance.
    const better = scores.filter((score) => score > (scores[150] ?? 0)).length;
    expect(better).toBeGreaterThanOrEqual(10);
  });

  it('boosts stay within [relevance, relevance * (1 + boost)] for positions outside the range', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-boost', recencyBoost: 0.25 });
    const [below, above] = scorer.scoreBatch(
      [candidate({ semanticDistance: 0.1, position: -50 }), candidate({ semanticDistance: 0.2, position: 500 })],
      ctx,
    );
    expect(below).toBeCloseTo(1 / 61, 12);
    expect(above).toBeCloseTo((1 / 62) * 1.25, 12);
  });

  it('with no usable position range every candidate is treated as fully recent', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-boost', recencyBoost: 0.25 });
    const empty = { ...ctx, namespacePositionRange: { min: null, max: null } };
    expect(scorer.scoreBatch([candidate({ semanticDistance: 0.1, position: 3 })], empty)[0]).toBeCloseTo(
      (1 / 61) * 1.25,
      12,
    );
  });

  it('includeRecency: false gives plain relevance in a boost mode', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-boost', includeRecency: false });
    expect(scorer.scoreBatch([candidate({ semanticDistance: 0.1, position: 10 })], ctx)[0]).toBeCloseTo(1 / 61, 12);
  });

  it('rejects a negative or non-finite boost', () => {
    expect(() => new RRFScorer({ recencyBoost: -0.1 })).toThrow(RangeError);
    expect(() => new RRFScorer({ recencyBoost: Number.NaN })).toThrow(RangeError);
    expect(() => new RRFScorer({ recencyBoost: 0 })).not.toThrow();
  });

  it('the default is position-boost with a boost of 0.25', () => {
    const candidates = pool(12);
    expect(new RRFScorer().scoreBatch(candidates, ctx)).toEqual(
      new RRFScorer({ recencyMode: 'position-boost', recencyBoost: 0.25 }).scoreBatch(candidates, ctx),
    );
  });

  it('position-rank, the default before 1.0, still fuses recency as a third ranked list', () => {
    const scorer = new RRFScorer({ recencyMode: 'position-rank' });
    const [older, newer] = scorer.scoreBatch(
      [candidate({ semanticDistance: 0.1, position: 1 }), candidate({ semanticDistance: 0.2, position: 10 })],
      ctx,
    );
    expect(older).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(newer).toBeCloseTo(1 / 62 + 1 / 61, 12);
  });

  it('a candidate with no relevance signal is ordered by recency and stays below relevant ones', () => {
    const scorer = new RRFScorer();
    const [old, recent, relevant] = scorer.scoreBatch(
      [candidate({ position: 1 }), candidate({ position: 10 }), candidate({ semanticDistance: 0.9, position: 1 })],
      ctx,
    );
    expect(old).toBe(0);
    expect(recent).toBeCloseTo(0.25 / 61, 12);
    expect(relevant).toBeGreaterThan(recent ?? 0);
  });
});
