import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ErrorCode, TragetiStore } from '../../src/index.js';
import type { Logger } from '../../src/internal/logger.js';
import type { WriterResult } from '../helpers/multi-process-worker.js';
import { citationFor } from '../fixtures/scenario.js';

/**
 * Several processes writing one database file (TRG-T2-016; amendment A-13).
 *
 * Real child processes, real file, WAL mode. The properties checked are the
 * ones a host with more than one writer process depends on: no lost writes,
 * no untyped errors, one successor per superseded assertion, and recovery
 * from a lock holder that was killed.
 */
const WORKER = resolve(__dirname, '../helpers/multi-process-worker.ts');
const SHARED = 'shared';
const WRITERS = 4;
const WRITES_PER_WORKER = 200;

const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-mp-'));
  dirs.push(dir);
  return join(dir, 'store.db');
}

function openDb(file: string): Database.Database {
  const db = new Database(file);
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

function startWorker(config: Record<string, unknown>): ChildProcess {
  const child = spawn(process.execPath, ['--import', 'tsx', WORKER, JSON.stringify(config)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return child;
}

/** Resolve with the child's stdout once it exits with code 0; reject otherwise. */
function finished(child: ChildProcess): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let out = '';
    let err = '';
    child.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString()));
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise(out);
      else reject(new Error(`worker exited with code ${String(code)}: ${err}`));
    });
  });
}

/** Resolve when the child prints `line`. */
function printed(child: ChildProcess, line: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    let out = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      if (out.includes(line)) resolvePromise();
    });
    child.on('exit', (code) => reject(new Error(`worker exited (${String(code)}) before printing ${line}`)));
  });
}

async function seedShared(file: string): Promise<void> {
  const db = openDb(file);
  const store = await TragetiStore.create({ database: db, namespace: SHARED, embeddingDimension: 4 });
  await store.writeEpisode({
    id: 'shared:ep',
    namespace: SHARED,
    position: 1,
    occurredAt: '',
    type: 'doc',
    content: 'shared',
  });
  await store.writeAssertion({
    id: 'shared:root',
    namespace: SHARED,
    type: 'fact',
    content: 'root fact',
    validFrom: 1,
    confidence: 1,
    sourceEpisodeId: 'shared:ep',
    citations: [citationFor('shared:root', 'shared:ep')],
  });
  await store.close();
  db.close();
}

describe('multiple writer processes on one database file (TRG-T2-016)', () => {
  it('loses no write, raises no untyped error and keeps every invariant', async () => {
    const file = tempFile();
    await seedShared(file);

    // All writers start at the same instant, after every process has booted.
    const startAt = Date.now() + 2500;
    const workers = Array.from({ length: WRITERS }, (_v, i) =>
      startWorker({
        role: 'writer',
        file,
        workerId: `w${String(i)}`,
        count: WRITES_PER_WORKER,
        sharedNamespace: SHARED,
        sharedEpisodeId: 'shared:ep',
        rootAssertionId: 'shared:root',
        startAt,
      }),
    );
    const results = (await Promise.all(workers.map(finished))).map((out) => JSON.parse(out.trim()) as WriterResult);

    // No untyped error, and no typed error other than the retried busy.
    expect(results.flatMap((r) => r.errorCodes)).toEqual([]);
    // No lost write: every worker's every bundle is on disk.
    expect(results.map((r) => r.written)).toEqual(Array.from({ length: WRITERS }, () => WRITES_PER_WORKER));
    // The run really did contend for the write lock.
    expect(results.reduce((sum, r) => sum + r.busyRetries, 0)).toBeGreaterThan(0);
    // Exactly one process won the race to supersede the shared assertion.
    expect(results.filter((r) => r.wonRoot)).toHaveLength(1);

    const db = openDb(file);
    const count = (sql: string): number => (db.prepare(sql).get() as { c: number }).c;
    const expected = WRITERS * WRITES_PER_WORKER;
    expect(count("SELECT COUNT(*) AS c FROM trageti_episodes WHERE namespace LIKE 'worker-%'")).toBe(expected);
    expect(count("SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace LIKE 'worker-%'")).toBe(expected);
    // One successor per superseded assertion, everywhere.
    expect(
      count(
        'SELECT COUNT(*) AS c FROM (SELECT supersedes_id FROM trageti_assertions WHERE supersedes_id IS NOT NULL GROUP BY supersedes_id HAVING COUNT(*) > 1)',
      ),
    ).toBe(0);
    expect(count("SELECT COUNT(*) AS c FROM trageti_assertions WHERE supersedes_id = 'shared:root'")).toBe(1);
    expect(db.prepare("SELECT valid_until FROM trageti_assertions WHERE id = 'shared:root'").get()).toEqual({
      valid_until: 2,
    });
    // Each worker's chain has exactly one open head.
    expect(
      count("SELECT COUNT(*) AS c FROM trageti_assertions WHERE namespace LIKE 'worker-%' AND valid_until IS NULL"),
    ).toBe(WRITERS);
    // Every assertion has at least one citation.
    expect(
      count(
        'SELECT COUNT(*) AS c FROM trageti_assertions a WHERE NOT EXISTS (SELECT 1 FROM trageti_citations c WHERE c.assertion_id = a.id)',
      ),
    ).toBe(0);
    // The full-text index matches the table.
    expect(count("SELECT COUNT(*) AS c FROM trageti_fulltext WHERE trageti_fulltext MATCH 'fact'")).toBe(expected + 1);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  }, 120_000);

  it("another process's reindex lock rejects writes, and a killed holder is recovered", async () => {
    const file = tempFile();
    await seedShared(file);
    const heartbeatMs = 100;
    const staleAfterMs = 600;

    const holder = startWorker({ role: 'lock-holder', file, namespace: SHARED, heartbeatMs, staleAfterMs });
    await printed(holder, 'LOCKED');

    const warned: string[] = [];
    const noop = (): void => undefined;
    const logger: Logger = { debug: noop, info: noop, error: noop, warn: (code) => void warned.push(code) };
    const db = openDb(file);
    const store = await TragetiStore.create({
      database: db,
      namespace: SHARED,
      embeddingDimension: 4,
      logger,
      operationLocks: { heartbeatMs, staleAfterMs },
    });
    const write = (id: string) =>
      store.writeAssertion({
        id,
        namespace: SHARED,
        type: 'fact',
        content: 'written by the second process',
        validFrom: 5,
        confidence: 1,
        sourceEpisodeId: 'shared:ep',
        citations: [citationFor(id, 'shared:ep')],
      });

    // The lock taken in the other process blocks this one.
    await expect(write('shared:blocked')).rejects.toMatchObject({ code: ErrorCode.NAMESPACE_OPERATION_LOCKED });

    // While the holder is alive its heartbeat keeps the lock fresh, well past
    // the stale threshold.
    await new Promise((r) => setTimeout(r, staleAfterMs * 2));
    await expect(write('shared:blocked')).rejects.toMatchObject({ code: ErrorCode.NAMESPACE_OPERATION_LOCKED });
    expect(warned).not.toContain('TRGT_NAMESPACE_LOCK_STALE_CLEARED');

    // Kill the holder without letting it clean up.
    const gone = new Promise((r) => holder.on('exit', r));
    holder.kill('SIGKILL');
    await gone;

    // Once the heartbeat has been silent for the stale threshold, the lock is
    // cleared and writes resume.
    await new Promise((r) => setTimeout(r, staleAfterMs + 200));
    await expect(write('shared:recovered')).resolves.toMatchObject({ id: 'shared:recovered' });
    expect(warned.filter((c) => c === 'TRGT_NAMESPACE_LOCK_STALE_CLEARED')).toHaveLength(1);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    await store.close();
    db.close();
  }, 60_000);
});
