import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { IRetrievalReranker, RetrievalQuery, TragetiStoreOptions } from '../../src/domain/types.js';
import type { LogFields, Logger } from '../../src/internal/logger.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Reranker deadline and failure mode (TRG-T2-005, TRG-T2-006; amendment A-07).
 */
const NS = 'rerank-timeout';

interface Warned {
  code: string;
  fields: LogFields | undefined;
}

function warnLogger(): { logger: Logger; warned: Warned[] } {
  const warned: Warned[] = [];
  const noop = (): void => undefined;
  return {
    logger: { debug: noop, info: noop, error: noop, warn: (code, fields) => void warned.push({ code, fields }) },
    warned,
  };
}

async function seeded(options: Partial<TragetiStoreOptions> = {}): Promise<TragetiStore> {
  const store = new TragetiStore(openTestDb(), { namespace: NS, ...options });
  await store.init();
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  for (const [id, validFrom] of [
    ['a-1', 1],
    ['a-2', 2],
    ['a-3', 3],
  ] as const) {
    await store.writeAssertion({
      id,
      namespace: NS,
      type: 'fact',
      content: `keyword ${id}`,
      validFrom,
      validUntil: null,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      supersedesId: null,
      entityId: null,
      entityType: null,
      citations: [citationFor(id, 'ep-1')],
    });
  }
  return store;
}

const query: RetrievalQuery = {
  namespace: NS,
  queryText: 'keyword',
  retrievalStrategy: 'bm25',
  temporalAnchor: 10,
  limit: 3,
};

/** Never settles and ignores its AbortSignal. Records the signal it was given. */
function hangingReranker(): { reranker: IRetrievalReranker; signals: AbortSignal[] } {
  const signals: AbortSignal[] = [];
  return {
    signals,
    reranker: {
      rerank: (_candidates, context) => {
        if (context.signal) signals.push(context.signal);
        return new Promise<number[]>(() => undefined);
      },
    },
  };
}

const failingReranker: IRetrievalReranker = {
  rerank: () => {
    throw new Error('reranker model crashed while scoring keyword a-1');
  },
};

afterEach(() => {
  vi.useRealTimers();
});

describe('rerankTimeoutMs (TRG-T2-005)', () => {
  it('abandons a reranker that ignores its signal and throws RERANKER_TIMEOUT', async () => {
    const store = await seeded();
    const { reranker, signals } = hangingReranker();
    vi.useFakeTimers();
    const pending = store.retrieve({ ...query, reranker, rerankTimeoutMs: 250 });
    const outcome = expect(pending).rejects.toMatchObject({ code: ErrorCode.RERANKER_TIMEOUT });
    await vi.advanceTimersByTimeAsync(249);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    vi.useRealTimers();
    await store.close();
  });

  it('discards a result that arrives after the deadline', async () => {
    const store = await seeded();
    let release: (scores: number[]) => void = () => undefined;
    const reranker: IRetrievalReranker = {
      rerank: (candidates) =>
        new Promise<number[]>((resolve) => {
          release = () => resolve(candidates.map((_c, i) => 100 - i));
        }),
    };
    vi.useFakeTimers();
    const pending = store.retrieve({ ...query, reranker, rerankTimeoutMs: 100, rerankFailureMode: 'fallback' });
    await vi.advanceTimersByTimeAsync(100);
    const { results, meta } = await pending;
    release([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(meta.rerankApplied).toBe(false);
    expect(results.every((r) => r.scores.rerank === undefined)).toBe(true);
    vi.useRealTimers();
    await store.close();
  });

  it('a reranker that finishes before the deadline is applied, and the timer is cleared', async () => {
    const store = await seeded();
    vi.useFakeTimers();
    const pending = store.retrieve({
      ...query,
      reranker: { rerank: (candidates) => candidates.map((_c, i) => i) },
      rerankTimeoutMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(0);
    const { meta, results } = await pending;
    expect(meta.rerankApplied).toBe(true);
    expect(results.every((r) => r.scores.rerank !== undefined)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    await store.close();
  });

  it('the reranker signal follows the caller signal as well as the deadline', async () => {
    const store = await seeded();
    const caller = new AbortController();
    let seen: AbortSignal | undefined;
    const reranker: IRetrievalReranker = {
      rerank: (_candidates, context) =>
        new Promise<number[]>((_resolve, reject) => {
          seen = context.signal;
          context.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    };
    const pending = store.retrieve({ ...query, reranker, rerankTimeoutMs: 60_000, signal: caller.signal });
    const outcome = expect(pending).rejects.toMatchObject({ code: ErrorCode.RERANKER_ERROR });
    await vi.waitFor(() => expect(seen).toBeDefined());
    caller.abort();
    await outcome;
    expect(seen?.aborted).toBe(true);
    await store.close();
  });

  it('the query value overrides the store value', async () => {
    const store = await seeded({ rerankTimeoutMs: 60_000 });
    const { reranker } = hangingReranker();
    vi.useFakeTimers();
    const pending = store.retrieve({ ...query, reranker, rerankTimeoutMs: 50 });
    const outcome = expect(pending).rejects.toMatchObject({ code: ErrorCode.RERANKER_TIMEOUT });
    await vi.advanceTimersByTimeAsync(50);
    await outcome;
    vi.useRealTimers();
    await store.close();
  });

  it('the store value applies when the query has none', async () => {
    const { reranker } = hangingReranker();
    const store = await seeded({ reranker, rerankTimeoutMs: 50 });
    vi.useFakeTimers();
    const pending = store.retrieve(query);
    const outcome = expect(pending).rejects.toMatchObject({ code: ErrorCode.RERANKER_TIMEOUT });
    await vi.advanceTimersByTimeAsync(50);
    await outcome;
    vi.useRealTimers();
    await store.close();
  });

  it('rejects invalid values at the query and at the store', async () => {
    const store = await seeded();
    for (const rerankTimeoutMs of [0, -5, 1.5, Number.NaN]) {
      await expect(store.retrieve({ ...query, rerankTimeoutMs })).rejects.toMatchObject({
        code: ErrorCode.RETRIEVAL_INVALID_RERANK_OPTION,
      });
    }
    await expect(store.retrieve({ ...query, rerankFailureMode: 'ignore' as unknown as 'throw' })).rejects.toMatchObject(
      { code: ErrorCode.RETRIEVAL_INVALID_RERANK_OPTION },
    );
    await store.close();

    expect(() => new TragetiStore(openTestDb(), { namespace: NS, rerankTimeoutMs: 0 })).toThrow(/rerankTimeoutMs/);
    expect(
      () => new TragetiStore(openTestDb(), { namespace: NS, rerankFailureMode: 'ignore' as unknown as 'throw' }),
    ).toThrow(/rerankFailureMode/);
  });
});

describe('rerankFailureMode (TRG-T2-006)', () => {
  it("'throw' is the default", async () => {
    const store = await seeded();
    await expect(store.retrieve({ ...query, reranker: failingReranker })).rejects.toMatchObject({
      code: ErrorCode.RERANKER_ERROR,
    });
    await store.close();
  });

  it("'fallback' returns first-stage order with a warning and rerankApplied false", async () => {
    const log = warnLogger();
    const store = await seeded({ logger: log.logger });
    const firstStage = await store.retrieve(query);
    expect(firstStage.meta.rerankApplied).toBe(false);

    const { results, meta } = await store.retrieve({
      ...query,
      reranker: failingReranker,
      rerankFailureMode: 'fallback',
    });
    expect(results.map((r) => r.id)).toEqual(firstStage.results.map((r) => r.id));
    expect(results.map((r) => r.scores)).toEqual(firstStage.results.map((r) => ({ firstStage: r.score })));
    expect(meta.rerankApplied).toBe(false);
    expect(meta.warnings).toEqual([
      { code: 'TRGT_RERANKER_FALLBACK', message: 'reranker failed (RERANKER_ERROR); results are in first-stage order' },
    ]);
    expect(log.warned.filter((w) => w.code === 'TRGT_RERANKER_FALLBACK')).toEqual([
      { code: 'TRGT_RERANKER_FALLBACK', fields: { namespace: NS, errorCode: 'RERANKER_ERROR' } },
    ]);
    // The reranker's own error text may quote content; it must not be relayed.
    expect(JSON.stringify([meta.warnings, log.warned])).not.toContain('keyword a-1');
    await store.close();
  });

  it("'fallback' covers timeout and invalid output, naming the failure code", async () => {
    const store = await seeded({ rerankFailureMode: 'fallback' });

    const invalid = await store.retrieve({ ...query, reranker: { rerank: () => [Number.NaN, 0, 0] } });
    expect(invalid.meta.warnings[0]?.message).toContain('RERANKER_INVALID_OUTPUT');

    const short = await store.retrieve({ ...query, reranker: { rerank: () => [1] } });
    expect(short.meta.warnings[0]?.message).toContain('RERANKER_BATCH_LENGTH_MISMATCH');

    vi.useFakeTimers();
    const pending = store.retrieve({ ...query, reranker: hangingReranker().reranker, rerankTimeoutMs: 20 });
    await vi.advanceTimersByTimeAsync(20);
    const timedOut = await pending;
    vi.useRealTimers();
    expect(timedOut.meta.warnings[0]?.message).toContain('RERANKER_TIMEOUT');
    expect(timedOut.results).toHaveLength(3);
    await store.close();
  });

  it("'fallback' never hides a cancellation by the caller", async () => {
    const store = await seeded();
    const caller = new AbortController();
    const reranker: IRetrievalReranker = {
      rerank: () => {
        caller.abort();
        throw new Error('aborted');
      },
    };
    await expect(
      store.retrieve({ ...query, reranker, rerankFailureMode: 'fallback', signal: caller.signal }),
    ).rejects.toMatchObject({ code: ErrorCode.RERANKER_ERROR });
    await store.close();
  });

  it('rerankApplied is true only when a reranker scored the results', async () => {
    const store = await seeded();
    const applied = await store.retrieve({ ...query, reranker: { rerank: (c) => c.map((_x, i) => i) } });
    expect(applied.meta.rerankApplied).toBe(true);
    expect(applied.meta.warnings).toEqual([]);
    const disabled = await store.retrieve({ ...query, reranker: null });
    expect(disabled.meta.rerankApplied).toBe(false);
    await store.close();
  });

  it('assembleContext forwards the deadline and failure mode', async () => {
    const store = await seeded();
    vi.useFakeTimers();
    const pending = store.assembleContext({
      namespace: NS,
      queryText: 'keyword',
      temporalAnchor: 10,
      tokenBudget: 500,
      reranker: hangingReranker().reranker,
      rerankTimeoutMs: 30,
      rerankFailureMode: 'fallback',
    });
    await vi.advanceTimersByTimeAsync(30);
    const context = await pending;
    vi.useRealTimers();
    expect(context.assertions.length).toBeGreaterThan(0);
    await store.close();
  });
});
