import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { NoopLogger } from '../../src/internal/logger.js';

/**
 * Host-runner coexistence (TRG-T2-023, INV-04).
 *
 * A host application such as Cairn runs its own migration runner against the
 * same database file. trageti keeps its schema version in
 * `trageti_schema_version` and must never touch `PRAGMA user_version`, which a
 * host runner may own. This test applies a stand-in host runner and trageti's
 * migrations in both orders (and interleaved) and checks that both version
 * tables stay intact and correct, `user_version` is unchanged, host tables are
 * untouched, and re-opening is idempotent.
 */
const NS = 'host-ns';

interface HostMigration {
  version: number;
  description: string;
  sql: string;
}

const HOST_MIGRATIONS: readonly HostMigration[] = [
  {
    version: 1,
    description: 'host patients and notes',
    sql: `
      CREATE TABLE host_patients (id TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE host_notes (id INTEGER PRIMARY KEY, patient_id TEXT NOT NULL, body TEXT NOT NULL);
      INSERT INTO host_patients (id, label) VALUES ('p-1', 'Host Patient One');
      INSERT INTO host_notes (id, patient_id, body) VALUES (1, 'p-1', 'host-owned note');
    `,
  },
  {
    version: 2,
    description: 'host approvals extension table',
    sql: `
      CREATE TABLE host_assertion_approvals (assertion_id TEXT PRIMARY KEY, approved INTEGER NOT NULL);
      INSERT INTO host_assertion_approvals (assertion_id, approved) VALUES ('a-host', 1);
    `,
  },
];

/** A tiny host runner with its own version table that also owns `PRAGMA user_version`. */
class HostRunner {
  constructor(private readonly db: DatabaseType) {}

  /** Apply host migrations up to and including `target`; mirrors the version into user_version. */
  migrateTo(target: number): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS host_schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (datetime('now')),
        description TEXT NOT NULL
      )`);
    for (const migration of HOST_MIGRATIONS) {
      if (migration.version > target) continue;
      const applied = this.db.prepare('SELECT 1 FROM host_schema_migrations WHERE version = ?').get(migration.version);
      if (applied) continue;
      this.db.transaction(() => {
        this.db.exec(migration.sql);
        this.db
          .prepare('INSERT INTO host_schema_migrations (version, description) VALUES (?, ?)')
          .run(migration.version, migration.description);
      })();
      this.db.pragma(`user_version = ${String(migration.version)}`);
    }
  }
}

const tmpDirs: string[] = [];
const openDbs: DatabaseType[] = [];

function tmpDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-host-'));
  tmpDirs.push(dir);
  return join(dir, 'shared.db');
}

function openHostHandle(path: string): DatabaseType {
  const db = new Database(path);
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (!dir) continue;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* temp dir, safe to leak */
    }
  }
});

function userVersion(db: DatabaseType): number {
  return db.pragma('user_version', { simple: true }) as number;
}

interface VersionRow {
  version: number;
  applied_at: string;
  description: string;
}

function hostVersions(db: DatabaseType): VersionRow[] {
  return db.prepare<[], VersionRow>('SELECT * FROM host_schema_migrations ORDER BY version').all();
}

function tragetiVersions(db: DatabaseType): VersionRow[] {
  return db.prepare<[], VersionRow>('SELECT * FROM trageti_schema_version ORDER BY version').all();
}

function hostTableNames(db: DatabaseType): string[] {
  return db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'host\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all()
    .map((r) => r.name);
}

function hostTableState(db: DatabaseType): unknown {
  const schema = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE name LIKE 'host\\_%' ESCAPE '\\' ORDER BY name")
    .all();
  const data = hostTableNames(db).map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]);
  return { schema, data };
}

async function openTrageti(path: string): Promise<TragetiStore> {
  // A path makes the store open (and on close, close) its own handle.
  return TragetiStore.create({ database: path, namespace: NS, logger: new NoopLogger() });
}

async function useTrageti(path: string): Promise<{ schemaVersion: number }> {
  const store = await openTrageti(path);
  try {
    await store.writeEpisode({
      id: 'ep-host',
      namespace: NS,
      position: 1,
      occurredAt: '2024-01-01T00:00:00Z',
      type: 'document',
      content: 'host coexistence episode',
    });
    return { schemaVersion: await store.getCurrentSchemaVersion() };
  } finally {
    await store.close();
  }
}

function expectTragetiHead(db: DatabaseType): void {
  expect(tragetiVersions(db).map((r) => r.version)).toEqual([1, 2, 3]);
  expect(tragetiVersions(db).map((r) => r.description)).toEqual([
    'Baseline v0.3 schema',
    'Namespace operation locks and source-episode link index',
    'Namespace operation lock heartbeat timestamp',
  ]);
}

function expectHostIntact(db: DatabaseType, upTo: number): void {
  expect(hostVersions(db).map((r) => r.version)).toEqual(
    HOST_MIGRATIONS.filter((m) => m.version <= upTo).map((m) => m.version),
  );
  expect(hostVersions(db).map((r) => r.description)).toEqual(
    HOST_MIGRATIONS.filter((m) => m.version <= upTo).map((m) => m.description),
  );
  expect(db.prepare('SELECT label FROM host_patients WHERE id = ?').get('p-1')).toEqual({ label: 'Host Patient One' });
  expect(db.prepare('SELECT body FROM host_notes WHERE id = 1').get()).toEqual({ body: 'host-owned note' });
  if (upTo >= 2) {
    expect(db.prepare('SELECT approved FROM host_assertion_approvals WHERE assertion_id = ?').get('a-host')).toEqual({
      approved: 1,
    });
  }
}

describe('host migration runner coexists with trageti migrations', () => {
  it('host first, then trageti: both version tables intact, user_version untouched', async () => {
    const path = tmpDbPath();
    const host = openHostHandle(path);
    new HostRunner(host).migrateTo(2);
    expect(userVersion(host)).toBe(2);
    const hostVersionsBefore = hostVersions(host);
    const hostStateBefore = hostTableState(host);
    host.close();
    openDbs.pop();

    const result = await useTrageti(path);
    expect(result.schemaVersion).toBe(3);

    const db = openHostHandle(path);
    expect(userVersion(db)).toBe(2);
    expectTragetiHead(db);
    expectHostIntact(db, 2);
    expect(hostVersions(db)).toEqual(hostVersionsBefore); // applied_at timestamps unchanged too
    expect(hostTableState(db)).toEqual(hostStateBefore);
    expect(hostTableNames(db)).toEqual([
      'host_assertion_approvals',
      'host_notes',
      'host_patients',
      'host_schema_migrations',
    ]);
  });

  it('trageti first, then host: both version tables intact, trageti rows survive', async () => {
    const path = tmpDbPath();
    const first = await useTrageti(path);
    expect(first.schemaVersion).toBe(3);

    const probe = openHostHandle(path);
    expect(userVersion(probe)).toBe(0); // trageti alone leaves user_version at its default
    const tragetiVersionsBefore = tragetiVersions(probe);
    probe.close();
    openDbs.pop();

    const host = openHostHandle(path);
    new HostRunner(host).migrateTo(2);
    expect(userVersion(host)).toBe(2);
    expectTragetiHead(host);
    expect(tragetiVersions(host)).toEqual(tragetiVersionsBefore);
    expectHostIntact(host, 2);
    expect(host.prepare('SELECT content FROM trageti_episodes WHERE id = ?').get('ep-host')).toEqual({
      content: 'host coexistence episode',
    });
  });

  it('interleaved: host v1, trageti, host v2 keeps every version table and user_version correct', async () => {
    const path = tmpDbPath();
    const host = openHostHandle(path);
    const runner = new HostRunner(host);
    runner.migrateTo(1);
    expect(userVersion(host)).toBe(1);
    host.close();
    openDbs.pop();

    await useTrageti(path);

    const host2 = openHostHandle(path);
    expect(userVersion(host2)).toBe(1); // trageti did not move it
    new HostRunner(host2).migrateTo(2);
    expect(userVersion(host2)).toBe(2);
    expectTragetiHead(host2);
    expectHostIntact(host2, 2);
  });

  it('trageti never changes user_version, whatever value the host set, around create and init', async () => {
    for (const hostValue of [0, 1, 7, 2147483647]) {
      const path = tmpDbPath();
      const host = openHostHandle(path);
      host.pragma(`user_version = ${String(hostValue)}`);
      host.close();
      openDbs.pop();

      const store = await openTrageti(path);
      await store.init(); // an explicit second init must not touch it either
      await store.close();

      const db = openHostHandle(path);
      expect(userVersion(db), `host user_version ${String(hostValue)}`).toBe(hostValue);
      expectTragetiHead(db);
    }
  });

  it('shared handle: a store wrapping the host connection leaves user_version and host tables alone', async () => {
    const path = tmpDbPath();
    const db = openHostHandle(path);
    new HostRunner(db).migrateTo(2);
    const before = userVersion(db);
    const hostStateBefore = hostTableState(db);

    const store = await TragetiStore.create({ database: db, namespace: NS, logger: new NoopLogger() });
    expect(userVersion(db)).toBe(before);
    await store.close(); // caller owns the handle, so it must remain open
    expect(db.open).toBe(true);

    expect(userVersion(db)).toBe(before);
    expect(hostTableState(db)).toEqual(hostStateBefore);
    expectTragetiHead(db);
  });

  it('re-opening in either order is idempotent for both runners', async () => {
    const path = tmpDbPath();
    const host = openHostHandle(path);
    new HostRunner(host).migrateTo(2);
    host.close();
    openDbs.pop();
    await useTrageti(path);

    const db = openHostHandle(path);
    const tragetiBefore = tragetiVersions(db);
    const hostBefore = hostVersions(db);
    const hostStateBefore = hostTableState(db);
    new HostRunner(db).migrateTo(2); // host re-run is a no-op
    db.close();
    openDbs.pop();

    const reopened = await openTrageti(path); // trageti re-open is a no-op
    expect(await reopened.getCurrentSchemaVersion()).toBe(3);
    await reopened.close();

    const final = openHostHandle(path);
    expect(tragetiVersions(final)).toEqual(tragetiBefore);
    expect(hostVersions(final)).toEqual(hostBefore);
    expect(hostTableState(final)).toEqual(hostStateBefore);
    expect(userVersion(final)).toBe(2);
    expect(final.pragma('foreign_key_check')).toEqual([]);
    expect(final.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  });
});
