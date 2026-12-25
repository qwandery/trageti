/**
 * Child process for test/integration/multi-process.test.ts. Not a test file.
 *
 * Usage: node --import tsx multi-process-worker.ts '<json config>'
 * Prints exactly one JSON line with its result on stdout (writer role), or the
 * line "LOCKED" once it holds the namespace lock (lock-holder role).
 */
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { TragetiStore } from '../../src/index.js';
import type { EmbeddingProvider } from '../../src/domain/types.js';

interface WriterConfig {
  role: 'writer';
  file: string;
  workerId: string;
  count: number;
  sharedNamespace: string;
  sharedEpisodeId: string;
  rootAssertionId: string;
  /** Epoch milliseconds at which every writer starts, so that they overlap. */
  startAt: number;
}

interface LockHolderConfig {
  role: 'lock-holder';
  file: string;
  namespace: string;
  heartbeatMs: number;
  staleAfterMs: number;
}

export interface WriterResult {
  workerId: string;
  written: number;
  busyRetries: number;
  wonRoot: boolean;
  /** Error codes seen, excluding retried STORE_BUSY. 'UNTYPED' marks an error with no code. */
  errorCodes: string[];
}

function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNTYPED';
}

function open(file: string): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** Retry a write while the database is busy. Any other error is returned. */
async function withBusyRetry<T>(
  run: () => Promise<T>,
  onBusy: () => void,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  for (;;) {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      if (codeOf(err) !== 'STORE_BUSY') return { ok: false, error: err };
      onBusy();
      await new Promise((resolve) => setTimeout(resolve, 1 + Math.floor(Math.random() * 4)));
    }
  }
}

async function runWriter(config: WriterConfig): Promise<void> {
  const db = open(config.file);
  const namespace = `worker-${config.workerId}`;
  const result: WriterResult = {
    workerId: config.workerId,
    written: 0,
    busyRetries: 0,
    wonRoot: false,
    errorCodes: [],
  };
  const onBusy = (): void => {
    result.busyRetries++;
  };

  const created = await withBusyRetry(() => TragetiStore.create({ database: db, namespace }), onBusy);
  if (!created.ok) {
    result.errorCodes.push(codeOf(created.error));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const store = created.value;
  // TragetiStore.create applies its default busy_timeout to the connection.
  // Remove the driver-level wait so contention reaches the typed busy error.
  db.pragma('busy_timeout = 0');
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, config.startAt - Date.now())));

  // Every worker tries to supersede the same assertion. Exactly one may win.
  const root = await withBusyRetry(
    () =>
      store.writeAssertion({
        id: `${config.workerId}:successor`,
        namespace: config.sharedNamespace,
        type: 'fact',
        content: `successor from ${config.workerId}`,
        validFrom: 2,
        confidence: 1,
        sourceEpisodeId: config.sharedEpisodeId,
        supersedesId: config.rootAssertionId,
        citations: [
          { id: `${config.workerId}:successor:c`, episodeId: config.sharedEpisodeId, sourceRef: 'ref', excerpt: 'x' },
        ],
      }),
    onBusy,
  );
  if (root.ok) result.wonRoot = true;
  else if (codeOf(root.error) !== 'VALIDATION_ERROR') result.errorCodes.push(codeOf(root.error));

  for (let i = 0; i < config.count; i++) {
    const episodeId = `${config.workerId}:ep-${String(i)}`;
    const assertionId = `${config.workerId}:a-${String(i)}`;
    const written = await withBusyRetry(
      () =>
        store.writeEpisodeBundle({
          episode: {
            id: episodeId,
            namespace,
            position: i + 1,
            occurredAt: '',
            type: 'doc',
            content: `episode ${String(i)}`,
          },
          assertions: [
            {
              id: assertionId,
              namespace,
              type: 'fact',
              content: `fact ${String(i)} from ${config.workerId}`,
              validFrom: i + 1,
              confidence: 1,
              sourceEpisodeId: episodeId,
              ...(i > 0 && { supersedesId: `${config.workerId}:a-${String(i - 1)}` }),
              citations: [{ id: `${assertionId}:c`, episodeId, sourceRef: 'ref', excerpt: 'x' }],
            },
          ],
        }),
      onBusy,
    );
    if (written.ok) result.written++;
    else result.errorCodes.push(codeOf(written.error));
  }

  await store.close();
  db.close();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

async function runLockHolder(config: LockHolderConfig): Promise<void> {
  const db = open(config.file);
  sqliteVec.load(db);
  db.pragma('busy_timeout = 2000');
  const store = await TragetiStore.create({
    database: db,
    namespace: config.namespace,
    embeddingDimension: 4,
    operationLocks: { heartbeatMs: config.heartbeatMs, staleAfterMs: config.staleAfterMs },
  });
  // The provider never answers: the reindex holds its lock until this process dies.
  const never: EmbeddingProvider = {
    name: 'never',
    dimension: 4,
    embed: () => {
      process.stdout.write('LOCKED\n');
      return new Promise<Float32Array[]>(() => undefined);
    },
  };
  void store.reindexNamespace(config.namespace, { embeddingProvider: never });
  // Keep the event loop alive; the heartbeat timer is unref'd.
  setInterval(() => undefined, 1000);
}

const config = JSON.parse(process.argv[2] ?? '{}') as WriterConfig | LockHolderConfig;
const main = config.role === 'writer' ? runWriter(config) : runLockHolder(config);
main.catch((err: unknown) => {
  process.stderr.write(`worker failed: ${codeOf(err)} ${err instanceof Error ? err.message : ''}\n`);
  process.exitCode = 1;
});
