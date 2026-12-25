import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { TragetiStore, prepareDatabase } from '../../src/index.js';

/**
 * `prepareDatabase({ sqliteVecPath })` (TRG-T3-011): load the sqlite-vec
 * extension from a file the host bundles, as an Electron or Tauri sidecar must.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-vecpath-'));
  dirs.push(dir);
  return dir;
}

/** Copy the platform extension out of node_modules, as a bundler would. */
function bundledExtension(): string {
  const source = sqliteVec.getLoadablePath();
  const target = join(tempDir(), basename(source));
  copyFileSync(source, target);
  return target;
}

function vecVersion(db: Database.Database): string | null {
  try {
    return (db.prepare('SELECT vec_version() AS v').get() as { v: string }).v;
  } catch {
    return null;
  }
}

describe('prepareDatabase sqliteVecPath', () => {
  it('loads the extension from the given file', () => {
    const db = prepareDatabase(new Database(':memory:'), { sqliteVecPath: bundledExtension() });
    expect(vecVersion(db)).toMatch(/^v?\d+\.\d+/);
    db.close();
  });

  it('a store prepared this way indexes and retrieves vectors', async () => {
    const store = await TragetiStore.create({
      database: ':memory:',
      namespace: 'vecpath',
      embeddingDimension: 4,
      prepare: { sqliteVecPath: bundledExtension() },
    });
    await store.writeEpisode({
      id: 'ep',
      namespace: 'vecpath',
      position: 1,
      occurredAt: '',
      type: 'doc',
      content: 'e',
    });
    await store.writeAssertion({
      id: 'a-1',
      namespace: 'vecpath',
      type: 'fact',
      content: 'c',
      validFrom: 1,
      confidence: 1,
      sourceEpisodeId: 'ep',
      citations: [{ id: 'c-1', episodeId: 'ep', sourceRef: 'r', excerpt: 'x' }],
    });
    await store.indexAssertion('a-1', new Float32Array([1, 0, 0, 0]));
    const { results, meta } = await store.retrieve({
      namespace: 'vecpath',
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      retrievalStrategy: 'vector',
      temporalAnchor: 5,
    });
    expect(results.map((r) => r.id)).toEqual(['a-1']);
    expect(meta.vectorApplied).toBe(true);
    await store.close();
  });

  it('rejects a relative path before loading anything', () => {
    const db = new Database(':memory:');
    expect(() => prepareDatabase(db, { sqliteVecPath: 'vec0.so' })).toThrow(/must be an absolute path/);
    expect(vecVersion(db)).toBeNull();
    db.close();
  });

  it('rejects a path that is missing or is a directory', () => {
    const db = new Database(':memory:');
    const dir = tempDir();
    for (const path of [join(dir, 'missing.so'), dir]) {
      expect(() => prepareDatabase(db, { sqliteVecPath: path })).toThrow(/does not point to a file/);
    }
    expect(vecVersion(db)).toBeNull();
    db.close();
  });

  it('reports a file that is not a loadable extension as a typed error', () => {
    const db = new Database(':memory:');
    const bogus = join(tempDir(), 'vec0.so');
    writeFileSync(bogus, 'not a shared library');
    expect(() => prepareDatabase(db, { sqliteVecPath: bogus })).toThrow(
      expect.objectContaining({ code: 'MISSING_PEER_DEPENDENCY' }) as Error,
    );
    db.close();
  });

  it('is ignored when loadSqliteVec is false', () => {
    const db = prepareDatabase(new Database(':memory:'), {
      loadSqliteVec: false,
      sqliteVecPath: '/nonexistent/vec0.so',
    });
    expect(vecVersion(db)).toBeNull();
    db.close();
  });
});
