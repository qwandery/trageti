import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from 'better-sqlite3';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { EmbeddingProvider, TragetiStoreOptions } from '../../src/domain/types.js';
import type { Logger } from '../../src/internal/logger.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Namespace operation-lock liveness (TRG-T2-017; amendment A-14).
 *
 * The heartbeat is time-based, the stale threshold is configurable, and a
 * reindex that loses its lock stops before it swaps the index.
 */
const NS = 'hb';
const DIM = 4;
const MINUTE = 60_000;

interface LockRow {
  owner: string;
  heartbeat_at: string;
}

function lockRow(db: Database): LockRow | undefined {
  return db
    .prepare<[string], LockRow>('SELECT owner, heartbeat_at FROM trageti_namespace_locks WHERE namespace = ?')
    .get(NS);
}

function insertLock(db: Database, owner: string, ageMs: number): void {
  const at = new Date(Date.now() - ageMs).toISOString();
  db.prepare(
    'INSERT INTO trageti_namespace_locks (namespace, operation, owner, acquired_at, heartbeat_at) VALUES (?, ?, ?, ?, ?)',
  ).run(NS, 'reindexNamespace', owner, at, at);
}

/** A provider whose embed call stays pending until `release()` is called. */
function gatedProvider(): { provider: EmbeddingProvider; started: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  let markStarted: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  return {
    started,
    release,
    provider: {
      name: 'gated',
      dimension: DIM,
      embed: async (texts) => {
        markStarted();
        await gate;
        return texts.map(() => new Float32Array([0, 1, 0, 0]));
      },
    },
  };
}

async function seeded(options: Partial<TragetiStoreOptions> = {}): Promise<{ store: TragetiStore; db: Database }> {
  const db = openTestDb();
  const store = await TragetiStore.create({ database: db, namespace: NS, embeddingDimension: DIM, ...options });
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  await store.writeAssertion({
    id: 'a-1',
    namespace: NS,
    type: 'fact',
    content: 'content',
    validFrom: 1,
    confidence: 1,
    sourceEpisodeId: 'ep-1',
    citations: [citationFor('a-1', 'ep-1')],
  });
  await store.indexAssertion('a-1', new Float32Array([1, 0, 0, 0]));
  return { store, db };
}

function liveTable(db: Database): string {
  return (
    db.prepare('SELECT embedding_table AS t FROM trageti_namespaces WHERE namespace = ?').get(NS) as { t: string }
  ).t;
}

function stagingTables(db: Database): number {
  return (
    db
      .prepare(
        "SELECT COUNT(*) AS c FROM sqlite_master WHERE name LIKE '%_staging_%' AND sql LIKE 'CREATE VIRTUAL TABLE%'",
      )
      .get() as { c: number }
  ).c;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('time-based heartbeat', () => {
  it('refreshes the lock while one provider call is still pending', async () => {
    const { store, db } = await seeded({ operationLocks: { heartbeatMs: 1000, staleAfterMs: 5000 } });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const gate = gatedProvider();
    const reindex = store.reindexNamespace(NS, { embeddingProvider: gate.provider });
    await gate.started;

    const first = lockRow(db)?.heartbeat_at;
    expect(first).toBeDefined();
    vi.advanceTimersByTime(3000); // three heartbeats, no batch has completed
    const later = lockRow(db)?.heartbeat_at;
    expect(Date.parse(later as string) - Date.parse(first as string)).toBe(3000);

    gate.release();
    await expect(reindex).resolves.toMatchObject({ reindexed: 1 });
    expect(lockRow(db)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await store.close();
  });

  it('a long provider call does not let the lock go stale for another connection', async () => {
    const { store } = await seeded({ operationLocks: { heartbeatMs: 1000, staleAfterMs: 5000 } });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const gate = gatedProvider();
    const reindex = store.reindexNamespace(NS, { embeddingProvider: gate.provider });
    await gate.started;
    vi.advanceTimersByTime(60_000); // far beyond staleAfterMs

    // A write on the same database still sees a live lock.
    await expect(
      store.writeEpisode({ id: 'ep-2', namespace: NS, position: 2, occurredAt: '', type: 'doc', content: 'two' }),
    ).rejects.toMatchObject({ code: ErrorCode.NAMESPACE_OPERATION_LOCKED });

    gate.release();
    await reindex;
    await store.close();
  });
});

describe('a reindex that loses its lock stops before the swap', () => {
  for (const scenario of ['cleared', 'taken over'] as const) {
    it(`lock ${scenario} during a provider call`, async () => {
      const { store, db } = await seeded();
      const before = liveTable(db);
      const gate = gatedProvider();
      const reindex = store.reindexNamespace(NS, { embeddingProvider: gate.provider });
      await gate.started;

      // Another process decides this lock is stale and clears it.
      db.prepare('DELETE FROM trageti_namespace_locks WHERE namespace = ?').run(NS);
      if (scenario === 'taken over') insertLock(db, 'other-process', 0);

      gate.release();
      await expect(reindex).rejects.toMatchObject({ code: ErrorCode.REINDEX_LOCK_LOST, namespace: NS });

      // The live index was not replaced and the staging table was discarded.
      expect(liveTable(db)).toBe(before);
      expect(stagingTables(db)).toBe(0);
      const stored = db
        .prepare(`SELECT vec_distance_cosine(embedding, ?) AS d FROM "${before}"`)
        .get(new Float32Array([1, 0, 0, 0])) as { d: number };
      expect(stored.d).toBeCloseTo(0, 6);
      // The other process's lock is left alone.
      expect(lockRow(db)?.owner).toBe(scenario === 'taken over' ? 'other-process' : undefined);
      await store.close();
    });
  }

  it('in-place reindex also stops when the lock is lost', async () => {
    const { store, db } = await seeded();
    const gate = gatedProvider();
    const reindex = store.reindexNamespace(NS, { embeddingProvider: gate.provider, strategy: 'in-place' });
    await gate.started;
    db.prepare('DELETE FROM trageti_namespace_locks WHERE namespace = ?').run(NS);
    gate.release();
    await expect(reindex).rejects.toMatchObject({ code: ErrorCode.REINDEX_LOCK_LOST });
    await store.close();
  });
});

describe('stale threshold', () => {
  function warnCodes(): { logger: Logger; codes: string[] } {
    const codes: string[] = [];
    const noop = (): void => undefined;
    return { codes, logger: { debug: noop, info: noop, error: noop, warn: (code) => void codes.push(code) } };
  }
  const write = (store: TragetiStore) =>
    store.writeEpisode({ id: 'ep-2', namespace: NS, position: 2, occurredAt: '', type: 'doc', content: 'two' });

  it('defaults to 15 minutes: a 14-minute-old lock blocks, a 16-minute-old lock is cleared', async () => {
    const log = warnCodes();
    const { store, db } = await seeded({ logger: log.logger });
    insertLock(db, 'crashed', 14 * MINUTE);
    await expect(write(store)).rejects.toMatchObject({ code: ErrorCode.NAMESPACE_OPERATION_LOCKED });
    expect(log.codes).not.toContain('TRGT_NAMESPACE_LOCK_STALE_CLEARED');

    db.prepare('DELETE FROM trageti_namespace_locks').run();
    insertLock(db, 'crashed', 16 * MINUTE);
    await expect(write(store)).resolves.toMatchObject({ id: 'ep-2' });
    expect(log.codes.filter((c) => c === 'TRGT_NAMESPACE_LOCK_STALE_CLEARED')).toHaveLength(1);
    expect(lockRow(db)).toBeUndefined();
    await store.close();
  });

  it('is configurable', async () => {
    const { store, db } = await seeded({ operationLocks: { heartbeatMs: 200, staleAfterMs: 1000 } });
    insertLock(db, 'crashed', 900);
    await expect(write(store)).rejects.toMatchObject({ code: ErrorCode.NAMESPACE_OPERATION_LOCKED });
    db.prepare('DELETE FROM trageti_namespace_locks').run();
    insertLock(db, 'crashed', 1100);
    await expect(write(store)).resolves.toMatchObject({ id: 'ep-2' });
    await store.close();
  });

  it('rejects a threshold below five heartbeats, and non-positive values', () => {
    const make = (operationLocks: { heartbeatMs?: number; staleAfterMs?: number }) => () =>
      new TragetiStore(openTestDb(), { namespace: NS, operationLocks });
    expect(make({ heartbeatMs: 1000, staleAfterMs: 4999 })).toThrow(/at least 5 times heartbeatMs/);
    expect(make({ heartbeatMs: 1000, staleAfterMs: 5000 })).not.toThrow();
    // The default 15-minute threshold bounds the heartbeat at 3 minutes.
    expect(make({ heartbeatMs: 4 * MINUTE })).toThrow(/at least 5 times heartbeatMs/);
    expect(make({ heartbeatMs: 0 })).toThrow(/heartbeatMs must be a positive integer/);
    expect(make({ staleAfterMs: -1 })).toThrow(/staleAfterMs must be a positive integer/);
    expect(make({ heartbeatMs: 1.5 })).toThrow(/heartbeatMs must be a positive integer/);
  });
});
