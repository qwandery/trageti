import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Platform guards for phase T3.
 *
 * - vec0 SQL stays confined to a short list of files (TRG-T3-009), so a
 *   sqlite-vec upgrade has a known, small blast radius.
 * - The manifest declares the supported runtime and peer ranges (TRG-T3-004,
 *   TRG-T3-008, TRG-T3-010).
 */
const ROOT = resolve(__dirname, '../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** Strip comments so prose that mentions vec0 does not count as SQL. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

// Function-call or DDL forms only: `vec0(`, `vec_distance_cosine(`, `vec_version(`...
const VEC_SQL = /\bUSING\s+vec0\b|\bvec_[a-z0-9_]+\s*\(/i;

/** The only files that may contain vec0 SQL, and why. */
const VEC_SQL_ALLOWED: Record<string, string> = {
  'src/db/repositories/EmbeddingRepository.ts': 'creates, fills and drops vec0 tables',
  'src/pipeline/retrieve.ts': 'the vector candidate query (Step 2)',
  'src/store/TragetiStore.ts': 'probes whether the extension is loaded (ensureVectorReady path)',
};

describe('vec0 SQL confinement (TRG-T3-009)', () => {
  it('the pattern matches real vec0 SQL and ignores comments', () => {
    expect(VEC_SQL.test('CREATE VIRTUAL TABLE t USING vec0(a TEXT)')).toBe(true);
    expect(VEC_SQL.test('SELECT vec_distance_cosine(e, ?)')).toBe(true);
    expect(VEC_SQL.test(code('// uses vec_distance_cosine(x)\nconst a = 1;'))).toBe(false);
    expect(VEC_SQL.test('const dimension = vector.length')).toBe(false);
  });

  it('only the allowed files contain vec0 SQL', () => {
    const offenders = sourceFiles(join(ROOT, 'src'))
      .filter((file) => VEC_SQL.test(code(readFileSync(file, 'utf8'))))
      .map((file) => relative(ROOT, file).split('\\').join('/'))
      .sort();
    expect(offenders).toEqual(Object.keys(VEC_SQL_ALLOWED).sort());
  });
});

describe('package manifest', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    engines: { node: string };
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional?: boolean }>;
    dependencies?: Record<string, string>;
  };

  it('requires Node 22 or later, and the build targets it (TRG-T3-004)', () => {
    expect(pkg.engines.node).toBe('>=22.0.0');
    expect(readFileSync(join(ROOT, 'tsup.config.ts'), 'utf8')).toContain("target: 'node22'");
  });

  it('bounds the sqlite-vec peer to the tested 0.x line (TRG-T3-008)', () => {
    // A caret on 0.x allows patch releases only: 0.1.x, never 0.2.
    expect(pkg.peerDependencies['sqlite-vec']).toMatch(/^\^0\.\d+\.\d+$/);
  });

  it('declares the lowest tested better-sqlite3 major as the peer floor (TRG-T3-010)', () => {
    expect(pkg.peerDependencies['better-sqlite3']).toBe('>=11.0.0');
  });

  it('keeps both peers optional and ships no runtime dependency', () => {
    expect(pkg.peerDependenciesMeta['better-sqlite3']?.optional).toBe(true);
    expect(pkg.peerDependenciesMeta['sqlite-vec']?.optional).toBe(true);
    expect(pkg.dependencies ?? {}).toEqual({});
  });
});
