import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { TragetiStore } from '../../src/index.js';

/**
 * Regression: the keyword candidate query must be driven by the full-text
 * index, not by a scan of the namespace's assertions.
 *
 * Found by the 10k benchmark: with a plain JOIN, SQLite chose the assertions
 * table as the outer loop and probed the full-text index once per valid
 * assertion, so a keyword query cost time proportional to namespace size
 * whatever the query matched.
 */
const NS = 'plan';
let store: TragetiStore | undefined;
afterEach(async () => {
  await store?.close();
  store = undefined;
});

interface Captured {
  sql: string;
  params: unknown[];
}

async function seeded(db: Database.Database, count: number): Promise<TragetiStore> {
  const created = await TragetiStore.create({ database: db, namespace: NS, prepare: { loadSqliteVec: false } });
  await created.writeEpisode({ id: 'ep', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'e' });
  for (let i = 0; i < count; i++) {
    await created.writeAssertion({
      id: `a-${String(i)}`,
      namespace: NS,
      type: 'fact',
      // One row in fifty mentions "needle"; every row mentions "common".
      content: `common filler text ${String(i)}${i % 50 === 0 ? ' needle' : ''}`,
      validFrom: 1,
      confidence: 1,
      sourceEpisodeId: 'ep',
      citations: [{ id: `c-${String(i)}`, episodeId: 'ep', sourceRef: 'r', excerpt: 'x' }],
    });
  }
  return created;
}

/** Wrap `prepare` to capture the keyword candidate statement and its parameters. */
function captureKeywordQuery(db: Database.Database): Captured[] {
  const captured: Captured[] = [];
  const original = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = original(sql);
    if (sql.includes('trageti_fulltext MATCH')) {
      const all = statement.all.bind(statement);
      statement.all = (...params: unknown[]) => {
        captured.push({ sql, params });
        return all(...params);
      };
    }
    return statement;
  }) as typeof db.prepare;
  return captured;
}

describe('keyword candidate query plan', () => {
  it('uses the full-text index as the outer loop and looks assertions up by rowid', async () => {
    const db = new Database(':memory:');
    store = await seeded(db, 400);
    // No ANALYZE: trageti does not run it, so the planner has no statistics.
    // That is the state in which it used to pick the wrong join order.
    const captured = captureKeywordQuery(db);
    const { results } = await store.retrieve({
      namespace: NS,
      queryText: 'needle',
      retrievalStrategy: 'bm25',
      temporalAnchor: 1,
    });
    expect(results).toHaveLength(8);

    expect(captured).toHaveLength(1);
    const { sql, params } = captured[0] as Captured;
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map(
      (row) => row.detail,
    );
    const fullText = plan.findIndex((line) => line.includes('trageti_fulltext'));
    const assertions = plan.findIndex((line) => /\ba\b/.test(line) && !line.includes('trageti_fulltext'));
    expect(fullText).toBeGreaterThanOrEqual(0);
    expect(assertions).toBeGreaterThan(fullText);
    // The assertions table is reached by rowid, not scanned or range-searched.
    expect(plan[assertions]).toMatch(/SEARCH a USING INTEGER PRIMARY KEY \(rowid=\?\)/);
  });

  it('returns the same results as before for selective and unselective terms', async () => {
    const db = new Database(':memory:');
    store = await seeded(db, 200);
    const needle = await store.retrieve({
      namespace: NS,
      queryText: 'needle',
      retrievalStrategy: 'bm25',
      temporalAnchor: 1,
      limit: 50,
    });
    expect(needle.results.map((r) => r.id).sort()).toEqual(['a-0', 'a-100', 'a-150', 'a-50']);
    const common = await store.retrieve({
      namespace: NS,
      queryText: 'common',
      retrievalStrategy: 'bm25',
      temporalAnchor: 1,
      limit: 10,
    });
    expect(common.results).toHaveLength(10);
    expect(common.meta.matchedCount).toBe(200);
  });

  it('still applies the temporal predicate to full-text matches', async () => {
    const db = new Database(':memory:');
    store = await seeded(db, 100);
    await store.advanced.closeAssertion('a-0', { validUntil: 5 });
    const later = await store.retrieve({
      namespace: NS,
      queryText: 'needle',
      retrievalStrategy: 'bm25',
      temporalAnchor: 9,
      limit: 50,
    });
    expect(later.results.map((r) => r.id)).toEqual(['a-50']);
    const before = await store.retrieve({
      namespace: NS,
      queryText: 'needle',
      retrievalStrategy: 'bm25',
      temporalAnchor: 0,
      limit: 50,
    });
    expect(before.results).toEqual([]);
  });
});
