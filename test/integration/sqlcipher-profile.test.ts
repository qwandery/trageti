import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockEmbeddingProvider } from '../../src/defaults/providers/MockEmbeddingProvider.js';
import { NoopLogger } from '../../src/internal/logger.js';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { SQLCIPHER_TEST_KEY, applyCipherKey, cipherDatabaseConstructor } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * SQLCipher compatibility profile (TRG-T2-022, INV-10).
 *
 * The host opens and keys the connection with a SQLCipher-capable driver
 * (`better-sqlite3-multiple-ciphers`) and passes the open handle to trageti,
 * which never sees the key. These tests run on file-backed keyed databases
 * (SQLCipher cannot key an in-memory database) and compare against the plain
 * driver on the same data. They do not skip: the fork is a devDependency, so a
 * missing install fails the suite loudly.
 */
const NS = 'profile';
const DIM = 8;
const CANARY = 'ZEPHYR-CANARY-4417-plaintext-marker';
const OTHER_KEY = 'a-different-synthetic-key-0002';
const NEW_KEY = 'rekeyed-synthetic-key-0003';

const CONTENTS: readonly string[] = [
  'The patient reports improved sleep after the evening routine changed.',
  `Session note mentions ${CANARY} for tracing purposes only.`,
  'Medication schedule was reviewed and the dosage remained unchanged.',
  'The client described a stressful week at work and strained family dinners.',
  'Breathing exercises reduced reported anxiety before public speaking.',
  'Sleep diary shows later bedtimes on weekends and earlier wake times.',
  'Goal for next session is a graded exposure plan for crowded places.',
  'Family history was discussed, including anxiety and sleep difficulties.',
  'The therapist suggested a daily walk to support mood and sleep.',
  'Homework review: thought records were completed on four of seven days.',
];

type Handle = { db: DatabaseType; path: string };

const dirs: string[] = [];
const handles: DatabaseType[] = [];

function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-sqlcipher-profile-'));
  dirs.push(dir);
  return dir;
}

function track(db: DatabaseType): DatabaseType {
  handles.push(db);
  return db;
}

function openPlain(path: string): DatabaseType {
  const db = track(new Database(path));
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

function openKeyed(path: string, key: string = SQLCIPHER_TEST_KEY): DatabaseType {
  const Cipher = cipherDatabaseConstructor();
  const db = track(new Cipher(path));
  applyCipherKey(db, key);
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

async function seed(db: DatabaseType): Promise<TragetiStore> {
  const store = await TragetiStore.create({
    database: db,
    requireHostHandle: true,
    namespace: NS,
    embeddingDimension: DIM,
    embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
    logger: new NoopLogger(),
  });
  await store.writeEpisode({
    id: 'ep-1',
    namespace: NS,
    position: 1,
    occurredAt: '2024-01-01T00:00:00Z',
    type: 'session',
    content: 'Synthetic session transcript.',
  });
  for (const [i, content] of CONTENTS.entries()) {
    const id = `a-${String(i + 1)}`;
    await store.writeAssertion({
      id,
      namespace: NS,
      type: 'fact',
      content,
      validFrom: i + 1,
      validUntil: null,
      confidence: 0.5 + i / 20,
      sourceEpisodeId: 'ep-1',
      entityId: `e-${String(i % 3)}`,
      entityType: 'topic',
      citations: [citationFor(id, 'ep-1')],
    });
  }
  await store.indexBatch(CONTENTS.map((_, i) => ({ assertionId: `a-${String(i + 1)}` })));
  return store;
}

interface Golden {
  readonly name: string;
  readonly queryText: string;
  readonly retrievalStrategy: 'bm25' | 'vector' | 'hybrid';
  readonly temporalAnchor: number;
}

const GOLDEN: readonly Golden[] = [
  { name: 'bm25 sleep', queryText: 'sleep', retrievalStrategy: 'bm25', temporalAnchor: 10 },
  { name: 'bm25 anxiety (early anchor)', queryText: 'anxiety', retrievalStrategy: 'bm25', temporalAnchor: 5 },
  { name: 'bm25 canary', queryText: CANARY.split('-')[0] ?? CANARY, retrievalStrategy: 'bm25', temporalAnchor: 10 },
  { name: 'vector family', queryText: 'family dinners at home', retrievalStrategy: 'vector', temporalAnchor: 10 },
  { name: 'vector medication', queryText: 'medication dosage', retrievalStrategy: 'vector', temporalAnchor: 10 },
  { name: 'hybrid sleep anxiety', queryText: 'sleep and anxiety', retrievalStrategy: 'hybrid', temporalAnchor: 10 },
  {
    name: 'hybrid exposure',
    queryText: 'exposure plan crowded places',
    retrievalStrategy: 'hybrid',
    temporalAnchor: 7,
  },
];

async function runGolden(
  store: TragetiStore,
): Promise<Array<{ name: string; hits: Array<{ id: string; score: number }> }>> {
  const out: Array<{ name: string; hits: Array<{ id: string; score: number }> }> = [];
  for (const g of GOLDEN) {
    const res = await store.retrieve({
      namespace: NS,
      queryText: g.queryText,
      retrievalStrategy: g.retrievalStrategy,
      temporalAnchor: g.temporalAnchor,
      limit: 5,
    });
    out.push({ name: g.name, hits: res.results.map((r) => ({ id: r.id, score: r.score })) });
  }
  return out;
}

function rawBytes(dir: string, base: string): Buffer {
  // The database file plus any WAL/SHM siblings, concatenated.
  const parts = readdirSync(dir)
    .filter((f) => f === base || f.startsWith(`${base}-`))
    .map((f) => readFileSync(join(dir, f)));
  return Buffer.concat(parts);
}

let plainGolden: Awaited<ReturnType<typeof runGolden>>;

beforeAll(async () => {
  // Fails loudly if the fork is not installed.
  expect(typeof cipherDatabaseConstructor()).toBe('function');
  const dir = tmpDir();
  const db = openPlain(join(dir, 'plain-reference.db'));
  const store = await seed(db);
  plainGolden = await runGolden(store);
  await store.close();
  db.close();
});

afterEach(() => {
  while (handles.length > 0) {
    const db = handles.pop();
    try {
      if (db?.open === true) db.close();
    } catch {
      // Already closed by the test.
    }
  }
});

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

async function keyedFixture(): Promise<Handle & { store: TragetiStore }> {
  const dir = tmpDir();
  const path = join(dir, 'keyed.db');
  const db = openKeyed(path);
  const store = await seed(db);
  return { db, path, store };
}

describe('SQLCipher compatibility profile (TRG-T2-022)', () => {
  it('the reference golden queries return results (guards against vacuous comparisons)', () => {
    for (const g of plainGolden) expect(g.hits.length, g.name).toBeGreaterThan(0);
  });

  it('sqlite-vec loads on a keyed file and vec0 insert and KNN work', () => {
    const db = openKeyed(join(tmpDir(), 'vec.db'));
    expect((db.prepare('SELECT vec_version() AS v').get() as { v: string }).v).toMatch(/^v?\d/);
    db.exec('CREATE VIRTUAL TABLE v USING vec0(embedding float[4])');
    const insert = db.prepare('INSERT INTO v(rowid, embedding) VALUES (?, ?)');
    const vec = (a: number[]): Buffer => Buffer.from(new Float32Array(a).buffer);
    insert.run(1n, vec([1, 0, 0, 0]));
    insert.run(2n, vec([0, 1, 0, 0]));
    insert.run(3n, vec([0.9, 0.1, 0, 0]));
    const rows = db
      .prepare('SELECT rowid, distance FROM v WHERE embedding MATCH ? AND k = 2 ORDER BY distance')
      .all(vec([1, 0, 0, 0])) as Array<{ rowid: number; distance: number }>;
    expect(rows.map((r) => r.rowid)).toEqual([1, 3]);
    expect(rows[0]?.distance).toBe(0);
  });

  it('FTS5 works on a keyed file', () => {
    const db = openKeyed(join(tmpDir(), 'fts.db'));
    db.exec("CREATE VIRTUAL TABLE f USING fts5(body); INSERT INTO f(body) VALUES ('alpha beta'), ('gamma delta')");
    const rows = db.prepare("SELECT rowid FROM f WHERE f MATCH 'gamma'").all() as Array<{ rowid: number }>;
    expect(rows.map((r) => r.rowid)).toEqual([2]);
  });

  it('WAL mode holds on a keyed file, including after trageti initialises the schema', async () => {
    const { db, path, store } = await keyedFixture();
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('cipher', { simple: true })).toBe('sqlcipher');
    expect(readdirSync(join(path, '..')).some((f) => f.endsWith('-wal'))).toBe(true);
    await store.close();
  });

  it('golden retrieval queries return results identical to the plain driver', async () => {
    const { store } = await keyedFixture();
    const keyedGolden = await runGolden(store);
    expect(keyedGolden).toEqual(plainGolden);
    await store.close();
  });

  it('PRAGMA rekey then reopen with the new key preserves retrieval results', async () => {
    const { db, path, store } = await keyedFixture();
    await store.close();
    // Host-side key rotation; trageti is not involved.
    db.pragma(`rekey = '${NEW_KEY}'`);
    db.close();

    const reopened = openKeyed(path, NEW_KEY);
    const store2 = await TragetiStore.create({
      database: reopened,
      requireHostHandle: true,
      namespace: NS,
      embeddingDimension: DIM,
      embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
      logger: new NoopLogger(),
    });
    expect(await runGolden(store2)).toEqual(plainGolden);
    await store2.close();
    reopened.close();

    // The old key no longer opens the database.
    expect(() => openKeyed(path, SQLCIPHER_TEST_KEY)).toThrow(/not a database|encrypted/i);
  });

  it('the Node backup() wrapper does not support a keyed source (documented limitation of the tested driver)', async () => {
    const { db, store } = await keyedFixture();
    await store.close();
    // better-sqlite3-multiple-ciphers 13.2.0 opens the backup target without the key,
    // so SQLite refuses to copy an encrypted source into it. If a future driver version
    // supports this, this test fails and the profile guide must be updated.
    await expect(db.backup(join(tmpDir(), 'wrapper-backup.db'))).rejects.toThrow(
      /incompatible source and target databases/,
    );
    db.close();
  });

  it('a VACUUM INTO copy of the keyed database retrieves identically with the key and is unreadable without it or with a wrong key', async () => {
    const { db, path, store } = await keyedFixture();
    await store.close();
    const copyPath = join(tmpDir(), 'copy.db');
    db.exec(`VACUUM INTO '${copyPath}'`);
    db.close();

    const rawCopy = readFileSync(copyPath);
    expect(rawCopy.length).toBeGreaterThan(0);
    expect(rawCopy.includes(Buffer.from(CANARY)), 'copy must not hold the canary in plaintext').toBe(false);
    expect(rawCopy.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');

    // With the right key: identical retrieval.
    const withKey = openKeyed(copyPath);
    const copyStore = await TragetiStore.create({
      database: withKey,
      requireHostHandle: true,
      namespace: NS,
      embeddingDimension: DIM,
      embeddingProvider: new MockEmbeddingProvider({ dimension: DIM }),
      logger: new NoopLogger(),
    });
    expect(await runGolden(copyStore)).toEqual(plainGolden);
    await copyStore.close();
    withKey.close();

    // Without a key.
    const Cipher = cipherDatabaseConstructor();
    const keyless = track(new Cipher(copyPath));
    expect(() => keyless.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(/not a database|encrypted/i);
    keyless.close();

    // With a wrong key (the first statement after keying fails).
    expect(() => openKeyed(copyPath, OTHER_KEY)).toThrow(/not a database|encrypted/i);
    expect(path).not.toBe(copyPath);
  });

  it('raw bytes of the keyed file hold no plaintext canary, while the plain driver file does', async () => {
    const keyedDir = tmpDir();
    const keyedDb = openKeyed(join(keyedDir, 'keyed.db'));
    const keyedStore = await seed(keyedDb);
    await keyedStore.close();
    keyedDb.pragma('wal_checkpoint(TRUNCATE)');
    keyedDb.close();

    const plainDir = tmpDir();
    const plainDb = openPlain(join(plainDir, 'plain.db'));
    const plainStore = await seed(plainDb);
    await plainStore.close();
    plainDb.pragma('wal_checkpoint(TRUNCATE)');
    plainDb.close();

    const needle = Buffer.from(CANARY);
    const plainBytes = rawBytes(plainDir, 'plain.db');
    const keyedBytes = rawBytes(keyedDir, 'keyed.db');
    expect(plainBytes.length).toBeGreaterThan(0);
    expect(keyedBytes.length).toBeGreaterThan(0);
    expect(plainBytes.includes(needle), 'the control (plain driver) must contain the canary').toBe(true);
    expect(keyedBytes.includes(needle), 'keyed database must not contain the canary').toBe(false);
  });

  it('requireHostHandle refuses a path, so a keyed deployment cannot silently write in the clear', async () => {
    const dir = tmpDir();
    await expect(
      TragetiStore.create({ database: join(dir, 'oops.db'), requireHostHandle: true, namespace: NS }),
    ).rejects.toThrow(/host/i);
    expect(readdirSync(dir)).toEqual([]);
  });
});
