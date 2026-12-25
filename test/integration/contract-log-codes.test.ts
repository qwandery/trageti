import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { LogFields, Logger, Metrics } from '../../src/internal/logger.js';
import type { EmbeddingProvider } from '../../src/domain/types.js';
import { MockEmbeddingProvider } from '../../src/defaults/providers/MockEmbeddingProvider.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Log codes and error codes are public contract (TRG-T0-002). Each code that
 * had no test reference gains one here: the test triggers the condition
 * through the public API and asserts the code, its level and its fields.
 * Log fields must carry identifiers and counts only, never content.
 */
const NS = 'codes';
const DIM = 4;

interface Entry {
  level: 'debug' | 'info' | 'warn' | 'error';
  code: string;
  fields: LogFields | undefined;
}

function capturingLogger(): { logger: Logger; entries: Entry[]; find: (code: string) => Entry[] } {
  const entries: Entry[] = [];
  const at =
    (level: Entry['level']) =>
    (code: string, fields?: LogFields): void => {
      entries.push({ level, code, fields });
    };
  return {
    logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
    entries,
    find: (code) => entries.filter((e) => e.code === code),
  };
}

async function writeEpisode(store: TragetiStore, namespace = NS, id = 'ep-1', content = 'episode'): Promise<void> {
  await store.writeEpisode({ id, namespace, position: 1, occurredAt: '', type: 'doc', content });
}

function assertion(
  id: string,
  overrides: { namespace?: string; episodeId?: string; supersedesId?: string; validFrom?: number } = {},
) {
  const episodeId = overrides.episodeId ?? 'ep-1';
  return {
    id,
    namespace: overrides.namespace ?? NS,
    type: 'fact',
    content: `content of ${id}`,
    validFrom: overrides.validFrom ?? 1,
    validUntil: null,
    confidence: 1,
    sourceEpisodeId: episodeId,
    supersedesId: overrides.supersedesId ?? null,
    entityId: 'entity-1',
    entityType: 'thing',
    citations: [citationFor(id, episodeId)],
  };
}

describe('log codes without a prior test reference', () => {
  it('TRGT_FOREIGN_KEYS_ENABLED (debug) and TRGT_NON_WAL_MODE (warn) at connection verification', async () => {
    const log = capturingLogger();
    // An in-memory database opened without the WAL pragma reports "memory".
    const store = await TragetiStore.create({ database: new Database(':memory:'), namespace: NS, logger: log.logger });
    expect(log.find('TRGT_FOREIGN_KEYS_ENABLED')).toEqual([
      { level: 'debug', code: 'TRGT_FOREIGN_KEYS_ENABLED', fields: {} },
    ]);
    expect(log.find('TRGT_NON_WAL_MODE')).toEqual([
      { level: 'warn', code: 'TRGT_NON_WAL_MODE', fields: { journalMode: 'memory' } },
    ]);
    await store.close();
  });

  it('TRGT_EPISODE_CONTENT_LARGE (warn) reports sizes, not content', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      logger: log.logger,
      maxEpisodeContentBytes: 8,
    });
    await writeEpisode(store, NS, 'ep-1', 'sensitive episode text');
    expect(log.find('TRGT_EPISODE_CONTENT_LARGE')).toEqual([
      { level: 'warn', code: 'TRGT_EPISODE_CONTENT_LARGE', fields: { namespace: NS, byteLen: 22, maxBytes: 8 } },
    ]);
    expect(JSON.stringify(log.entries)).not.toContain('sensitive');
    await store.close();
  });

  it('TRGT_CROSS_NAMESPACE_LINK (warn) names both namespaces', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS, logger: log.logger });
    await store.initNamespace('other');
    await writeEpisode(store);
    await writeEpisode(store, 'other', 'ep-other');
    await store.writeAssertion(assertion('a-1'));
    await store.writeAssertion(assertion('b-1', { namespace: 'other', episodeId: 'ep-other' }));
    await store.writeLink({
      id: 'l-1',
      namespace: NS,
      fromId: 'a-1',
      toId: 'b-1',
      linkType: 'related',
      validFrom: 1,
      validUntil: null,
      sourceEpisodeId: 'ep-1',
    });
    expect(log.find('TRGT_CROSS_NAMESPACE_LINK')).toEqual([
      { level: 'warn', code: 'TRGT_CROSS_NAMESPACE_LINK', fields: { fromNs: NS, toNs: 'other' } },
    ]);
    await store.close();
  });

  it('TRGT_DEPRECATED_USAGE (warn) is emitted once per process for advanced.closeAssertion', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS, logger: log.logger });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));
    await store.writeAssertion(assertion('a-2'));
    await store.advanced.closeAssertion('a-1', { validUntil: 5 });
    await store.advanced.closeAssertion('a-2', { validUntil: 5 });
    const emitted = log.find('TRGT_DEPRECATED_USAGE');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ level: 'warn', fields: { symbol: 'store.advanced.closeAssertion' } });
    await store.close();
  });

  it('TRGT_INDEX_BATCH_SKIPPED (warn) reports the skipped count', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      embeddingDimension: DIM,
      logger: log.logger,
    });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));
    const result = await store.indexBatch(
      [
        { assertionId: 'a-1', embedding: new Float32Array([1, 0, 0, 0]) },
        { assertionId: 'a-missing', embedding: new Float32Array([1, 0, 0, 0]) },
      ],
      { onProviderError: 'skip' },
    );
    expect(result.skipped).toHaveLength(1);
    expect(log.find('TRGT_INDEX_BATCH_SKIPPED')).toEqual([
      { level: 'warn', code: 'TRGT_INDEX_BATCH_SKIPPED', fields: { count: 1 } },
    ]);
    await store.close();
  });

  it('TRGT_PENDING_INDEXING_VECTORLESS and TRGT_MISSING_INDEXING_VECTORLESS (debug) on a vectorless namespace', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS, logger: log.logger });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));

    await expect(store.getPendingIndexing(NS)).resolves.toEqual([]);
    await expect(store.getMissingIndexing(NS, ['a-1'])).resolves.toEqual([]);
    expect(log.find('TRGT_PENDING_INDEXING_VECTORLESS')).toEqual([
      { level: 'debug', code: 'TRGT_PENDING_INDEXING_VECTORLESS', fields: { namespace: NS } },
    ]);
    expect(log.find('TRGT_MISSING_INDEXING_VECTORLESS')).toEqual([
      { level: 'debug', code: 'TRGT_MISSING_INDEXING_VECTORLESS', fields: { namespace: NS } },
    ]);
    await store.close();
  });

  it('TRGT_NAMESPACE_VECTOR_UPGRADED (info) reports the new dimension', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS, logger: log.logger });
    await store.upgradeNamespaceToVector(NS, { embeddingDimension: DIM });
    expect(log.find('TRGT_NAMESPACE_VECTOR_UPGRADED')).toEqual([
      { level: 'info', code: 'TRGT_NAMESPACE_VECTOR_UPGRADED', fields: { namespace: NS, embeddingDimension: DIM } },
    ]);
    await store.close();
  });

  it('TRGT_RETRIEVE_VECTOR_TABLE_MISSING (debug) when a vector namespace has no index table yet', async () => {
    const log = capturingLogger();
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      embeddingDimension: DIM,
      logger: log.logger,
    });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));
    const { meta } = await store.retrieve({
      namespace: NS,
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      queryText: 'content',
      temporalAnchor: 5,
    });
    expect(meta.vectorApplied).toBe(false);
    const emitted = log.find('TRGT_RETRIEVE_VECTOR_TABLE_MISSING');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ level: 'debug', fields: { namespace: NS } });
    await store.close();
  });

  it('TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED (warn) when init finds a staging table left by a crashed reindex', async () => {
    const db = openTestDb();
    const first = await TragetiStore.create({ database: db, namespace: NS, embeddingDimension: DIM });
    await writeEpisode(first);
    await first.writeAssertion(assertion('a-1'));
    await first.indexAssertion('a-1', new Float32Array([1, 0, 0, 0]));
    const orphan = 'trageti_embeddings_deadbeef_staging_crashed';
    db.exec(
      `CREATE VIRTUAL TABLE "${orphan}" USING vec0(assertion_id TEXT PRIMARY KEY, embedding FLOAT[${String(DIM)}])`,
    );

    const log = capturingLogger();
    const reopened = await TragetiStore.create({
      database: db,
      namespace: NS,
      embeddingDimension: DIM,
      embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
      logger: log.logger,
    });
    expect(log.find('TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED')).toEqual([
      { level: 'warn', code: 'TRGT_ORPHAN_STAGING_EMBEDDING_TABLE_DROPPED', fields: { table: orphan } },
    ]);
    expect(db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(orphan)).toBeUndefined();
    // The live index is untouched.
    expect((await reopened.getStats(NS)).indexedCount).toBe(1);
    await reopened.close();
  });
});

describe('SUPERSESSION_DEPTH_EXCEEDED', () => {
  async function chainStore(length: number): Promise<TragetiStore> {
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS });
    await writeEpisode(store);
    for (let i = 0; i < length; i++) {
      await store.writeAssertion(
        assertion(
          `v-${String(i)}`,
          i === 0 ? { validFrom: 1 } : { validFrom: i + 1, supersedesId: `v-${String(i - 1)}` },
        ),
      );
    }
    return store;
  }

  const trajectory = {
    namespace: NS,
    queryText: 'content',
    temporalAnchor: 5000,
    mode: 'trajectory',
    limit: 1,
  } as const;

  it('a chain at the traversal limit is returned in full', async () => {
    const store = await chainStore(1001);
    const { results } = await store.retrieve(trajectory);
    expect(results[0]?.id).toBe('v-1000');
    expect(results[0]?.supersessionChain).toHaveLength(1000);
    await store.close();
  });

  it('a chain beyond the traversal limit throws instead of returning a truncated history', async () => {
    const store = await chainStore(1002);
    await expect(store.retrieve(trajectory)).rejects.toMatchObject({
      code: ErrorCode.SUPERSESSION_DEPTH_EXCEEDED,
    });
    await store.close();
  });

  it('the message names at most five assertions however many are in the batch', async () => {
    const store = await chainStore(1002);
    for (let i = 0; i < 8; i++) await store.writeAssertion(assertion(`extra-${String(i)}`, { validFrom: 1 }));
    const error = await store.retrieve({ ...trajectory, limit: 9 }).then(
      () => null,
      (err: unknown) => err as Error,
    );
    expect(error).toMatchObject({ code: ErrorCode.SUPERSESSION_DEPTH_EXCEEDED });
    expect(error?.message).toMatch(/ and 4 more"$/);
    expect(error?.message.length).toBeLessThan(200);
    await store.close();
  });
});

describe('metric names', () => {
  interface Sample {
    kind: 'incr' | 'observe';
    name: string;
    value?: number;
    fields?: Record<string, string | number> | undefined;
  }

  function capturingMetrics(): { metrics: Metrics; samples: Sample[]; named: (name: string) => Sample[] } {
    const samples: Sample[] = [];
    return {
      metrics: {
        incr: (name, fields) => void samples.push({ kind: 'incr', name, fields }),
        observe: (name, value, fields) => void samples.push({ kind: 'observe', name, value, fields }),
      },
      samples,
      named: (name) => samples.filter((s) => s.name === name),
    };
  }

  /** Embeds the first text of each call and fails on any text containing "fail". */
  const flakyProvider: EmbeddingProvider = {
    name: 'flaky',
    dimension: DIM,
    embed: (texts) => {
      if (texts.some((t) => t.includes('fail'))) return Promise.reject(new Error('provider outage'));
      return Promise.resolve(texts.map(() => new Float32Array([1, 0, 0, 0])));
    },
  };

  it('retrieve observes trageti.retrieve.tookMs and trageti.retrieve.candidateCount', async () => {
    const m = capturingMetrics();
    const store = await TragetiStore.create({ database: openTestDb(), namespace: NS, metrics: m.metrics });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));
    const { meta } = await store.retrieve({ namespace: NS, queryText: 'content', temporalAnchor: 5 });

    expect(m.named('trageti.retrieve.candidateCount')).toMatchObject([{ kind: 'observe', value: meta.candidateCount }]);
    const tookMs = m.named('trageti.retrieve.tookMs');
    expect(tookMs).toHaveLength(1);
    expect(tookMs[0]).toMatchObject({ kind: 'observe', value: meta.tookMs });
    await store.close();
  });

  it('indexBatch counts indexed, skipped and provider failures', async () => {
    const m = capturingMetrics();
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      embeddingDimension: DIM,
      embeddingProvider: flakyProvider,
      metrics: m.metrics,
    });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-ok'));
    await store.writeAssertion({ ...assertion('a-bad'), content: 'this one will fail' });

    const result = await store.indexBatch([{ assertionId: 'a-ok' }, { assertionId: 'a-bad' }], {
      onProviderError: 'skip',
      batchSize: 1,
    });
    expect(result).toMatchObject({
      indexed: 1,
      skipped: [{ assertionId: 'a-bad', reason: 'EMBEDDING_PROVIDER_ERROR' }],
    });

    expect(m.named('trageti.indexBatch.indexed')).toMatchObject([{ kind: 'incr', fields: { count: 1 } }]);
    expect(m.named('trageti.indexBatch.skipped')).toMatchObject([{ kind: 'incr', fields: { count: 1 } }]);
    const failures = m.named('trageti.embeddingProvider.failures');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ kind: 'incr' });
    // Metric fields carry counts and names only, never assertion content.
    expect(JSON.stringify(m.samples)).not.toContain('this one will fail');
    await store.close();
  });

  it('reindexNamespace observes trageti.reindex.tookMs', async () => {
    const m = capturingMetrics();
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      embeddingDimension: DIM,
      metrics: m.metrics,
    });
    await writeEpisode(store);
    await store.writeAssertion(assertion('a-1'));
    const result = await store.reindexNamespace(NS, {
      embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
    });
    expect(m.named('trageti.reindex.tookMs')).toMatchObject([{ kind: 'observe', value: result.durationMs }]);
    await store.close();
  });
});
