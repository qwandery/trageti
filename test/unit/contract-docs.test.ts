import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ErrorCode } from '../../src/errors/index.js';

/**
 * Contract-docs check (TRG-T0-003).
 *
 * Error codes, `TRGT_*` log codes and `trageti.*` metric names are public
 * contract. Each one that exists in `src/` must have a row in the verification
 * matrix, so a new code cannot ship undocumented and untraceable to a test.
 *
 * The matrix is located through the specs index, never by a versioned
 * filename, so this test survives a spec version change.
 */
const ROOT = resolve(__dirname, '../..');
const SPECS_INDEX = join(ROOT, '_docs/specs/README.md');

function verificationMatrixPath(): string {
  const index = readFileSync(SPECS_INDEX, 'utf8');
  const row = index.split('\n').find((line) => /^\|\s*Verification matrix\s*\|/.test(line));
  if (!row) throw new Error('_docs/specs/README.md has no "Verification matrix" row');
  const link = /\]\(([^)]+)\)/.exec(row);
  if (!link?.[1]) throw new Error('The "Verification matrix" row in _docs/specs/README.md has no link');
  return resolve(dirname(SPECS_INDEX), link[1]);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const SOURCE = sourceFiles(join(ROOT, 'src'))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');
const MATRIX = readFileSync(verificationMatrixPath(), 'utf8');

/** Distinct matches of a global pattern's first capture group, sorted. */
function distinct(pattern: RegExp, text: string): string[] {
  return [...new Set([...text.matchAll(pattern)].map((m) => m[1] as string))].sort();
}

/** Names that have no backticked mention in the matrix. */
function undocumented(names: string[]): string[] {
  return names.filter((name) => !MATRIX.includes(`\`${name}\``));
}

describe('verification matrix covers the public contract surfaces', () => {
  it('finds contract surfaces in src (guards against a broken extractor)', () => {
    expect(Object.values(ErrorCode).length).toBeGreaterThan(30);
    expect(distinct(/'(TRGT_[A-Z0-9_]+)/g, SOURCE).length).toBeGreaterThan(10);
    expect(distinct(/'(trageti\.[A-Za-z0-9_.]+)'/g, SOURCE).length).toBeGreaterThan(3);
  });

  it('every ErrorCode value has a matrix row', () => {
    expect(undocumented(Object.values(ErrorCode).sort())).toEqual([]);
  });

  it('every TRGT_* log code has a matrix row', () => {
    expect(undocumented(distinct(/'(TRGT_[A-Z0-9_]+)/g, SOURCE))).toEqual([]);
  });

  it('every trageti.* metric name has a matrix row', () => {
    expect(undocumented(distinct(/'(trageti\.[A-Za-z0-9_.]+)'/g, SOURCE))).toEqual([]);
  });
});
