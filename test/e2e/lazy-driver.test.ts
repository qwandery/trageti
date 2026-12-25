import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Lazy driver loading (TRG-T2-019).
 *
 * The built artifact is packed with `npm pack` and unpacked into a temporary
 * fixture project under the OS temp directory, outside this repository, so
 * module resolution cannot reach the repository's own `better-sqlite3`. The
 * fixture installs the drop-in fork `better-sqlite3-multiple-ciphers` under its
 * own name only (linked from this repository's dev dependencies, no network).
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const nodeModules = (name: string): string => join(repoRoot, 'node_modules', name);

let fixture = '';
let aliasFixture = '';

function linkDependency(project: string, name: string, target: string): void {
  symlinkSync(target, join(project, 'node_modules', name), 'dir');
}

function makeProject(name: string): string {
  const project = join(fixture, name);
  mkdirSync(join(project, 'node_modules'), { recursive: true });
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name, private: true }));
  return project;
}

function run(project: string, file: string, source: string): { status: number | null; stdout: string; stderr: string } {
  const path = join(project, file);
  writeFileSync(path, source);
  const result = spawnSync(process.execPath, [path], { cwd: project, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const JOURNEY_BODY = `
  const database = new Database(path);
  const store = await TragetiStore.create({
    database,
    requireHostHandle: true,
    // A host-opened connection is not prepared unless the host asks (D-16).
    // This asks for WAL and for sqlite-vec to be loaded into the connection.
    prepare: {},
    namespace: 'lazy-e2e',
    embeddingDimension: 4,
    embeddingProvider: new MockEmbeddingProvider({ dimension: 4 }),
  });
  await store.writeEpisode({
    id: 'ep-1', namespace: 'lazy-e2e', position: 1, occurredAt: '2024-01-01T00:00:00Z',
    type: 'document', content: 'Episode about blue widgets.',
  });
  await store.writeAssertion({
    id: 'a-1', namespace: 'lazy-e2e', type: 'fact', content: 'Blue widgets are available.',
    validFrom: 1, validUntil: null, confidence: 0.9, sourceEpisodeId: 'ep-1',
    entityId: 'w', entityType: 'product',
    citations: [{ id: 'a-1:c0', episodeId: 'ep-1', sourceRef: 'doc:1', excerpt: 'blue widgets' }],
  });
  await store.indexBatch([{ assertionId: 'a-1' }]);
  const hybrid = await store.retrieve({
    namespace: 'lazy-e2e', queryText: 'blue widgets', retrievalStrategy: 'hybrid', temporalAnchor: 1,
  });
  console.log(JSON.stringify({ ids: hybrid.results.map((r) => r.id), strategy: hybrid.meta.retrievalStrategy }));
  await store.close();
  database.close();
`;

beforeAll(() => {
  const dist = join(repoRoot, 'dist');
  if (!existsSync(join(dist, 'index.js')) || !existsSync(join(dist, 'index.cjs'))) {
    throw new Error('dist/ is missing: run `npm run build` before the e2e suite');
  }
  fixture = mkdtempSync(join(tmpdir(), 'trageti-lazy-driver-'));

  const pack = spawnSync('npm', ['pack', '--silent', '--pack-destination', fixture], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (pack.status !== 0) throw new Error(`npm pack failed: ${pack.stderr}`);
  const tarball = join(fixture, pack.stdout.trim().split('\n').pop() ?? '');

  const extract = (project: string): void => {
    const target = join(project, 'node_modules', 'trageti');
    mkdirSync(target, { recursive: true });
    const tar = spawnSync('tar', ['-xzf', tarball, '-C', target, '--strip-components=1']);
    if (tar.status !== 0) throw new Error(`tar failed: ${String(tar.stderr)}`);
  };

  // Fixture 1: the fork under its own name; no `better-sqlite3` anywhere.
  const forkOnly = makeProject('fork-only');
  extract(forkOnly);
  linkDependency(forkOnly, 'better-sqlite3-multiple-ciphers', nodeModules('better-sqlite3-multiple-ciphers'));
  linkDependency(forkOnly, 'sqlite-vec', nodeModules('sqlite-vec'));

  // Fixture 2: the documented npm alias (`better-sqlite3@npm:better-sqlite3-multiple-ciphers`),
  // which installs the fork under the name `better-sqlite3`.
  aliasFixture = makeProject('alias');
  extract(aliasFixture);
  linkDependency(aliasFixture, 'better-sqlite3', nodeModules('better-sqlite3-multiple-ciphers'));
  linkDependency(aliasFixture, 'sqlite-vec', nodeModules('sqlite-vec'));
});

afterAll(() => {
  if (fixture !== '') rmSync(fixture, { recursive: true, force: true });
});

describe('lazy driver loading (TRG-T2-019)', () => {
  it('fixture really has no better-sqlite3 resolvable', () => {
    const result = run(
      join(fixture, 'fork-only'),
      'resolve.cjs',
      `try { require.resolve('better-sqlite3'); console.log('resolved'); } catch (e) { console.log(e.code); }`,
    );
    expect(result.stdout.trim()).toBe('MODULE_NOT_FOUND');
  });

  it('ESM import and CJS require resolve without better-sqlite3', () => {
    const project = join(fixture, 'fork-only');
    const esm = run(project, 'import.mjs', `const m = await import('trageti'); console.log(typeof m.TragetiStore);`);
    expect(esm.stderr).toBe('');
    expect(esm.stdout.trim()).toBe('function');
    const cjs = run(project, 'require.cjs', `const m = require('trageti'); console.log(typeof m.TragetiStore);`);
    expect(cjs.stderr).toBe('');
    expect(cjs.stdout.trim()).toBe('function');
  });

  it('completes a write-and-retrieve journey on a handle opened by the fork', () => {
    const project = join(fixture, 'fork-only');
    const result = run(
      project,
      'journey.mjs',
      `
      import Database from 'better-sqlite3-multiple-ciphers';
      import { TragetiStore, MockEmbeddingProvider } from 'trageti';
      import { join } from 'node:path';
      const path = join(${JSON.stringify(project)}, 'journey.db');
      ${JOURNEY_BODY}
      `,
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout.trim()) as { ids: string[]; strategy: string };
    expect(out.ids).toEqual(['a-1']);
    expect(out.strategy).toBe('hybrid');
  });

  it('opening by path without the peer throws MissingPeerDependencyError', () => {
    const project = join(fixture, 'fork-only');
    const result = run(
      project,
      'by-path.mjs',
      `
      import { TragetiStore, MissingPeerDependencyError } from 'trageti';
      import { join } from 'node:path';
      const path = join(${JSON.stringify(project)}, 'never-created.db');
      try {
        await TragetiStore.create({ database: path, namespace: 'x' });
        console.log('no error');
      } catch (e) {
        console.log(JSON.stringify({
          isMissing: e instanceof MissingPeerDependencyError,
          pkg: e.packageName,
          message: e.message,
        }));
      }
      `,
    );
    expect(result.stderr).toBe('');
    const out = JSON.parse(result.stdout.trim()) as { isMissing: boolean; pkg: string; message: string };
    expect(out.isMissing).toBe(true);
    expect(out.pkg).toBe('better-sqlite3');
    expect(out.message).toContain('npm install better-sqlite3');
    expect(existsSync(join(project, 'never-created.db'))).toBe(false);
  });

  it('the npm-alias install lets trageti open a path itself (CJS entry point)', () => {
    const project = aliasFixture;
    const result = run(
      project,
      'alias.cjs',
      `
      const { TragetiStore, MockEmbeddingProvider } = require('trageti');
      (async () => {
        const store = await TragetiStore.create({
          database: require('node:path').join(${JSON.stringify(project)}, 'alias.db'),
          namespace: 'alias', embeddingDimension: 4,
          embeddingProvider: new MockEmbeddingProvider({ dimension: 4 }),
        });
        console.log(typeof store.retrieve);
        await store.close();
      })();
      `,
    );
    expect(result.stderr).toBe('');
    expect(result.stdout.trim()).toBe('function');
  });
});
