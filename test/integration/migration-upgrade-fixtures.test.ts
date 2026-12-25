import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openTestDb } from '../helpers/openTestDb.js';
import { MigrationRunner } from '../../src/db/migrations/runner.js';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { NoopLogger } from '../../src/internal/logger.js';

/**
 * Upgrade fixtures (TRG-T2-034, INV-04).
 *
 * Databases are built at schema v001, v002 and v003 by running only the first N
 * migrations through the real migration modules, then seeded with raw SQL that is
 * valid for that schema version. Opening them with `TragetiStore` migrates them to
 * head; every seeded row must survive field-by-field and retrieval must work.
 *
 * `MigrationRunner` can only apply the whole list, so `buildSchemaAt` drives the
 * real `Migration.up` functions itself and records them in `trageti_schema_version`
 * exactly as `runner.ts` does. A fidelity test proves that a database built this
 * way at head is schema-identical to one built by the real runner.
 */
const NS = 'ns-upgrade';
const HEAD = new MigrationRunner().getMigrations().at(-1)?.version ?? 0;

const openDbs: Database[] = [];

function openDb(): Database {
  const db = openTestDb();
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

/** Apply the first `version` migrations via the real modules and record them like runner.ts. */
function buildSchemaAt(db: Database, version: number): void {
  const runner = new MigrationRunner();
  runner.getCurrentVersion(db); // creates trageti_schema_version through the runner's own bootstrap
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const migration of runner.getMigrations().filter((m) => m.version <= version)) {
      migration.up(db);
      db.prepare('INSERT INTO trageti_schema_version (version, description) VALUES (?, ?)').run(
        migration.version,
        migration.description,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

interface Seed {
  namespaces: Record<string, unknown>[];
  episodes: Record<string, unknown>[];
  assertions: Record<string, unknown>[];
  citations: Record<string, unknown>[];
  links: Record<string, unknown>[];
}

const CREATED = '2023-12-31 23:59:59';

/** Columns here exist from v001 onward, so the same seed is valid at every version. */
const SEED: Seed = {
  namespaces: [
    {
      namespace: NS,
      embedding_dimension: null,
      embedding_table: null,
      created_at: CREATED,
      config: '{"note":"seeded"}',
    },
  ],
  episodes: [
    {
      id: 'ep-1',
      namespace: NS,
      position: 1,
      occurred_at: '2024-01-01T00:00:00Z',
      type: 'document',
      content: 'Lighthouse inspection notes from the first visit.',
      created_at: CREATED,
    },
    {
      id: 'ep-2',
      namespace: NS,
      position: 5.5,
      occurred_at: '2024-01-05T12:30:00Z',
      type: 'conversation',
      content: 'Lighthouse keeper reported a replaced lamp.',
      created_at: CREATED,
    },
  ],
  assertions: [
    {
      id: 'a-old',
      namespace: NS,
      type: 'fact',
      content: 'The lighthouse lamp is an old halogen unit.',
      valid_from: 1,
      valid_until: 5.5,
      confidence: 0.75,
      source_episode_id: 'ep-1',
      supersedes_id: null,
      entity_id: 'lamp',
      entity_type: 'equipment',
      created_at: CREATED,
    },
    {
      id: 'a-new',
      namespace: NS,
      type: 'fact',
      content: 'The lighthouse lamp is a modern LED unit.',
      valid_from: 5.5,
      valid_until: null,
      confidence: 1,
      source_episode_id: 'ep-2',
      supersedes_id: 'a-old',
      entity_id: 'lamp',
      entity_type: 'equipment',
      created_at: CREATED,
    },
    {
      id: 'a-other',
      namespace: NS,
      type: 'preference',
      content: 'The keeper prefers quiet mornings.',
      valid_from: 2,
      valid_until: null,
      confidence: 0.5,
      source_episode_id: 'ep-1',
      supersedes_id: null,
      entity_id: null,
      entity_type: null,
      created_at: CREATED,
    },
  ],
  citations: [
    {
      id: 'a-old:c0',
      assertion_id: 'a-old',
      episode_id: 'ep-1',
      source_ref: 'chunk:1',
      excerpt: 'old halogen unit',
      excerpt_start: '10',
      excerpt_end: '26',
      metadata: '{"page":3}',
      created_at: CREATED,
    },
    {
      id: 'a-new:c0',
      assertion_id: 'a-new',
      episode_id: 'ep-2',
      source_ref: 'chunk:2',
      excerpt: null,
      excerpt_start: null,
      excerpt_end: null,
      metadata: null,
      created_at: CREATED,
    },
    {
      id: 'a-other:c0',
      assertion_id: 'a-other',
      episode_id: 'ep-1',
      source_ref: 'chunk:3',
      excerpt: 'quiet mornings',
      excerpt_start: null,
      excerpt_end: null,
      metadata: null,
      created_at: CREATED,
    },
  ],
  links: [
    {
      id: 'l-1',
      namespace: NS,
      from_id: 'a-new',
      to_id: 'a-other',
      link_type: 'relates_to',
      valid_from: 5.5,
      valid_until: null,
      source_episode_id: 'ep-2',
      created_at: CREATED,
    },
  ],
};

const TABLES: ReadonlyArray<[keyof Seed, string]> = [
  ['namespaces', 'trageti_namespaces'],
  ['episodes', 'trageti_episodes'],
  ['assertions', 'trageti_assertions'],
  ['citations', 'trageti_citations'],
  ['links', 'trageti_links'],
];

function insertRows(db: Database, table: string, rows: Record<string, unknown>[]): void {
  for (const row of rows) {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `@${c}`).join(', ')})`).run(
      row,
    );
  }
}

/** Insert in foreign-key order; every statement is valid at schema v001. */
function seed(db: Database): void {
  for (const [key, table] of TABLES) insertRows(db, table, SEED[key]);
}

function readRows(db: Database, table: string): unknown[] {
  const key = table === 'trageti_namespaces' ? 'namespace' : 'id';
  return db.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all();
}

function sortedBy(rows: Record<string, unknown>[], key: string): Record<string, unknown>[] {
  return [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key])));
}

function schemaSnapshot(db: Database): unknown[] {
  return db
    .prepare(
      `SELECT type, name, tbl_name, sql FROM sqlite_master
        WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT GLOB 'trageti_fulltext_*'
        ORDER BY type, name`,
    )
    .all();
}

interface VersionRow {
  version: number;
  applied_at: string;
  description: string;
}

function versionRows(db: Database): VersionRow[] {
  return db.prepare<[], VersionRow>('SELECT * FROM trageti_schema_version ORDER BY version').all();
}

describe('upgrade fixture builder fidelity', () => {
  it('a database built to head by buildSchemaAt matches one built by the real runner', () => {
    const manual = openDb();
    buildSchemaAt(manual, HEAD);
    const real = openDb();
    new MigrationRunner().applyMigrations(real);
    expect(schemaSnapshot(manual)).toEqual(schemaSnapshot(real));
    expect(versionRows(manual).map(({ version, description }) => ({ version, description }))).toEqual(
      versionRows(real).map(({ version, description }) => ({ version, description })),
    );
  });

  it('older versions really lack later schema objects', () => {
    const v1 = openDb();
    buildSchemaAt(v1, 1);
    const v2 = openDb();
    buildSchemaAt(v2, 2);
    const v3 = openDb();
    buildSchemaAt(v3, 3);
    const lockColumns = (db: Database): string[] =>
      db
        .prepare<[], { name: string }>('PRAGMA table_info(trageti_namespace_locks)')
        .all()
        .map((c) => c.name);
    expect(lockColumns(v1)).toEqual([]);
    expect(lockColumns(v2)).not.toContain('heartbeat_at');
    expect(lockColumns(v3)).toContain('heartbeat_at');
    expect(HEAD).toBeGreaterThanOrEqual(3);
  });
});

describe.each([1, 2, 3])('upgrade from schema v00%i to head', (fromVersion) => {
  function buildSeeded(): Database {
    const db = openDb();
    buildSchemaAt(db, fromVersion);
    seed(db);
    if (fromVersion >= 2) {
      // Lock rows only exist from v002; v003 adds the heartbeat column.
      const columns =
        fromVersion >= 3
          ? 'namespace, operation, owner, acquired_at, heartbeat_at'
          : 'namespace, operation, owner, acquired_at';
      const values =
        fromVersion >= 3
          ? "'ns-upgrade', 'reindex', 'owner-1', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:30.000Z'"
          : "'ns-upgrade', 'reindex', 'owner-1', '2020-01-01T00:00:00.000Z'";
      db.exec(`INSERT INTO trageti_namespace_locks (${columns}) VALUES (${values})`);
    }
    return db;
  }

  it('starts at the intended version with the seed present', () => {
    const db = buildSeeded();
    expect(new MigrationRunner().getCurrentVersion(db)).toBe(fromVersion);
    for (const [key, table] of TABLES) {
      const sortKey = key === 'namespaces' ? 'namespace' : 'id';
      expect(readRows(db, table), table).toEqual(sortedBy(SEED[key], sortKey));
    }
  });

  it('migrates to head with every seeded row intact, clean integrity and working BM25 retrieval', async () => {
    const db = buildSeeded();
    const before = versionRows(db);
    expect(before.map((r) => r.version)).toEqual(Array.from({ length: fromVersion }, (_, i) => i + 1));

    const store = await TragetiStore.create({ database: db, namespace: NS, logger: new NoopLogger() });
    try {
      // Schema version is head; earlier version rows are untouched; later ones are appended.
      expect(await store.getCurrentSchemaVersion()).toBe(HEAD);
      const after = versionRows(db);
      expect(after.map((r) => r.version)).toEqual(Array.from({ length: HEAD }, (_, i) => i + 1));
      expect(after.slice(0, fromVersion)).toEqual(before);

      // Every seeded row is intact, field by field, in every table.
      for (const [key, table] of TABLES) {
        const sortKey = key === 'namespaces' ? 'namespace' : 'id';
        expect(readRows(db, table), table).toEqual(sortedBy(SEED[key], sortKey));
      }

      // Lock rows survive; the heartbeat is backfilled from acquired_at where v003 had not run.
      if (fromVersion >= 2) {
        const lock = db.prepare('SELECT * FROM trageti_namespace_locks').get();
        expect(lock).toEqual({
          namespace: NS,
          operation: 'reindex',
          owner: 'owner-1',
          acquired_at: '2020-01-01T00:00:00.000Z',
          heartbeat_at: fromVersion >= 3 ? '2020-01-01T00:00:30.000Z' : '2020-01-01T00:00:00.000Z',
        });
      }

      // BM25 retrieval over the seeded assertions: the superseded one is excluded at anchor 6.
      const current = await store.retrieve({
        namespace: NS,
        queryText: 'lighthouse lamp',
        temporalAnchor: 6,
        limit: 10,
      });
      expect(current.results.map((r) => r.id)).toEqual(['a-new']);
      const top = current.results[0];
      expect(top?.content).toBe('The lighthouse lamp is a modern LED unit.');
      expect(top?.supersedesId).toBe('a-old');
      expect(top?.confidence).toBe(1);
      expect(top?.citations.map((c) => ({ id: c.id, sourceRef: c.sourceRef, excerpt: c.excerpt }))).toEqual([
        { id: 'a-new:c0', sourceRef: 'chunk:2', excerpt: null },
      ]);
      expect(top?.scoreComponents.bm25Score).toBeLessThan(0);

      // The superseded assertion is still retrievable (with its citation) when asked for.
      const history = await store.retrieve({
        namespace: NS,
        queryText: 'halogen',
        temporalAnchor: 3,
        limit: 10,
      });
      expect(history.results.map((r) => r.id)).toEqual(['a-old']);
      expect(history.results[0]?.citations[0]).toMatchObject({
        id: 'a-old:c0',
        excerpt: 'old halogen unit',
        excerptStart: '10',
        excerptEnd: '26',
        metadata: { page: 3 },
      });

      // An assertion unrelated to the first query is found by its own text.
      const other = await store.retrieve({ namespace: NS, queryText: 'quiet mornings', temporalAnchor: 6, limit: 10 });
      expect(other.results.map((r) => r.id)).toEqual(['a-other']);

      // Database-level health.
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
      // The external-content FTS index agrees with the assertions table.
      expect(() => db.exec("INSERT INTO trageti_fulltext(trageti_fulltext) VALUES('integrity-check')")).not.toThrow();
    } finally {
      await store.close();
    }
  });

  it('re-opening the migrated database is idempotent', async () => {
    const db = buildSeeded();
    const first = await TragetiStore.create({ database: db, namespace: NS, logger: new NoopLogger() });
    await first.close();
    const versionsAfterFirst = versionRows(db);
    const rowsAfterFirst = TABLES.map(([, table]) => readRows(db, table));

    const second = await TragetiStore.create({ database: db, namespace: NS, logger: new NoopLogger() });
    try {
      expect(await second.getCurrentSchemaVersion()).toBe(HEAD);
    } finally {
      await second.close();
    }
    expect(versionRows(db)).toEqual(versionsAfterFirst);
    expect(TABLES.map(([, table]) => readRows(db, table))).toEqual(rowsAfterFirst);
  });
});
