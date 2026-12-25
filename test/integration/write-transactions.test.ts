import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { EmbeddingProvider } from '../../src/domain/types.js';
import { StoreBusyError } from '../../src/errors/index.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Write coordination (TRG-T2-013, TRG-T2-014, TRG-T2-015; amendment A-13).
 *
 * Every mutating public method writes inside an immediate transaction, makes
 * its namespace-lock check inside that same transaction, and reports a busy
 * database as a typed STORE_BUSY error.
 */
const NS = 'tx';
const DIM = 4;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-tx-'));
  dirs.push(dir);
  return join(dir, 'store.db');
}

const provider: EmbeddingProvider = {
  name: 'fixed',
  dimension: DIM,
  embed: (texts) => Promise.resolve(texts.map(() => new Float32Array([1, 0, 0, 0]))),
};

function assertion(id: string) {
  return {
    id,
    namespace: NS,
    type: 'fact',
    content: `content ${id}`,
    validFrom: 1,
    confidence: 1,
    sourceEpisodeId: 'ep-1',
    citations: [citationFor(id, 'ep-1')],
  };
}

function link(id: string, fromId: string, toId: string) {
  return {
    id,
    namespace: NS,
    fromId,
    toId,
    linkType: 'related',
    validFrom: 1,
    validUntil: null,
    sourceEpisodeId: 'ep-1',
  };
}

/** Every public method that changes the database, with a valid call. */
const MUTATORS: Array<[string, (store: TragetiStore) => Promise<unknown>]> = [
  ['initNamespace', (s) => s.initNamespace('tx-second', { embeddingDimension: DIM })],
  [
    'writeEpisode',
    (s) => s.writeEpisode({ id: 'ep-2', namespace: NS, position: 2, occurredAt: '', type: 'doc', content: 'two' }),
  ],
  [
    'writeEpisodeBundle',
    (s) =>
      s.writeEpisodeBundle({
        episode: { id: 'ep-3', namespace: NS, position: 3, occurredAt: '', type: 'doc', content: 'three' },
        assertions: [
          { ...assertion('a-bundle'), sourceEpisodeId: 'ep-3', citations: [citationFor('a-bundle', 'ep-3')] },
        ],
        links: [{ ...link('l-bundle', 'a-bundle', 'a-1'), sourceEpisodeId: 'ep-3' }],
      }),
  ],
  ['writeAssertion', (s) => s.writeAssertion(assertion('a-new'))],
  [
    'writeAssertion (superseding)',
    (s) => s.writeAssertion({ ...assertion('a-next'), validFrom: 5, supersedesId: 'a-1' }),
  ],
  [
    'writeCitation',
    (s) => s.writeCitation({ id: 'c-late', assertionId: 'a-1', episodeId: 'ep-1', sourceRef: 'r', excerpt: 'x' }),
  ],
  ['writeLink', (s) => s.writeLink(link('l-new', 'a-1', 'a-2'))],
  ['advanced.closeAssertion', (s) => s.advanced.closeAssertion('a-2', { validUntil: 9 })],
  ['indexAssertion (supplied vector)', (s) => s.indexAssertion('a-1', new Float32Array([0, 1, 0, 0]))],
  ['indexAssertion (provider)', (s) => s.indexAssertion('a-2')],
  [
    'indexBatch',
    (s) => s.indexBatch([{ assertionId: 'a-1' }, { assertionId: 'a-2', embedding: new Float32Array([0, 0, 1, 0]) }]),
  ],
  ['reindexNamespace (staging-swap)', (s) => s.reindexNamespace(NS)],
  ['reindexNamespace (in-place)', (s) => s.reindexNamespace(NS, { strategy: 'in-place' })],
  ['rebuildFts', (s) => s.rebuildFts()],
  [
    'upgradeNamespaceToVector',
    async (s) => {
      await s.initNamespace('tx-vectorless');
      return s.upgradeNamespaceToVector('tx-vectorless', { embeddingDimension: DIM });
    },
  ],
  ['deleteNamespace', (s) => s.deleteNamespace(NS)],
  ['purgeErasedData', (s) => s.purgeErasedData()],
];

interface Traced {
  store: TragetiStore;
  db: Database.Database;
  statements: string[];
}

async function tracedStore(file = ':memory:'): Promise<Traced> {
  const statements: string[] = [];
  const db = new Database(file, {
    verbose: (sql) => {
      if (typeof sql === 'string') statements.push(sql.trim());
    },
  });
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const store = await TragetiStore.create({
    database: db,
    namespace: NS,
    embeddingDimension: DIM,
    embeddingProvider: provider,
  });
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'one' });
  await store.writeAssertion(assertion('a-1'));
  await store.writeAssertion(assertion('a-2'));
  statements.length = 0;
  return { store, db, statements };
}

const WRITE = /^(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i;

/**
 * Walk a statement trace. Returns every write that ran outside a transaction
 * and every transaction that did not start with BEGIN IMMEDIATE.
 */
function violations(statements: string[]): string[] {
  const found: string[] = [];
  let depth = 0;
  for (const sql of statements) {
    if (/^BEGIN\b/i.test(sql)) {
      if (!/^BEGIN IMMEDIATE\b/i.test(sql)) found.push(`deferred transaction: ${sql}`);
      depth = 1;
    } else if (/^(COMMIT|ROLLBACK)\b/i.test(sql) && !/^ROLLBACK TO\b/i.test(sql)) {
      depth = 0;
    } else if (WRITE.test(sql) && depth === 0) {
      found.push(`write outside a transaction: ${sql.slice(0, 80)}`);
    }
  }
  return found;
}

describe('every mutator writes inside an immediate transaction (TRG-T2-013)', () => {
  it('the trace checker itself flags a deferred transaction and a bare write', () => {
    expect(violations(['BEGIN', 'INSERT INTO t VALUES (1)', 'COMMIT'])).toHaveLength(1);
    expect(violations(['INSERT INTO t VALUES (1)'])).toHaveLength(1);
    expect(violations(['BEGIN IMMEDIATE', 'INSERT INTO t VALUES (1)', 'COMMIT', 'SELECT 1'])).toEqual([]);
  });

  for (const [name, run] of MUTATORS) {
    it(name, async () => {
      const { store, db, statements } = await tracedStore();
      await run(store);
      expect(
        statements.some((sql) => WRITE.test(sql)),
        'the call must actually write',
      ).toBe(true);
      expect(violations(statements)).toEqual([]);
      await store.close();
      db.close();
    });
  }
});

describe('a busy database is reported as STORE_BUSY (TRG-T2-015)', () => {
  for (const [name, run] of MUTATORS.filter(([n]) => n !== 'purgeErasedData')) {
    it(`${name}: no untyped SQLITE_BUSY escapes, and nothing is written`, async () => {
      const file = tempFile();
      const { store, db } = await tracedStore(file);
      db.pragma('busy_timeout = 20');
      const before = db.prepare('SELECT total_changes() AS c').get() as { c: number };

      const other = new Database(file);
      other.exec('BEGIN IMMEDIATE'); // another connection holds the write lock
      let caught: unknown;
      try {
        await run(store);
      } catch (err) {
        caught = err;
      }
      other.exec('ROLLBACK');
      other.close();

      expect(caught).toBeInstanceOf(StoreBusyError);
      expect(caught).toMatchObject({ code: ErrorCode.STORE_BUSY, sqliteCode: 'SQLITE_BUSY' });
      expect(db.prepare('SELECT total_changes() AS c').get()).toEqual(before);

      // The same call succeeds once the lock is free.
      await expect(run(store)).resolves.not.toThrow();
      await store.close();
      db.close();
    });
  }
});

describe('the namespace-lock check shares the write transaction (TRG-T2-014)', () => {
  it('a lock that another connection is committing is never missed', async () => {
    const file = tempFile();
    const { store, db } = await tracedStore(file);
    db.pragma('busy_timeout = 20');

    // Another process starts a namespace operation: it holds the write lock
    // and has inserted its lock row, but has not committed yet.
    const other = new Database(file);
    other.exec('BEGIN IMMEDIATE');
    const now = new Date().toISOString();
    other
      .prepare(
        'INSERT INTO trageti_namespace_locks (namespace, operation, owner, acquired_at, heartbeat_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(NS, 'reindexNamespace', 'other-process', now, now);

    // While that transaction is open the write cannot slip through: this
    // connection cannot even run its lock check, because the check is inside
    // the write transaction and the write lock is taken.
    await expect(store.writeAssertion(assertion('a-racing'))).rejects.toMatchObject({ code: ErrorCode.STORE_BUSY });

    other.exec('COMMIT');
    // Once committed, the lock is seen and the write is refused for the right reason.
    await expect(store.writeAssertion(assertion('a-racing'))).rejects.toMatchObject({
      code: ErrorCode.NAMESPACE_OPERATION_LOCKED,
    });
    expect(db.prepare('SELECT COUNT(*) AS c FROM trageti_assertions WHERE id = ?').get('a-racing')).toEqual({ c: 0 });

    other.prepare('DELETE FROM trageti_namespace_locks WHERE owner = ?').run('other-process');
    other.close();
    await expect(store.writeAssertion(assertion('a-racing'))).resolves.toMatchObject({ id: 'a-racing' });
    await store.close();
    db.close();
  });

  it('a mutation inside a host transaction joins it and rolls back with it', async () => {
    const { store, db } = await tracedStore();
    db.exec('BEGIN IMMEDIATE');
    await store.writeAssertion(assertion('a-in-host-tx'));
    expect(db.inTransaction).toBe(true);
    db.exec('ROLLBACK');
    expect(db.prepare('SELECT COUNT(*) AS c FROM trageti_assertions WHERE id = ?').get('a-in-host-tx')).toEqual({
      c: 0,
    });

    db.exec('BEGIN IMMEDIATE');
    await store.writeAssertion(assertion('a-in-host-tx'));
    db.exec('COMMIT');
    expect(db.prepare('SELECT COUNT(*) AS c FROM trageti_assertions WHERE id = ?').get('a-in-host-tx')).toEqual({
      c: 1,
    });
    await store.close();
    db.close();
  });

  it('a failed mutation inside a host transaction rolls back only its own work', async () => {
    const { store, db } = await tracedStore();
    db.exec('BEGIN IMMEDIATE');
    await store.writeAssertion(assertion('a-kept'));
    await expect(
      store.writeAssertion({ ...assertion('a-bad'), sourceEpisodeId: 'missing-episode' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    db.exec('COMMIT');
    expect(db.prepare("SELECT id FROM trageti_assertions WHERE id IN ('a-kept', 'a-bad')").all()).toEqual([
      { id: 'a-kept' },
    ]);
    await store.close();
    db.close();
  });
});
