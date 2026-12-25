import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TragetiStore } from '../../src/index.js';

/**
 * A connection the host opened belongs to the host (owner decision D-16).
 *
 * `TragetiStore.create()` must not change its journal mode, busy timeout or
 * temp store, and must not load an extension into it, unless the host asks
 * for preparation by passing `prepare`. The one setting trageti requires,
 * foreign-key enforcement, is turned on by the connection verifier.
 */
const NS = 'host-handle';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-host-handle-'));
  dirs.push(dir);
  return join(dir, 'store.db');
}

function settings(db: Database.Database) {
  return {
    journalMode: db.pragma('journal_mode', { simple: true }),
    busyTimeout: db.pragma('busy_timeout', { simple: true }),
    tempStore: db.pragma('temp_store', { simple: true }),
  };
}

function sqliteVecLoaded(db: Database.Database): boolean {
  try {
    db.prepare('SELECT vec_version()').get();
    return true;
  } catch {
    return false;
  }
}

describe('TragetiStore.create with a host-opened connection', () => {
  it('leaves journal mode, busy timeout and temp store as the host set them, and loads no extension', async () => {
    const db = new Database(tempFile());
    db.pragma('journal_mode = DELETE');
    db.pragma('busy_timeout = 1234');
    db.pragma('temp_store = FILE');
    const before = settings(db);
    expect(before).toEqual({ journalMode: 'delete', busyTimeout: 1234, tempStore: 1 });

    const store = await TragetiStore.create({ database: db, namespace: NS });
    expect(settings(db)).toEqual(before);
    expect(sqliteVecLoaded(db)).toBe(false);

    // The store still works: a vectorless namespace needs none of them.
    await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'e' });
    await store.close();
    expect(settings(db)).toEqual(before);
    db.close();
  });

  it('turns on foreign-key enforcement, the one setting trageti requires', async () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');
    const store = await TragetiStore.create({ database: db, namespace: NS });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    await store.close();
    db.close();
  });

  it('prepares the connection when the host asks for it with `prepare`', async () => {
    const db = new Database(tempFile());
    db.pragma('journal_mode = DELETE');
    const store = await TragetiStore.create({ database: db, namespace: NS, prepare: { busyTimeoutMs: 777 } });
    expect(settings(db)).toEqual({ journalMode: 'wal', busyTimeout: 777, tempStore: 2 });
    expect(sqliteVecLoaded(db)).toBe(true);
    await store.close();
    db.close();
  });

  it('a vector namespace on an unprepared host connection reports the missing extension, not a raw error', async () => {
    const db = new Database(':memory:');
    const store = await TragetiStore.create({ database: db, namespace: NS, embeddingDimension: 4 });
    await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'e' });
    await store.writeAssertion({
      id: 'a-1',
      namespace: NS,
      type: 'fact',
      content: 'c',
      validFrom: 1,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      citations: [{ id: 'c-1', episodeId: 'ep-1', sourceRef: 'r', excerpt: 'x' }],
    });
    await expect(store.indexAssertion('a-1', new Float32Array([1, 0, 0, 0]))).rejects.toMatchObject({
      code: 'MISSING_PEER_DEPENDENCY',
    });
    await store.close();
    db.close();
  });
});

describe('TragetiStore.create with a path', () => {
  it('applies the default preparation to the database it opens', async () => {
    const file = tempFile();
    const store = await TragetiStore.create({ database: file, namespace: NS });
    await store.close();
    // Journal mode is stored in the file, so a fresh connection sees it.
    const check = new Database(file);
    expect(check.pragma('journal_mode', { simple: true })).toBe('wal');
    check.close();
  });
});
