import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Dependency guard (TRG-T2-032, hard boundary in the roadmap).
 *
 * trageti MUST NOT depend on any downstream host application. This test fails
 * if the root manifest or any import in `src/` reaches `@qwandery/*`, or any
 * package the root manifest does not declare, and if a runtime dependency
 * carries a copyleft licence.
 */
const ROOT = resolve(__dirname, '../..');

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  license?: unknown;
}

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const SPECIFIER_PATTERNS: readonly RegExp[] = [
  // import x from '...', import type { X } from '...', export { X } from '...', export * from '...'
  /(?:^|[\s}*])from\s*['"]([^'"\n]+)['"]/gm,
  // import '...' (side-effect import)
  /(?:^|[\s;])import\s*['"]([^'"\n]+)['"]/gm,
  // import('...') and require('...')
  /\b(?:import|require)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

/** Every module specifier referenced by import, export-from, dynamic import or require. */
function extractSpecifiers(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of text.matchAll(pattern)) found.add(match[1] as string);
  }
  return [...found].sort();
}

function isRelative(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');
}

/** `@scope/name/sub/path` -> `@scope/name`; `name/sub` -> `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] as string);
}

/** Specifiers that are neither relative, `node:` builtins, nor declared packages. */
function undeclaredSpecifiers(specifiers: readonly string[], declared: ReadonlySet<string>): string[] {
  return specifiers.filter((s) => {
    if (isRelative(s) || s.startsWith('node:')) return false;
    return !declared.has(packageName(s));
  });
}

const COPYLEFT =
  /\b(?:A?GPL|LGPL|SSPL|EUPL)\b|GNU\s+(?:Affero|Lesser)?\s*General Public|[ -](?:A?GPL|LGPL|SSPL|EUPL)-?\d/i;

function isCopyleft(license: string): boolean {
  return COPYLEFT.test(license);
}

function licenseOf(manifest: Manifest): string {
  const { license } = manifest;
  if (typeof license === 'string') return license;
  if (typeof license === 'object' && license !== null && typeof (license as { type?: unknown }).type === 'string') {
    return (license as { type: string }).type;
  }
  return '';
}

const ROOT_MANIFEST = readManifest(join(ROOT, 'package.json'));
const DECLARED = new Set([
  ...Object.keys(ROOT_MANIFEST.dependencies ?? {}),
  ...Object.keys(ROOT_MANIFEST.peerDependencies ?? {}),
]);

describe('dependency guard: root manifest', () => {
  it.each(['dependencies', 'peerDependencies', 'optionalDependencies'] as const)(
    '%s never reference @qwandery/*',
    (field) => {
      const names = Object.keys(ROOT_MANIFEST[field] ?? {});
      expect(names.filter((n) => n.startsWith('@qwandery/'))).toEqual([]);
    },
  );
});

describe('dependency guard: src imports', () => {
  const files = sourceFiles(join(ROOT, 'src'));
  const perFile = files.map((file) => ({ file, specifiers: extractSpecifiers(readFileSync(file, 'utf8')) }));

  it('finds source files and imports (guards against a broken extractor)', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(perFile.flatMap((f) => f.specifiers).filter((s) => !isRelative(s)).length).toBeGreaterThan(0);
  });

  it('no src file references @qwandery/', () => {
    const offenders = perFile
      .filter((f) => f.specifiers.some((s) => s.includes('@qwandery/')))
      .map((f) => f.file.replace(`${ROOT}/`, ''));
    expect(offenders).toEqual([]);
  });

  it('every non-relative, non-node: import is a declared dependency or peer dependency', () => {
    const offenders = perFile.flatMap((f) =>
      undeclaredSpecifiers(f.specifiers, DECLARED).map((s) => `${f.file.replace(`${ROOT}/`, '')}: ${s}`),
    );
    expect(offenders).toEqual([]);
  });
});

describe('dependency guard: licences', () => {
  const runtime = [
    ...Object.keys(ROOT_MANIFEST.dependencies ?? {}),
    ...Object.keys(ROOT_MANIFEST.optionalDependencies ?? {}),
    // Peer dependencies are installed alongside trageti in every consumer, so they count.
    ...Object.keys(ROOT_MANIFEST.peerDependencies ?? {}),
  ];

  it('has runtime packages to check (guards against a vacuous pass)', () => {
    expect(runtime.length).toBeGreaterThan(0);
  });

  it.each(runtime)('%s is installed and has no copyleft licence', (name) => {
    const manifestPath = join(ROOT, 'node_modules', name, 'package.json');
    expect(existsSync(manifestPath), `${name} must be installed to check its licence`).toBe(true);
    const license = licenseOf(readManifest(manifestPath));
    expect(license, `${name} declares no licence`).not.toBe('');
    expect(isCopyleft(license), `${name} has copyleft licence "${license}"`).toBe(false);
  });
});

describe('dependency guard self-tests', () => {
  it('extracts every specifier form and ignores strings that merely contain "from"', () => {
    const sample = `
import Database from 'better-sqlite3';
import type { Database as D } from "better-sqlite3/types";
import { a,
  b } from '@scope/pkg/sub';
export { x } from './local.js';
export * from '../up.js';
import 'side-effect-pkg';
import { createHash } from 'node:crypto';
const v = require('sqlite-vec') as unknown;
const m = await import('lazy-pkg');
const col = 'valid_from';
const err = finiteNumberError(tw.from, 'temporalWindow.from');
`;
    expect(extractSpecifiers(sample)).toEqual(
      [
        '../up.js',
        './local.js',
        '@scope/pkg/sub',
        'better-sqlite3',
        'better-sqlite3/types',
        'lazy-pkg',
        'node:crypto',
        'side-effect-pkg',
        'sqlite-vec',
      ].sort(),
    );
  });

  it('derives package names for scoped and deep specifiers', () => {
    expect(packageName('@scope/pkg/deep/path')).toBe('@scope/pkg');
    expect(packageName('@scope/pkg')).toBe('@scope/pkg');
    expect(packageName('pkg/deep')).toBe('pkg');
    expect(packageName('pkg')).toBe('pkg');
  });

  it('flags undeclared packages, including @qwandery/*, but not relative or node: imports', () => {
    const declared = new Set(['better-sqlite3']);
    expect(
      undeclaredSpecifiers(
        [
          './a.js',
          '../b.js',
          'node:fs',
          'better-sqlite3',
          'better-sqlite3/x',
          '@qwandery/cairn-core/database',
          'lodash',
        ],
        declared,
      ),
    ).toEqual(['@qwandery/cairn-core/database', 'lodash']);
  });

  it('detects copyleft licence strings and accepts permissive ones', () => {
    for (const bad of [
      'GPL-3.0',
      'GPL-2.0-or-later',
      'AGPL-3.0-only',
      'LGPL-2.1',
      'SSPL-1.0',
      'EUPL-1.2',
      '(MIT OR GPL-3.0)',
    ]) {
      expect(isCopyleft(bad), bad).toBe(true);
    }
    for (const good of ['MIT', 'Apache-2.0', '(MIT OR Apache-2.0)', 'ISC', 'BSD-3-Clause', '(MIT OR WTFPL)']) {
      expect(isCopyleft(good), good).toBe(false);
    }
  });

  it('reads the licence from string and legacy object forms', () => {
    expect(licenseOf({ license: 'MIT' })).toBe('MIT');
    expect(licenseOf({ license: { type: 'GPL-3.0' } })).toBe('GPL-3.0');
    expect(licenseOf({})).toBe('');
  });
});
