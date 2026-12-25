import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmbeddingProvider, NewAssertionInput } from '../../src/domain/types.js';
import { TragetiStore } from '../../src/store/TragetiStore.js';
import { getDefaultLogger, setDefaultLogger } from '../../src/internal/logger.js';
import type { LogFields, Logger, Metrics } from '../../src/internal/logger.js';
import { openTestDb } from '../helpers/openTestDb.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Log-sensitivity canary (TRG-T2-030, INV-09).
 *
 * Distinctive "canary" strings are seeded into assertion content, citation
 * excerpts, episode content and query text, and distinctive numbers into
 * embedding vectors. A broad scenario then drives the public API with a
 * capturing Logger and Metrics, plus a set of deliberately failing calls whose
 * thrown errors are captured. No logged field, metric name or tag, thrown error
 * message or error property may contain a canary.
 *
 * Namespace names are identifier-class: they MAY appear in logs and error
 * messages, so none of the canaries is used as a namespace.
 */
const NS = 'canary-ns';
const NS_B = 'canary-ns-b';
const NS_DELETE = 'canary-ns-delete';
const DIM = 4;

const CANARY = {
  assertion: 'zqxassertcanary',
  episode: 'zqxepisodecanary',
  excerpt: 'zqxexcerptcanary',
  query: 'zqxquerycanary',
} as const;
const CANARY_TEXTS: readonly string[] = Object.values(CANARY);

/** Distinctive vector components. Their digit runs are searched for in every logged number or string. */
const CANARY_VECTOR: number[] = [0.8123457, 0.2718281, 0.5772156, 0.4142135];
const CANARY_DIGITS: readonly string[] = ['812345', '271828', '577215', '414213'];
const CANARY_FLOATS: ReadonlySet<number> = new Set(CANARY_VECTOR.map((v) => Math.fround(v)));

// ─── Leak detection ─────────────────────────────────────────────────────────

interface Leaf {
  path: string;
  value: string | number | bigint;
}

/** Every key and primitive reachable from `value`, including Error own properties and `cause`. */
function leaves(value: unknown, path = '$', seen = new Set<unknown>(), out: Leaf[] = []): Leaf[] {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    out.push({ path, value });
    return out;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return out;
  seen.add(value);
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    Array.from(value as unknown as ArrayLike<number | bigint>).forEach((v, i) =>
      out.push({ path: `${path}[${String(i)}]`, value: v }),
    );
    return out;
  }
  if (value instanceof Map) {
    for (const [k, v] of value) {
      leaves(k, `${path}<key>`, seen, out);
      leaves(v, `${path}.get`, seen, out);
    }
    return out;
  }
  if (value instanceof Set || Array.isArray(value)) {
    [...(value as Iterable<unknown>)].forEach((v, i) => leaves(v, `${path}[${String(i)}]`, seen, out));
    return out;
  }
  // Own property names include non-enumerable `message`, `stack` and `cause` on Errors.
  for (const key of Object.getOwnPropertyNames(value)) {
    out.push({ path: `${path}.<key:${key}>`, value: key });
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    leaves(child, `${path}.${key}`, seen, out);
  }
  return out;
}

/** Paths of leaves that contain a canary text, or a canary vector component. */
function findLeaks(value: unknown): string[] {
  const leaks: string[] = [];
  for (const { path, value: leaf } of leaves(value)) {
    if (typeof leaf === 'string') {
      const lower = leaf.toLowerCase();
      if (CANARY_TEXTS.some((c) => lower.includes(c)) || CANARY_DIGITS.some((d) => leaf.includes(d))) leaks.push(path);
    } else if (typeof leaf === 'number') {
      if (CANARY_FLOATS.has(Math.fround(leaf)) || CANARY_DIGITS.some((d) => String(leaf).includes(d))) leaks.push(path);
    }
  }
  return leaks;
}

// ─── Capture ────────────────────────────────────────────────────────────────

interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error';
  code: string;
  fields: LogFields | undefined;
}

interface MetricEntry {
  kind: 'incr' | 'observe';
  name: string;
  value?: number;
  fields?: Record<string, string | number> | undefined;
}

const logs: LogEntry[] = [];
const metrics: MetricEntry[] = [];

const logger: Logger = {
  debug: (code, fields) => void logs.push({ level: 'debug', code, fields }),
  info: (code, fields) => void logs.push({ level: 'info', code, fields }),
  warn: (code, fields) => void logs.push({ level: 'warn', code, fields }),
  error: (code, fields) => void logs.push({ level: 'error', code, fields }),
};

const metricsSink: Metrics = {
  incr: (name, fields) => void metrics.push({ kind: 'incr', name, fields }),
  observe: (name, value, fields) => void metrics.push({ kind: 'observe', name, value, fields }),
};

/** Deterministic provider that embeds everything as the canary vector; can be switched to fail. */
class CanaryProvider implements EmbeddingProvider {
  readonly name = 'canary-provider';
  readonly dimension = DIM;
  failing = false;
  embed(texts: readonly string[]): Promise<Float32Array[]> {
    if (this.failing) return Promise.reject(new Error('provider unavailable'));
    return Promise.resolve(texts.map(() => Float32Array.from(CANARY_VECTOR)));
  }
}

interface Outcome {
  threw: boolean;
  error: unknown;
}

async function attempt(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    await fn();
    return { threw: false, error: undefined };
  } catch (error) {
    return { threw: true, error };
  }
}

function assertionInput(id: string, extra: Partial<NewAssertionInput> = {}): NewAssertionInput {
  const episodeId = extra.sourceEpisodeId ?? 'ep-1';
  return {
    id,
    namespace: NS,
    type: 'fact',
    content: `${CANARY.assertion} claim number ${id}`,
    validFrom: 1,
    validUntil: null,
    confidence: 0.9,
    sourceEpisodeId: episodeId,
    supersedesId: null,
    entityId: 'entity-1',
    entityType: 'thing',
    citations: [{ ...citationFor(id, episodeId), excerpt: `${CANARY.excerpt} excerpt for ${id}` }],
    ...extra,
  };
}

// ─── Scenario ───────────────────────────────────────────────────────────────

const failing = new Map<string, Outcome>();
const succeeded: string[] = [];
/** Results of calls that report bad input in their return value rather than by throwing. */
const returned = new Map<string, unknown>();
const debugSteps: string[] = [];
let previousDefaultLogger: Logger;

const FAILING_LABELS = [
  'writeAssertion: invalid confidence',
  'writeAssertion: missing source episode',
  'writeAssertion: unknown namespace',
  'writeAssertion: duplicate id',
  'writeAssertion: citation for missing episode',
  'writeEpisode: unknown namespace',
  'writeEpisode: non-monotonic position',
  'writeCitation: missing assertion',
  'writeLink: missing assertions',
  'retrieve: malformed FTS5 query',
  'retrieve: wrong-dimension query embedding',
  'retrieve: invalid temporal window',
  'retrieve: unknown namespace',
  'retrieve: invalid limit',
  'indexAssertion: wrong-dimension embedding',
  'indexAssertion: missing assertion',
  'indexBatch: provider failure (fail-fast)',
  'assembleContext: invalid token budget',
  'assembleContext: malformed FTS5 query',
  'closeAssertion: missing assertion',
  'closeAssertion: invalid validUntil',
  'reindexNamespace: unknown namespace',
  'reindexNamespace: provider failure (fail-fast)',
  'upgradeNamespaceToVector: wrong-dimension provider',
] as const;

let store: TragetiStore;
let provider: CanaryProvider;

async function runScenario(): Promise<void> {
  provider = new CanaryProvider();
  store = await TragetiStore.create({
    database: openTestDb(),
    namespace: NS,
    embeddingDimension: DIM,
    embeddingProvider: provider,
    logger,
    metrics: metricsSink,
  });
  const ok = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    await fn();
    succeeded.push(label);
  };

  await ok('initNamespace', async () => {
    await store.initNamespace(NS_B);
    await store.initNamespace(NS_DELETE);
  });

  // Episodes and assertions with citations and links.
  await ok('writeEpisode', async () => {
    for (const [id, position] of [
      ['ep-1', 1],
      ['ep-2', 5],
      ['ep-3', 10],
    ] as const) {
      await store.writeEpisode({
        id,
        namespace: NS,
        position,
        occurredAt: `2024-01-0${String(position > 9 ? 9 : position)}T00:00:00Z`,
        type: 'session',
        content: `${CANARY.episode} content of ${id}`,
      });
    }
  });
  await ok('writeAssertion', async () => {
    await store.writeAssertion(assertionInput('a-1'));
    await store.writeAssertion(assertionInput('a-2', { validFrom: 2 }));
    await store.writeAssertion(assertionInput('a-3', { validFrom: 3, sourceEpisodeId: 'ep-2', entityId: 'entity-2' }));
  });
  await ok('writeCitation (late)', async () => {
    await store.writeCitation({
      id: 'a-1:late',
      assertionId: 'a-1',
      episodeId: 'ep-1',
      sourceRef: 'chunk:late',
      excerpt: `${CANARY.excerpt} late excerpt`,
    });
  });
  await ok('writeLink', async () => {
    await store.writeLink({
      id: 'l-1',
      namespace: NS,
      fromId: 'a-1',
      toId: 'a-2',
      linkType: 'relates_to',
      validFrom: 2,
      validUntil: null,
      sourceEpisodeId: 'ep-1',
    });
  });
  await ok('writeEpisodeBundle', async () => {
    await store.writeEpisodeBundle({
      episode: {
        id: 'ep-4',
        namespace: NS,
        position: 11,
        occurredAt: '2024-01-11T00:00:00Z',
        type: 'session',
        content: `${CANARY.episode} bundle episode`,
      },
      assertions: [assertionInput('a-b1', { validFrom: 11, sourceEpisodeId: 'ep-4' })],
    });
  });

  // Indexing: provider, explicit embedding, single, skip mode with failures.
  await ok('indexBatch (provider)', () => store.indexBatch([{ assertionId: 'a-1' }, { assertionId: 'a-2' }]));
  await ok('indexBatch (explicit embedding)', () =>
    store.indexBatch([{ assertionId: 'a-3', embedding: Float32Array.from(CANARY_VECTOR) }]),
  );
  await ok('indexAssertion', () => store.indexAssertion('a-b1', CANARY_VECTOR));
  await ok('getPendingIndexing / getMissingIndexing', async () => {
    await store.getPendingIndexing(NS);
    await store.getMissingIndexing(NS, ['a-1', 'a-b1']);
  });
  await ok('indexBatch (skip mode, missing id and provider failure)', async () => {
    await store.writeAssertion(assertionInput('a-4', { validFrom: 4, sourceEpisodeId: 'ep-2' }));
    await store.writeAssertion(assertionInput('a-5', { validFrom: 4, sourceEpisodeId: 'ep-2' }));
    provider.failing = true;
    const result = await store.indexBatch([{ assertionId: 'a-4' }, { assertionId: 'a-missing' }], {
      onProviderError: 'skip',
    });
    provider.failing = false;
    if (result.skipped.length === 0) throw new Error('expected the skip-mode batch to skip items');
  });
  await ok('indexBatch (recover)', () => store.indexBatch([{ assertionId: 'a-4' }, { assertionId: 'a-5' }]));

  // Retrieval in every mode.
  const both = `${CANARY.assertion} OR ${CANARY.query}`;
  await ok('retrieve: text', () =>
    store.retrieve({ namespace: NS, queryText: both, queryTextMode: 'fts5', temporalAnchor: 6, limit: 5 }),
  );
  await ok('retrieve: phrase text', () =>
    store.retrieve({ namespace: NS, queryText: `${CANARY.query} ${CANARY.assertion}`, temporalAnchor: 6 }),
  );
  await ok('retrieve: embedding', () =>
    store.retrieve({ namespace: NS, queryEmbedding: Float32Array.from(CANARY_VECTOR), temporalAnchor: 6 }),
  );
  await ok('retrieve: hybrid with debug hook and links', () =>
    store.retrieve({
      namespace: NS,
      queryText: `${CANARY.query} ${CANARY.assertion}`,
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
      expandLinks: true,
      debug: { onStep: (step) => void debugSteps.push(step) },
    }),
  );
  await ok('retrieve: trajectory', () =>
    store.retrieve({
      namespace: NS,
      queryText: both,
      queryTextMode: 'fts5',
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
      mode: 'trajectory',
    }),
  );
  await ok('explain', () =>
    store.explain({ namespace: NS, queryText: CANARY.query, queryEmbedding: CANARY_VECTOR, temporalAnchor: 6 }),
  );
  await ok('assembleContext', () =>
    store.assembleContext({
      namespace: NS,
      queryText: both,
      queryTextMode: 'fts5',
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
      tokenBudget: 200,
    }),
  );
  await ok('snapshot, entity history, graph reads', async () => {
    await store.getTemporalSnapshot({ namespace: NS, atPosition: 6 });
    await store.getEntityHistory(NS, 'entity-1');
    await store.getEntityTrajectory(NS, 'entity-1');
    await store.getAssertions(NS, { includeSuperseded: true });
    await store.getStats(NS);
  });

  // Supersession and closing.
  await ok('supersession', () =>
    store.writeAssertion(
      assertionInput('a-1-v2', {
        validFrom: 7,
        supersedesId: 'a-1',
        sourceEpisodeId: 'ep-3',
        content: `${CANARY.assertion} revised`,
      }),
    ),
  );
  await ok('closeAssertion', () => store.advanced.closeAssertion('a-5', { validUntil: 9 }));

  // Reindex and FTS rebuild.
  await ok('reindexNamespace (staging-swap)', () => store.reindexNamespace(NS, { embeddingProvider: provider }));
  await ok('reindexNamespace (skip mode, partial swap)', async () => {
    provider.failing = true;
    try {
      await store.reindexNamespace(NS, {
        embeddingProvider: provider,
        onProviderError: 'skip',
        allowPartialSwap: true,
      });
    } finally {
      provider.failing = false;
    }
  });
  await ok('rebuildFts', () => store.rebuildFts());

  // Vectorless namespace upgrade, then erasure.
  await ok('upgradeNamespaceToVector', () => store.upgradeNamespaceToVector(NS_B, { embeddingDimension: DIM }));
  // In-place reindex into a still-empty vector table. (Over populated embeddings it currently fails; see report.)
  await ok('reindexNamespace (in-place)', async () => {
    await store.writeEpisode({
      id: 'ep-b',
      namespace: NS_B,
      position: 1,
      occurredAt: '2024-01-01T00:00:00Z',
      type: 'session',
      content: `${CANARY.episode} namespace b`,
    });
    await store.writeAssertion(
      assertionInput('a-b', {
        namespace: NS_B,
        sourceEpisodeId: 'ep-b',
        citations: [{ ...citationFor('a-b', 'ep-b'), excerpt: CANARY.excerpt }],
      }),
    );
    await store.reindexNamespace(NS_B, { strategy: 'in-place', embeddingProvider: provider });
  });
  await ok('deleteNamespace', async () => {
    await store.writeEpisode({
      id: 'ep-del',
      namespace: NS_DELETE,
      position: 1,
      occurredAt: '2024-01-01T00:00:00Z',
      type: 'session',
      content: `${CANARY.episode} to be erased`,
    });
    await store.writeAssertion(
      assertionInput('a-del', {
        namespace: NS_DELETE,
        sourceEpisodeId: 'ep-del',
        citations: [{ ...citationFor('a-del', 'ep-del'), excerpt: `${CANARY.excerpt} erased` }],
      }),
    );
    await store.deleteNamespace(NS_DELETE);
  });

  // Calls that tolerate bad input and report it in the return value (or are idempotent).
  returned.set(
    'indexBatch: wrong-dimension embedding',
    await store.indexBatch([{ assertionId: 'a-1', embedding: Float32Array.from(CANARY_VECTOR.slice(0, 3)) }], {
      onProviderError: 'skip',
    }),
  );
  returned.set(
    'indexBatch: missing assertion',
    await store.indexBatch([{ assertionId: 'a-nope', embedding: CANARY_VECTOR }], { onProviderError: 'skip' }),
  );
  returned.set('deleteNamespace: unknown namespace', await store.deleteNamespace('ns-unknown'));

  // Deliberately failing calls. Every input carries a canary where the API accepts content.
  const fail = async (label: (typeof FAILING_LABELS)[number], fn: () => Promise<unknown>): Promise<void> => {
    failing.set(label, await attempt(fn));
  };
  const badVector = Float32Array.from([
    CANARY_VECTOR[0] as number,
    CANARY_VECTOR[1] as number,
    CANARY_VECTOR[2] as number,
  ]);

  await fail('writeAssertion: invalid confidence', () =>
    store.writeAssertion(assertionInput('a-bad-1', { confidence: 7 })),
  );
  await fail('writeAssertion: missing source episode', () =>
    store.writeAssertion(
      assertionInput('a-bad-2', {
        sourceEpisodeId: 'ep-nope',
        citations: [{ ...citationFor('a-bad-2', 'ep-nope'), excerpt: CANARY.excerpt }],
      }),
    ),
  );
  await fail('writeAssertion: unknown namespace', () =>
    store.writeAssertion(assertionInput('a-bad-3', { namespace: 'ns-unknown' })),
  );
  await fail('writeAssertion: duplicate id', () => store.writeAssertion(assertionInput('a-1')));
  await fail('writeAssertion: citation for missing episode', () =>
    store.writeAssertion(
      assertionInput('a-bad-5', {
        citations: [{ id: 'c-x', episodeId: 'ep-nope', sourceRef: 'chunk:x', excerpt: CANARY.excerpt }],
      }),
    ),
  );
  await fail('writeEpisode: unknown namespace', () =>
    store.writeEpisode({
      id: 'ep-bad',
      namespace: 'ns-unknown',
      position: 1,
      occurredAt: '2024-01-01T00:00:00Z',
      type: 'session',
      content: `${CANARY.episode} rejected`,
    }),
  );
  await fail('writeEpisode: non-monotonic position', () =>
    store.writeEpisode({
      id: 'ep-bad-2',
      namespace: NS,
      position: 1,
      occurredAt: '2024-01-01T00:00:00Z',
      type: 'session',
      content: `${CANARY.episode} rejected`,
    }),
  );
  await fail('writeCitation: missing assertion', () =>
    store.writeCitation({
      id: 'c-bad',
      assertionId: 'a-nope',
      episodeId: 'ep-1',
      sourceRef: 'chunk:z',
      excerpt: CANARY.excerpt,
    }),
  );
  await fail('writeLink: missing assertions', () =>
    store.writeLink({
      id: 'l-bad',
      namespace: NS,
      fromId: 'a-nope',
      toId: 'a-nope-2',
      linkType: 'relates_to',
      validFrom: 1,
      validUntil: null,
      sourceEpisodeId: 'ep-1',
    }),
  );
  await fail('retrieve: malformed FTS5 query', () =>
    store.retrieve({ namespace: NS, queryText: `${CANARY.query} AND (`, queryTextMode: 'fts5', temporalAnchor: 6 }),
  );
  await fail('retrieve: wrong-dimension query embedding', () =>
    store.retrieve({ namespace: NS, queryText: CANARY.query, queryEmbedding: badVector, temporalAnchor: 6 }),
  );
  await fail('retrieve: invalid temporal window', () =>
    store.retrieve({ namespace: NS, queryText: CANARY.query, temporalAnchor: 6, temporalWindow: { from: 9, to: 1 } }),
  );
  await fail('retrieve: unknown namespace', () =>
    store.retrieve({
      namespace: 'ns-unknown',
      queryText: CANARY.query,
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
    }),
  );
  await fail('retrieve: invalid limit', () =>
    store.retrieve({
      namespace: NS,
      queryText: CANARY.query,
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
      limit: -3,
    }),
  );
  await fail('indexAssertion: wrong-dimension embedding', () => store.indexAssertion('a-1', badVector));
  await fail('indexAssertion: missing assertion', () => store.indexAssertion('a-nope', CANARY_VECTOR));
  await fail('indexBatch: provider failure (fail-fast)', async () => {
    await store.writeAssertion(assertionInput('a-6', { validFrom: 4, sourceEpisodeId: 'ep-2' }));
    provider.failing = true;
    try {
      await store.indexBatch([{ assertionId: 'a-6' }]);
    } finally {
      provider.failing = false;
    }
  });
  await fail('assembleContext: invalid token budget', () =>
    store.assembleContext({
      namespace: NS,
      queryText: CANARY.query,
      queryEmbedding: CANARY_VECTOR,
      temporalAnchor: 6,
      tokenBudget: -1,
    }),
  );
  await fail('assembleContext: malformed FTS5 query', () =>
    store.assembleContext({
      namespace: NS,
      queryText: `${CANARY.query} AND (`,
      queryTextMode: 'fts5',
      temporalAnchor: 6,
      tokenBudget: 100,
    }),
  );
  await fail('closeAssertion: missing assertion', () => store.advanced.closeAssertion('a-nope', { validUntil: 5 }));
  await fail('closeAssertion: invalid validUntil', () => store.advanced.closeAssertion('a-2', { validUntil: -5 }));
  await fail('reindexNamespace: unknown namespace', () =>
    store.reindexNamespace('ns-unknown', { embeddingProvider: provider }),
  );
  await fail('reindexNamespace: provider failure (fail-fast)', async () => {
    provider.failing = true;
    try {
      await store.reindexNamespace(NS, { embeddingProvider: provider });
    } finally {
      provider.failing = false;
    }
  });
  await fail('upgradeNamespaceToVector: wrong-dimension provider', () =>
    store.upgradeNamespaceToVector(NS_B, { embeddingDimension: DIM + 1 }),
  );
}

beforeAll(async () => {
  previousDefaultLogger = getDefaultLogger();
  // Standalone defaults (validator, connection verifier) fall back to the process default logger.
  setDefaultLogger(logger);
  await runScenario();
  await store.close();
});

afterAll(() => {
  setDefaultLogger(previousDefaultLogger);
});

// ─── Detector self-tests ────────────────────────────────────────────────────

describe('canary detector', () => {
  it('finds canaries in strings, keys, numbers, typed arrays, nested objects and Error properties', () => {
    expect(findLeaks({ a: `x ${CANARY.assertion.toUpperCase()} y` })).toHaveLength(1);
    expect(findLeaks({ [CANARY.query]: 1 })).toHaveLength(1);
    expect(findLeaks({ n: CANARY_VECTOR[0] })).toHaveLength(1);
    expect(findLeaks({ n: `value=${String(CANARY_VECTOR[1])}` })).toHaveLength(1);
    expect(findLeaks({ v: Float32Array.from(CANARY_VECTOR) })).not.toHaveLength(0);
    expect(findLeaks({ deep: [{ deeper: new Map([['k', CANARY.excerpt]]) }] })).toHaveLength(1);
    const err = Object.assign(new Error('message', { cause: new Error(`caused by ${CANARY.episode}`) }), { detail: 1 });
    expect(findLeaks(err)).not.toHaveLength(0);
    expect(findLeaks(Object.assign(new Error('safe'), { meta: { text: CANARY.query } }))).not.toHaveLength(0);
  });

  it('does not flag identifiers, counts and unrelated numbers', () => {
    expect(findLeaks({ namespace: NS, assertionId: 'a-1', count: 3, tookMs: 12.5, code: 'TRGT_X' })).toEqual([]);
    expect(findLeaks(new Error('Assertion a-1 not found in namespace canary-ns'))).toEqual([]);
  });
});

// ─── Scenario sanity ────────────────────────────────────────────────────────

describe('log-sensitivity scenario exercised the public API', () => {
  it('completed every successful step', () => {
    expect(succeeded).toEqual(
      expect.arrayContaining([
        'writeAssertion',
        'indexBatch (skip mode, missing id and provider failure)',
        'retrieve: hybrid with debug hook and links',
        'retrieve: trajectory',
        'assembleContext',
        'supersession',
        'closeAssertion',
        'reindexNamespace (staging-swap)',
        'reindexNamespace (in-place)',
        'reindexNamespace (skip mode, partial swap)',
        'deleteNamespace',
      ]),
    );
    expect(debugSteps.length).toBeGreaterThan(0);
  });

  it('emitted a meaningful amount of logging and metrics (guards against a vacuous canary)', () => {
    expect(logs.length).toBeGreaterThan(5);
    expect(new Set(logs.map((l) => l.code)).size).toBeGreaterThan(3);
    expect(new Set(metrics.map((m) => m.name)).size).toBeGreaterThan(3);
    expect(logs.some((l) => l.code === 'TRGT_INDEX_BATCH_SKIPPED')).toBe(true);
  });

  it.each(FAILING_LABELS)('failing call really throws: %s', (label) => {
    expect(failing.get(label)?.threw, `${label} did not throw`).toBe(true);
  });
});

// ─── The canary assertions ──────────────────────────────────────────────────

describe('no sensitive content in logs, metrics or errors', () => {
  it('log codes and field names/values contain no canary', () => {
    const leaks = logs.flatMap((entry, i) =>
      findLeaks({ code: entry.code, fields: entry.fields }).map((p) => `log[${String(i)}] ${entry.code} ${p}`),
    );
    expect(leaks).toEqual([]);
  });

  it('metric names, tag names and tag values contain no canary', () => {
    const leaks = metrics.flatMap((entry, i) => findLeaks(entry).map((p) => `metric[${String(i)}] ${entry.name} ${p}`));
    expect(leaks).toEqual([]);
  });

  it('metric tags are limited to strings and numbers', () => {
    for (const entry of metrics) {
      for (const [key, value] of Object.entries(entry.fields ?? {})) {
        expect(['string', 'number'], `${entry.name}.${key}`).toContain(typeof value);
      }
    }
  });

  it('results that report bad input without throwing carry no canary', () => {
    expect(returned.size).toBe(3);
    expect([...returned].flatMap(([label, value]) => findLeaks(value).map((p) => `${label} ${p}`))).toEqual([]);
  });

  it.each(FAILING_LABELS)('thrown error carries no canary in message or properties: %s', (label) => {
    const outcome = failing.get(label);
    expect(outcome?.threw).toBe(true);
    expect(findLeaks(outcome?.error)).toEqual([]);
  });
});
