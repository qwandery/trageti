import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { SchemaExtensions } from '../../src/domain/types.js';

/**
 * Erasure of a namespace (TRG-T2-009, TRG-T2-035, TRG-T2-036; amendment A-20;
 * owner decisions D-09 and D-10).
 *
 * A host that keeps one namespace per data subject relies on `deleteNamespace`
 * for erasure requests. These tests check both layers: no row may remain, and
 * after `purgeErasedData()` no byte of the erased content may remain in the
 * database file or its write-ahead log.
 */
const VICTIM = 'subject-victim';
const OTHER = 'subject-other';
const DIM = 4;

// Distinctive single tokens, so they survive tokenisation intact in the
// full-text index and can be found by a byte scan.
const CANARY = {
  episode: 'zqxepisodecanary7781',
  assertion: 'zqxassertioncanary4402',
  excerpt: 'zqxexcerptcanary9913',
  extension: 'zqxextensioncanary3350',
};
const SURVIVOR = 'zqxsurvivorcontent6628';

const SCHEMA: SchemaExtensions = {
  columns: [{ table: 'trageti_assertions', column: 'label', definition: 'TEXT' }],
  tables: [
    {
      tableName: 'approvals',
      createSQL:
        'CREATE TABLE IF NOT EXISTS approvals (assertion_id TEXT NOT NULL, ns TEXT NOT NULL, note TEXT, PRIMARY KEY (assertion_id, ns))',
      referencesNamespace: true,
      namespaceColumn: 'ns',
      assertionIdColumn: 'assertion_id',
    },
    {
      tableName: 'annotations',
      createSQL: 'CREATE TABLE IF NOT EXISTS annotations (assertion_id TEXT NOT NULL, body TEXT)',
      referencesNamespace: false,
      assertionIdColumn: 'assertion_id',
    },
  ],
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openFileDb(file: string): Database.Database {
  const db = new Database(file);
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

async function seededFileStore(): Promise<{ store: TragetiStore; db: Database.Database; file: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-erasure-'));
  dirs.push(dir);
  const file = join(dir, 'store.db');
  const db = openFileDb(file);
  const store = await TragetiStore.create({
    database: db,
    namespace: VICTIM,
    embeddingDimension: DIM,
    schemaExtensions: SCHEMA,
  });
  await store.initNamespace(OTHER, { embeddingDimension: DIM });

  const seed = async (ns: string, text: { episode: string; assertion: string; excerpt: string; label: string }) => {
    await store.writeEpisode({
      id: `${ns}:ep`,
      namespace: ns,
      position: 1,
      occurredAt: '',
      type: 'doc',
      content: text.episode,
    });
    for (const n of [1, 2]) {
      const id = `${ns}:a${String(n)}`;
      await store.writeAssertion({
        id,
        namespace: ns,
        type: 'fact',
        content: `${text.assertion} number ${String(n)}`,
        validFrom: n,
        confidence: 1,
        sourceEpisodeId: `${ns}:ep`,
        citations: [{ id: `${id}:c`, episodeId: `${ns}:ep`, sourceRef: 'ref', excerpt: text.excerpt }],
        extensions: { label: text.label },
      });
      await store.indexAssertion(id, new Float32Array([1, 0.1 * n, 0, 0]));
      db.prepare('INSERT INTO approvals (assertion_id, ns, note) VALUES (?, ?, ?)').run(id, ns, text.label);
      db.prepare('INSERT INTO annotations (assertion_id, body) VALUES (?, ?)').run(id, text.label);
    }
    await store.writeLink({
      id: `${ns}:l-internal`,
      namespace: ns,
      fromId: `${ns}:a1`,
      toId: `${ns}:a2`,
      linkType: 'related',
      validFrom: 2,
      validUntil: null,
      sourceEpisodeId: `${ns}:ep`,
    });
  };
  await seed(VICTIM, {
    episode: CANARY.episode,
    assertion: CANARY.assertion,
    excerpt: CANARY.excerpt,
    label: CANARY.extension,
  });
  await seed(OTHER, { episode: SURVIVOR, assertion: SURVIVOR, excerpt: SURVIVOR, label: SURVIVOR });

  // Links that cross the namespace boundary in both directions.
  await store.writeLink({
    id: 'cross-inbound',
    namespace: OTHER,
    fromId: `${OTHER}:a1`,
    toId: `${VICTIM}:a1`,
    linkType: 'related',
    validFrom: 2,
    validUntil: null,
    sourceEpisodeId: `${OTHER}:ep`,
  });
  await store.writeLink({
    id: 'cross-outbound',
    namespace: VICTIM,
    fromId: `${VICTIM}:a2`,
    toId: `${OTHER}:a2`,
    linkType: 'related',
    validFrom: 2,
    validUntil: null,
    sourceEpisodeId: `${VICTIM}:ep`,
  });
  return { store, db, file };
}

/** Which canaries appear anywhere in the database file or its WAL. */
function canariesOnDisk(file: string): string[] {
  const haystacks = [file, `${file}-wal`].filter((f) => existsSync(f)).map((f) => readFileSync(f));
  return Object.values(CANARY).filter((canary) =>
    haystacks.some((bytes) => bytes.includes(Buffer.from(canary, 'utf8'))),
  );
}

function count(db: Database.Database, sql: string, ...params: unknown[]): number {
  return (db.prepare(sql).get(...params) as { c: number }).c;
}

describe('deleteNamespace leaves no row behind (TRG-T2-009)', () => {
  it('removes every row, index entry and table that belongs to the namespace', async () => {
    const { store, db } = await seededFileStore();
    const vecTable = (
      db.prepare('SELECT embedding_table AS t FROM trageti_namespaces WHERE namespace = ?').get(VICTIM) as { t: string }
    ).t;
    // A lock row left by a crashed operation long ago: stale, so it does not block.
    const longAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    db.prepare(
      'INSERT INTO trageti_namespace_locks (namespace, operation, owner, acquired_at, heartbeat_at) VALUES (?, ?, ?, ?, ?)',
    ).run(VICTIM, 'reindexNamespace', 'crashed-owner', longAgo, longAgo);

    const result = await store.deleteNamespace(VICTIM, { cascade: true });
    expect(result).toEqual({
      namespace: VICTIM,
      // 2 internal-table links + inbound + outbound = 3 link rows for the victim;
      // 2 approvals + 2 annotations = 4 extension rows.
      deleted: { episodes: 1, assertions: 2, citations: 2, links: 3, extensionRows: 4 },
      physicalCleanupPending: true,
    });

    const like = `${VICTIM}:%`;
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_namespaces WHERE namespace = ?', VICTIM)).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_episodes WHERE namespace = ? OR id LIKE ?', VICTIM, like)).toBe(
      0,
    );
    expect(
      count(db, 'SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace = ? OR id LIKE ?', VICTIM, like),
    ).toBe(0);
    expect(
      count(
        db,
        'SELECT COUNT(*) AS c FROM trageti_citations WHERE assertion_id LIKE ? OR episode_id LIKE ?',
        like,
        like,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        'SELECT COUNT(*) AS c FROM trageti_links WHERE namespace = ? OR from_id LIKE ? OR to_id LIKE ? OR source_episode_id LIKE ?',
        VICTIM,
        like,
        like,
        like,
      ),
    ).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_namespace_locks WHERE namespace = ?', VICTIM)).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS c FROM approvals WHERE ns = ? OR assertion_id LIKE ?', VICTIM, like)).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS c FROM annotations WHERE assertion_id LIKE ?', like)).toBe(0);
    // The vec0 table and its shadow tables are gone.
    expect(count(db, 'SELECT COUNT(*) AS c FROM sqlite_master WHERE name LIKE ?', `${vecTable}%`)).toBe(0);
    // The full-text index no longer answers for the erased content.
    expect(
      count(db, 'SELECT COUNT(*) AS c FROM trageti_fulltext WHERE trageti_fulltext MATCH ?', CANARY.assertion),
    ).toBe(0);
    await store.close();
    db.close();
  });

  it('leaves the other namespace intact and retrievable', async () => {
    const { store, db } = await seededFileStore();
    await store.deleteNamespace(VICTIM, { cascade: true });
    await store.purgeErasedData();

    expect((await store.getAssertions(OTHER)).map((a) => a.id).sort()).toEqual([`${OTHER}:a1`, `${OTHER}:a2`]);
    const { results } = await store.retrieve({
      namespace: OTHER,
      queryText: SURVIVOR,
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      temporalAnchor: 10,
    });
    expect(results.map((r) => r.id).sort()).toEqual([`${OTHER}:a1`, `${OTHER}:a2`]);
    expect(count(db, 'SELECT COUNT(*) AS c FROM approvals WHERE ns = ?', OTHER)).toBe(2);
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_links WHERE namespace = ?', OTHER)).toBe(1);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    await store.close();
    db.close();
  });

  it('requires cascade when a table declares an assertionIdColumn, and deletes nothing without it', async () => {
    const { store, db } = await seededFileStore();
    await expect(store.deleteNamespace(VICTIM)).rejects.toMatchObject({ code: 'REFERENCED_EXTENSION_TABLE' });
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace = ?', VICTIM)).toBe(2);
    await store.close();
    db.close();
  });

  it('a live operation lock blocks erasure; nothing is deleted (decision D-10)', async () => {
    const { store, db } = await seededFileStore();
    const now = new Date().toISOString();
    db.prepare(
      'INSERT INTO trageti_namespace_locks (namespace, operation, owner, acquired_at, heartbeat_at) VALUES (?, ?, ?, ?, ?)',
    ).run(VICTIM, 'reindexNamespace', 'live-owner', now, now);
    await expect(store.deleteNamespace(VICTIM, { cascade: true })).rejects.toMatchObject({
      code: ErrorCode.NAMESPACE_OPERATION_LOCKED,
    });
    expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace = ?', VICTIM)).toBe(2);
    await store.close();
    db.close();
  });
});

describe('extension tables that cannot be cleaned (TRG-T2-036)', () => {
  it('init rejects referencesNamespace without a namespaceColumn', async () => {
    await expect(
      TragetiStore.create({
        database: new Database(':memory:'),
        namespace: VICTIM,
        schemaExtensions: {
          tables: [
            {
              tableName: 'orphans',
              createSQL: 'CREATE TABLE IF NOT EXISTS orphans (x TEXT)',
              referencesNamespace: true,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'SCHEMA_EXTENSION_ERROR' });
  });

  it('deleteNamespace refuses, before deleting anything, if such a table appears after init', async () => {
    const { store, db } = await seededFileStore();
    // Simulate a host that mutates its options object after init.
    const approvals = SCHEMA.tables?.find((t) => t.tableName === 'approvals');
    if (!approvals) throw new Error('fixture table missing');
    const savedNamespaceColumn = approvals.namespaceColumn;
    const savedAssertionIdColumn = approvals.assertionIdColumn;
    delete approvals.namespaceColumn;
    delete approvals.assertionIdColumn;
    try {
      await expect(store.deleteNamespace(VICTIM, { cascade: true })).rejects.toMatchObject({
        code: 'SCHEMA_EXTENSION_ERROR',
        message: expect.stringContaining('approvals') as unknown,
      });
      expect(count(db, 'SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace = ?', VICTIM)).toBe(2);
      expect(count(db, 'SELECT COUNT(*) AS c FROM approvals WHERE ns = ?', VICTIM)).toBe(2);
    } finally {
      if (savedNamespaceColumn !== undefined) approvals.namespaceColumn = savedNamespaceColumn;
      if (savedAssertionIdColumn !== undefined) approvals.assertionIdColumn = savedAssertionIdColumn;
    }
    await store.close();
    db.close();
  });
});

describe('physical remnants (TRG-T2-035)', () => {
  it('the scan finds every canary before erasure (the scan works)', async () => {
    const { store, db, file } = await seededFileStore();
    expect(canariesOnDisk(file).sort()).toEqual(Object.values(CANARY).sort());
    await store.close();
    db.close();
  });

  it('after deleteNamespace and purgeErasedData, no canary byte remains in the file or the WAL', async () => {
    const { store, db, file } = await seededFileStore();
    const result = await store.deleteNamespace(VICTIM, { cascade: true });
    expect(result.physicalCleanupPending).toBe(true);

    const purge = await store.purgeErasedData();
    expect(purge).toEqual({
      fullTextOptimized: true,
      vacuumed: false,
      walTruncated: true,
      journalMode: 'wal',
      complete: true,
    });
    expect(statSync(`${file}-wal`).size).toBe(0);
    expect(canariesOnDisk(file)).toEqual([]);
    // The survivor's content is still there: the scrub is targeted.
    expect(readFileSync(file).includes(Buffer.from(SURVIVOR, 'utf8'))).toBe(true);
    await store.close();
    db.close();
  });

  it('without purgeErasedData, erased content is still on disk (why the helper exists)', async () => {
    const { store, db, file } = await seededFileStore();
    await store.deleteNamespace(VICTIM, { cascade: true });
    expect(canariesOnDisk(file).length).toBeGreaterThan(0);
    await store.close();
    db.close();
  });

  it('reports an incomplete purge while another connection holds the log, and completes afterwards', async () => {
    const { store, db, file } = await seededFileStore();
    await store.deleteNamespace(VICTIM, { cascade: true });

    // Keep the test fast: the checkpoint waits up to busy_timeout for readers.
    db.pragma('busy_timeout = 50');
    const reader = new Database(file, { readonly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM trageti_assertions').get(); // pins a WAL snapshot
    const blocked = await store.purgeErasedData();
    expect(blocked).toMatchObject({ walTruncated: false, complete: false });
    reader.exec('COMMIT');
    reader.close();

    const done = await store.purgeErasedData();
    expect(done).toMatchObject({ walTruncated: true, complete: true });
    expect(canariesOnDisk(file)).toEqual([]);
    await store.close();
    db.close();
  });

  it('vacuum also scrubs content that was deleted without secure_delete', async () => {
    const { store, db, file } = await seededFileStore();
    // Content removed the way the host's own SQL, or an earlier version, would
    // remove it: an ordinary delete that leaves the bytes in freed pages.
    db.pragma('secure_delete = OFF');
    db.prepare('DELETE FROM annotations').run();
    db.prepare('DELETE FROM approvals').run();
    await store.deleteNamespace(VICTIM, { cascade: true });

    await store.purgeErasedData();
    // The rows trageti deleted are gone, but the host's plain deletes are not.
    expect(canariesOnDisk(file)).toEqual([CANARY.extension]);

    const purge = await store.purgeErasedData({ vacuum: true });
    expect(purge).toMatchObject({ vacuumed: true, complete: true });
    expect(canariesOnDisk(file)).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    await store.close();
    db.close();
  });

  it('refuses to run inside a transaction', async () => {
    const { store, db } = await seededFileStore();
    db.exec('BEGIN');
    await expect(store.purgeErasedData()).rejects.toMatchObject({ code: ErrorCode.PURGE_IN_TRANSACTION });
    db.exec('ROLLBACK');
    await store.close();
    db.close();
  });

  it("restores the host connection's secure_delete setting", async () => {
    const { store, db } = await seededFileStore();
    for (const setting of ['OFF', 'ON', 'FAST']) {
      db.pragma(`secure_delete = ${setting}`);
      const before = db.pragma('secure_delete', { simple: true });
      await store.purgeErasedData();
      expect(db.pragma('secure_delete', { simple: true })).toBe(before);
    }
    db.pragma('secure_delete = OFF');
    await store.deleteNamespace(VICTIM, { cascade: true });
    expect(db.pragma('secure_delete', { simple: true })).toBe(0);
    await store.close();
    db.close();
  });

  it('a database that is not in WAL mode has no log to scrub and reports complete', async () => {
    const db = new Database(':memory:');
    const store = await TragetiStore.create({ database: db, namespace: VICTIM });
    await expect(store.purgeErasedData()).resolves.toMatchObject({
      walTruncated: false,
      journalMode: 'memory',
      complete: true,
    });
    await store.close();
    db.close();
  });
});
