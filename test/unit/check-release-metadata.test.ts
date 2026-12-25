import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * scripts/check-release-metadata.mjs (TRG-T1-011). The script is run as CI
 * runs it, as a child process, against fixture repositories.
 */
const SCRIPT = resolve(__dirname, '../../scripts/check-release-metadata.mjs');

interface Fixture {
  version: string;
  lockVersion?: string;
  lockRootVersion?: string;
  changelogVersion?: string | null;
  pre?: { mode: string; tag: string } | null;
  publishTag?: string | null;
}

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(f: Fixture): string {
  const dir = mkdtempSync(join(tmpdir(), 'trageti-release-meta-'));
  created.push(dir);
  const pkg: Record<string, unknown> = { name: 'fixture', version: f.version };
  if (f.publishTag) pkg['publishConfig'] = { tag: f.publishTag };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify({
      name: 'fixture',
      version: f.lockVersion ?? f.version,
      packages: { '': { name: 'fixture', version: f.lockRootVersion ?? f.version } },
    }),
  );
  if (f.changelogVersion !== null) {
    writeFileSync(
      join(dir, 'CHANGELOG.md'),
      `# Changelog\n\n## ${f.changelogVersion ?? f.version}\n\n- change\n\n## 0.0.1\n`,
    );
  }
  if (f.pre) {
    mkdirSync(join(dir, '.changeset'));
    writeFileSync(join(dir, '.changeset', 'pre.json'), JSON.stringify(f.pre));
  }
  return dir;
}

function run(root: string): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

const ALPHA: Fixture = { version: '1.2.3-alpha.4', pre: { mode: 'pre', tag: 'alpha' }, publishTag: 'alpha' };

describe('check-release-metadata', () => {
  it('passes for a consistent prerelease', () => {
    expect(run(fixture(ALPHA))).toEqual({ status: 0, stderr: '' });
  });

  it('passes for a consistent stable release', () => {
    expect(run(fixture({ version: '1.2.3' })).status).toBe(0);
    expect(run(fixture({ version: '1.2.3', publishTag: 'latest', pre: { mode: 'exit', tag: 'rc' } })).status).toBe(0);
  });

  it('passes for this repository', () => {
    expect(run(resolve(__dirname, '../..'))).toEqual({ status: 0, stderr: '' });
  });

  const failures: Array<[string, Fixture, string]> = [
    [
      'a stale lockfile version',
      { ...ALPHA, lockVersion: '1.2.3-alpha.3' },
      'package-lock.json: "version" is 1.2.3-alpha.3',
    ],
    [
      'a stale lockfile root package version',
      { ...ALPHA, lockRootVersion: '1.2.3-alpha.3' },
      'packages[""].version is 1.2.3-alpha.3',
    ],
    ['a stale changelog', { ...ALPHA, changelogVersion: '1.2.3-alpha.3' }, 'CHANGELOG.md: top entry is 1.2.3-alpha.3'],
    ['a missing changelog', { ...ALPHA, changelogVersion: null }, 'CHANGELOG.md: file not found'],
    ['a prerelease without pre mode', { ...ALPHA, pre: null }, 'pre mode is not active'],
    ['a prerelease with pre mode exited', { ...ALPHA, pre: { mode: 'exit', tag: 'alpha' } }, 'pre mode is not active'],
    [
      'a pre tag that differs from the version',
      { ...ALPHA, pre: { mode: 'pre', tag: 'beta' } },
      'tag is beta, expected alpha',
    ],
    [
      'a prerelease that would publish to latest',
      { ...ALPHA, publishTag: null },
      'publishConfig.tag is undefined, expected alpha',
    ],
    [
      'a prerelease with the wrong publish tag',
      { ...ALPHA, publishTag: 'latest' },
      'publishConfig.tag is latest, expected alpha',
    ],
    [
      'a stable version while pre mode is active',
      { version: '1.2.3', pre: { mode: 'pre', tag: 'rc' } },
      'pre mode is active (tag rc), but 1.2.3 is a stable version',
    ],
    [
      'a stable version with a prerelease publish tag',
      { version: '1.2.3', publishTag: 'alpha' },
      'publishConfig.tag is alpha',
    ],
  ];

  for (const [name, f, message] of failures) {
    it(`fails for ${name}`, () => {
      const result = run(fixture(f));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
    });
  }

  it('reports every inconsistency, not only the first', () => {
    const result = run(fixture({ ...ALPHA, lockVersion: '0.0.1', changelogVersion: '0.0.1', publishTag: 'latest' }));
    expect(result.status).toBe(1);
    expect(result.stderr.trim().split('\n')).toHaveLength(3);
  });

  it('exits 2 when --root has no value', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--root'], { encoding: 'utf8' });
    expect(result.status).toBe(2);
  });
});
