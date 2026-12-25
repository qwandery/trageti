import { describe, expect, it } from 'vitest';
import type { Database } from 'better-sqlite3';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { RetrievalQuery, RetrievalStrategy, SchemaExtensions } from '../../src/domain/types.js';
import { MAX_FILTER_IN_VALUES } from '../../src/pipeline/filters.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Retrieval filters on host-declared schema (TRG-T2-010, TRG-T2-011,
 * TRG-T2-012; amendment items A-11 and A-12).
 *
 * The fixture models a host that reviews extracted facts: each assertion has
 * a `category` and a `priority`, and a host-owned `approvals` table says which
 * assertions a reviewer approved.
 */
const NS = 'filters';
const DIM = 4;

const SCHEMA: SchemaExtensions = {
  columns: [
    { table: 'trageti_assertions', column: 'category', definition: 'TEXT' },
    { table: 'trageti_assertions', column: 'priority', definition: 'INTEGER DEFAULT 0' },
    { table: 'trageti_assertions', column: 'flagged', definition: 'INTEGER' },
  ],
  tables: [
    {
      tableName: 'approvals',
      createSQL: `CREATE TABLE IF NOT EXISTS approvals (
        assertion_id TEXT NOT NULL,
        ns TEXT NOT NULL,
        status TEXT NOT NULL,
        reviewer TEXT,
        PRIMARY KEY (assertion_id, ns)
      )`,
      referencesNamespace: true,
      namespaceColumn: 'ns',
      assertionIdColumn: 'assertion_id',
    },
  ],
};

interface Seed {
  id: string;
  category: string | null;
  priority: number;
  flagged: boolean | null;
  approval: 'approved' | 'pending' | null;
}

// Every row matches the keyword and sits close to the query vector, so that
// without a filter all six are candidates in every strategy.
const SEEDS: Seed[] = [
  { id: 'a-1', category: 'symptom', priority: 5, flagged: true, approval: 'approved' },
  { id: 'a-2', category: 'symptom', priority: 3, flagged: false, approval: 'pending' },
  { id: 'a-3', category: 'goal', priority: 1, flagged: null, approval: 'approved' },
  { id: 'a-4', category: 'goal', priority: 9, flagged: true, approval: null },
  { id: 'a-5', category: null, priority: 0, flagged: null, approval: 'approved' },
  { id: 'a-6', category: 'history', priority: 7, flagged: false, approval: 'pending' },
];

async function seeded(): Promise<{ store: TragetiStore; db: Database }> {
  const db = openTestDb();
  const store = await TragetiStore.create({
    database: db,
    namespace: NS,
    embeddingDimension: DIM,
    schemaExtensions: SCHEMA,
  });
  await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'episode' });
  for (const [i, seed] of SEEDS.entries()) {
    await store.writeAssertion({
      id: seed.id,
      namespace: NS,
      type: 'fact',
      content: `keyword fact ${seed.id}`,
      validFrom: i + 1,
      validUntil: null,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      supersedesId: null,
      entityId: null,
      entityType: null,
      citations: [citationFor(seed.id, 'ep-1')],
      extensions: { category: seed.category, priority: seed.priority, flagged: seed.flagged },
    });
    await store.indexAssertion(seed.id, new Float32Array([1, 0.01 * i, 0, 0]));
    if (seed.approval !== null) {
      db.prepare('INSERT INTO approvals (assertion_id, ns, status, reviewer) VALUES (?, ?, ?, ?)').run(
        seed.id,
        NS,
        seed.approval,
        'reviewer-1',
      );
    }
  }
  return { store, db };
}

const STRATEGIES: RetrievalStrategy[] = ['bm25', 'vector', 'hybrid'];

function baseQuery(retrievalStrategy: RetrievalStrategy): RetrievalQuery {
  return {
    namespace: NS,
    temporalAnchor: 100,
    limit: 10,
    retrievalStrategy,
    ...(retrievalStrategy !== 'vector' && { queryText: 'keyword' }),
    ...(retrievalStrategy !== 'bm25' && { queryEmbedding: new Float32Array([1, 0, 0, 0]) }),
  };
}

async function ids(store: TragetiStore, query: RetrievalQuery): Promise<string[]> {
  return (await store.retrieve(query)).results.map((r) => r.id).sort();
}

async function one(store: TragetiStore, id: string) {
  const all = await store.getAssertions(NS, { includeSuperseded: true });
  return all.find((a) => a.id === id) ?? null;
}

describe('NewAssertionInput.extensions (TRG-T2-011)', () => {
  it('writes declared extension values with the assertion and reads them back', async () => {
    const { store } = await seeded();
    expect((await one(store, 'a-1'))?.extensions).toEqual({ category: 'symptom', priority: 5, flagged: 1 });
    expect((await one(store, 'a-5'))?.extensions).toEqual({ category: null, priority: 0, flagged: null });
    await store.close();
  });

  it('a column left out takes its declared default', async () => {
    const { store } = await seeded();
    await store.writeAssertion({
      id: 'a-default',
      namespace: NS,
      type: 'fact',
      content: 'no extension values',
      validFrom: 50,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
      citations: [citationFor('a-default', 'ep-1')],
    });
    expect((await one(store, 'a-default'))?.extensions).toEqual({ category: null, priority: 0, flagged: null });
    await store.close();
  });

  it('rejects an undeclared column and an unsupported value, and writes nothing', async () => {
    const { store } = await seeded();
    const write = (extensions: Record<string, unknown>) =>
      store.writeAssertion({
        id: 'a-bad',
        namespace: NS,
        type: 'fact',
        content: 'bad',
        validFrom: 50,
        confidence: 1,
        sourceEpisodeId: 'ep-1',
        citations: [citationFor('a-bad', 'ep-1')],
        extensions: extensions as Record<string, string>,
      });
    await expect(write({ secret_column: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('extensions.secret_column is not a declared extension column') as unknown,
    });
    await expect(write({ content: 'overwrite attempt' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(write({ category: { nested: true } })).rejects.toMatchObject({
      message: expect.stringContaining(
        'extensions.category must be a string, finite number, boolean or null',
      ) as unknown,
    });
    await expect(write({ priority: Number.NaN })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await one(store, 'a-bad')).toBeNull();
    await store.close();
  });

  it('bundle writes carry extension values too', async () => {
    const { store } = await seeded();
    await store.writeEpisodeBundle({
      episode: { id: 'ep-2', namespace: NS, position: 2, occurredAt: '', type: 'doc', content: 'two' },
      assertions: [
        {
          id: 'a-bundle',
          namespace: NS,
          type: 'fact',
          content: 'bundled',
          validFrom: 60,
          confidence: 1,
          sourceEpisodeId: 'ep-2',
          citations: [citationFor('a-bundle', 'ep-2')],
          extensions: { category: 'goal', priority: 4 },
        },
      ],
    });
    expect((await one(store, 'a-bundle'))?.extensions).toMatchObject({ category: 'goal', priority: 4 });
    await store.close();
  });

  it('custom validators receive the extension values', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const store = await TragetiStore.create({
      database: openTestDb(),
      namespace: NS,
      schemaExtensions: SCHEMA,
      validators: [
        {
          validate: (a) => {
            seen.push(a.extensions);
            return { valid: true, errors: [] };
          },
        },
      ],
    });
    await store.writeEpisode({ id: 'ep-1', namespace: NS, position: 1, occurredAt: '', type: 'doc', content: 'e' });
    const base = {
      namespace: NS,
      type: 'fact',
      content: 'c',
      validFrom: 1,
      confidence: 1,
      sourceEpisodeId: 'ep-1',
    };
    await store.writeAssertion({
      ...base,
      id: 'v-1',
      citations: [citationFor('v-1', 'ep-1')],
      extensions: { priority: 2 },
    });
    await store.writeAssertion({ ...base, id: 'v-2', citations: [citationFor('v-2', 'ep-1')] });
    expect(seen).toEqual([{ priority: 2 }, {}]);
    await store.close();
  });
});

describe('RetrievalQuery.where (TRG-T2-010)', () => {
  for (const strategy of STRATEGIES) {
    describe(`strategy ${strategy}`, () => {
      it('equality, null, in and range predicates select the same rows in every branch', async () => {
        const { store } = await seeded();
        const q = baseQuery(strategy);
        expect(await ids(store, q)).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6']);
        expect(await ids(store, { ...q, where: { category: 'symptom' } })).toEqual(['a-1', 'a-2']);
        expect(await ids(store, { ...q, where: { category: null } })).toEqual(['a-5']);
        expect(await ids(store, { ...q, where: { flagged: true } })).toEqual(['a-1', 'a-4']);
        expect(await ids(store, { ...q, where: { flagged: false } })).toEqual(['a-2', 'a-6']);
        expect(await ids(store, { ...q, where: { category: { in: ['goal', 'history'] } } })).toEqual([
          'a-3',
          'a-4',
          'a-6',
        ]);
        expect(await ids(store, { ...q, where: { category: { in: ['goal', null] } } })).toEqual(['a-3', 'a-4', 'a-5']);
        expect(await ids(store, { ...q, where: { priority: { gte: 5 } } })).toEqual(['a-1', 'a-4', 'a-6']);
        expect(await ids(store, { ...q, where: { priority: { gt: 5, lte: 7 } } })).toEqual(['a-6']);
        expect(await ids(store, { ...q, where: { priority: { lt: 1 } } })).toEqual(['a-5']);
        await store.close();
      });

      it('predicates are AND-combined and are reflected in matchedCount', async () => {
        const { store } = await seeded();
        const { results, meta } = await store.retrieve({
          ...baseQuery(strategy),
          where: { category: 'goal', priority: { gte: 5 } },
        });
        expect(results.map((r) => r.id)).toEqual(['a-4']);
        expect(meta.matchedCount).toBe(1);
        await store.close();
      });

      it('the filter applies before ranking, so limit is filled from matching rows', async () => {
        const { store } = await seeded();
        // Unfiltered top-2 contains at most one 'goal' row in some strategies;
        // filtered top-2 must be exactly the two 'goal' rows.
        const { results, meta } = await store.retrieve({
          ...baseQuery(strategy),
          limit: 2,
          where: { category: 'goal' },
        });
        expect(results.map((r) => r.id).sort()).toEqual(['a-3', 'a-4']);
        expect(meta.matchedCount).toBe(2);
        await store.close();
      });
    });
  }

  it('rejects an undeclared column, including a library column', async () => {
    const { store } = await seeded();
    for (const column of ['nonexistent', 'content', 'namespace', 'id']) {
      await expect(store.retrieve({ ...baseQuery('bm25'), where: { [column]: 'x' } })).rejects.toMatchObject({
        code: ErrorCode.RETRIEVAL_INVALID_FILTER,
      });
    }
    await store.close();
  });

  it('rejects malformed predicates without echoing their values', async () => {
    const { store } = await seeded();
    const SECRET = 'patient-identifier-4471';
    const bad: Array<Record<string, unknown>> = [
      { category: { in: [] } },
      { category: { in: SECRET } },
      { category: { in: [{ nested: SECRET }] } },
      { category: { in: Array.from({ length: MAX_FILTER_IN_VALUES + 1 }, (_v, i) => `v${String(i)}`) } },
      { category: { like: SECRET } },
      { category: { in: ['a'], gt: 1 } },
      { priority: { gt: SECRET } },
      { priority: { gt: Number.POSITIVE_INFINITY } },
      { priority: {} },
      { category: [SECRET] },
      { priority: Number.NaN },
    ];
    for (const where of bad) {
      let caught: unknown;
      try {
        await store.retrieve({ ...baseQuery('bm25'), where: where as NonNullable<RetrievalQuery['where']> });
      } catch (err) {
        caught = err;
      }
      expect(caught, JSON.stringify(Object.keys(where))).toMatchObject({ code: ErrorCode.RETRIEVAL_INVALID_FILTER });
      expect((caught as Error).message).not.toContain(SECRET);
    }
    await expect(
      store.retrieve({
        ...baseQuery('bm25'),
        where: 'category = 1' as unknown as NonNullable<RetrievalQuery['where']>,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RETRIEVAL_INVALID_FILTER });
    await store.close();
  });

  it('SQL in a value or a column name is data, never executed', async () => {
    const { store, db } = await seeded();
    const injection = "x' OR '1'='1"; // would match everything if interpolated
    expect(await ids(store, { ...baseQuery('bm25'), where: { category: injection } })).toEqual([]);
    expect(
      await ids(store, {
        ...baseQuery('bm25'),
        where: { category: { in: [injection, "'; DROP TABLE approvals; --"] } },
      }),
    ).toEqual([]);
    await expect(
      store.retrieve({ ...baseQuery('bm25'), where: { "category\" = 'x' OR 1=1 --": 'x' } }),
    ).rejects.toMatchObject({ code: ErrorCode.RETRIEVAL_INVALID_FILTER });
    expect(db.prepare('SELECT COUNT(*) AS c FROM approvals').get()).toMatchObject({ c: 5 });
    await store.close();
  });

  it('a column the host added outside schemaExtensions is not filterable', async () => {
    const db = openTestDb();
    const store = await TragetiStore.create({ database: db, namespace: NS, schemaExtensions: SCHEMA });
    db.exec('ALTER TABLE trageti_assertions ADD COLUMN undeclared TEXT');
    await expect(
      store.retrieve({ namespace: NS, queryText: 'k', temporalAnchor: 1, where: { undeclared: 'x' } }),
    ).rejects.toMatchObject({ code: ErrorCode.RETRIEVAL_INVALID_FILTER });
    await store.close();
  });

  it('explain() validates the filter and reports it without values', async () => {
    const { store } = await seeded();
    const plan = await store.explain({
      ...baseQuery('bm25'),
      where: { category: 'symptom', priority: { gte: 2 } },
      existsIn: [{ table: 'approvals', equals: { status: 'approved' } }],
    });
    const notes = plan.steps.find((s) => s.step === 'temporal-filter')?.notes ?? [];
    expect(notes).toEqual(
      expect.arrayContaining(['where: category = ?', 'where: priority >= ?', 'existsIn: approvals (status)']),
    );
    expect(JSON.stringify(plan.steps)).not.toContain('symptom');
    await expect(store.explain({ ...baseQuery('bm25'), where: { nope: 1 } })).rejects.toMatchObject({
      code: ErrorCode.RETRIEVAL_INVALID_FILTER,
    });
    await store.close();
  });

  it('assembleContext forwards where and existsIn', async () => {
    const { store } = await seeded();
    const context = await store.assembleContext({
      namespace: NS,
      queryText: 'keyword',
      retrievalStrategy: 'bm25',
      temporalAnchor: 100,
      tokenBudget: 2000,
      where: { category: 'symptom' },
      existsIn: [{ table: 'approvals', equals: { status: 'approved' } }],
    });
    expect(context.assertions.map((a) => a.id)).toEqual(['a-1']);
    await store.close();
  });
});

describe('RetrievalQuery.existsIn: approval gating before ranking (TRG-T2-012)', () => {
  const APPROVED = [{ table: 'approvals', equals: { status: 'approved' } }];

  for (const strategy of STRATEGIES) {
    it(`${strategy}: only approved assertions are candidates, and limit is filled from them`, async () => {
      const { store } = await seeded();
      const q = baseQuery(strategy);
      expect(await ids(store, { ...q, existsIn: APPROVED })).toEqual(['a-1', 'a-3', 'a-5']);

      // The point of gating before ranking: with limit 3, all three approved
      // rows come back. Filtering after ranking would return fewer whenever an
      // unapproved row outranks an approved one.
      const gated = await store.retrieve({ ...q, limit: 3, existsIn: APPROVED });
      expect(gated.results.map((r) => r.id).sort()).toEqual(['a-1', 'a-3', 'a-5']);
      expect(gated.meta.matchedCount).toBe(3);

      const ungatedTop3 = (await store.retrieve({ ...q, limit: 3 })).results.map((r) => r.id);
      const approvedInUngatedTop3 = ungatedTop3.filter((id) => ['a-1', 'a-3', 'a-5'].includes(id));
      expect(approvedInUngatedTop3.length).toBeLessThan(3);
      await store.close();
    });
  }

  it('a row with no equals clause means "any row for the assertion"', async () => {
    const { store } = await seeded();
    expect(await ids(store, { ...baseQuery('bm25'), existsIn: [{ table: 'approvals' }] })).toEqual([
      'a-1',
      'a-2',
      'a-3',
      'a-5',
      'a-6',
    ]);
    await store.close();
  });

  it('several existsIn predicates and where are AND-combined', async () => {
    const { store } = await seeded();
    expect(
      await ids(store, {
        ...baseQuery('bm25'),
        where: { category: 'symptom' },
        existsIn: [APPROVED[0]!, { table: 'approvals', equals: { reviewer: 'reviewer-1' } }],
      }),
    ).toEqual(['a-1']);
    await store.close();
  });

  it('an approval filed under another namespace does not count', async () => {
    const { store, db } = await seeded();
    // a-4 has no approval in its own namespace; give it one under another.
    db.prepare('INSERT INTO approvals (assertion_id, ns, status) VALUES (?, ?, ?)').run('a-4', 'other-ns', 'approved');
    expect(await ids(store, { ...baseQuery('bm25'), existsIn: APPROVED })).toEqual(['a-1', 'a-3', 'a-5']);
    await store.close();
  });

  it('a change of approval status takes effect on the next retrieval', async () => {
    const { store, db } = await seeded();
    db.prepare("UPDATE approvals SET status = 'approved' WHERE assertion_id = ?").run('a-2');
    db.prepare("UPDATE approvals SET status = 'rejected' WHERE assertion_id = ?").run('a-1');
    expect(await ids(store, { ...baseQuery('bm25'), existsIn: APPROVED })).toEqual(['a-2', 'a-3', 'a-5']);
    await store.close();
  });

  it('rejects an undeclared table, a table without assertionIdColumn, and an unknown column', async () => {
    const db = openTestDb();
    const store = await TragetiStore.create({
      database: db,
      namespace: NS,
      schemaExtensions: {
        tables: [
          ...(SCHEMA.tables ?? []),
          {
            tableName: 'notes',
            createSQL: 'CREATE TABLE IF NOT EXISTS notes (assertion_id TEXT, body TEXT)',
            referencesNamespace: false,
          },
        ],
      },
    });
    const q = { namespace: NS, queryText: 'k', temporalAnchor: 1 };
    for (const existsIn of [
      [{ table: 'trageti_assertions' }],
      [{ table: 'sqlite_master' }],
      [{ table: 'notes' }],
      [{ table: 'approvals', equals: { not_a_column: 1 } }],
      [{ table: 'approvals', equals: { status: { nested: 1 } } }],
      [{ equals: {} }],
      'approvals',
    ]) {
      await expect(
        store.retrieve({ ...q, existsIn: existsIn as unknown as NonNullable<RetrievalQuery['existsIn']> }),
      ).rejects.toMatchObject({ code: ErrorCode.RETRIEVAL_INVALID_FILTER });
    }
    await store.close();
  });

  it('init rejects an assertionIdColumn that the table does not have', async () => {
    await expect(
      TragetiStore.create({
        database: openTestDb(),
        namespace: NS,
        schemaExtensions: {
          tables: [
            {
              tableName: 'approvals',
              createSQL: 'CREATE TABLE IF NOT EXISTS approvals (aid TEXT, status TEXT)',
              referencesNamespace: false,
              assertionIdColumn: 'assertion_id',
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'SCHEMA_EXTENSION_ERROR' });
  });
});
