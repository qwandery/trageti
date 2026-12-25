import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * scripts/check-api-changeset.mjs (TRG-T2-031): a change to the checked-in
 * API report must come with a changeset.
 */
const SCRIPT = resolve(__dirname, '../../scripts/check-api-changeset.mjs');

/** Evaluate the script's pure rule in a child process, as CI loads it. */
function rule(changed: string[], added: string[]): string | null {
  const program = `import { apiChangesetError } from ${JSON.stringify(SCRIPT)};
    process.stdout.write(JSON.stringify(apiChangesetError(${JSON.stringify(changed)}, ${JSON.stringify(added)})));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as string | null;
}

describe('check-api-changeset', () => {
  it('passes when the API report did not change', () => {
    expect(rule(['src/index.ts', 'README.md'], [])).toBeNull();
  });

  it('fails when the API report changed without a new changeset', () => {
    expect(rule(['etc/trageti.api.md', 'src/index.ts'], ['src/new.ts'])).toContain('no changeset was added');
  });

  it('an edited existing changeset does not count: one must be added', () => {
    expect(rule(['etc/trageti.api.md', '.changeset/old.md'], [])).toContain('no changeset was added');
  });

  it('passes when the API report changed and a changeset was added', () => {
    expect(rule(['etc/trageti.api.md', '.changeset/new-thing.md'], ['.changeset/new-thing.md'])).toBeNull();
  });

  it('the changeset README and nested files do not count', () => {
    expect(rule(['etc/trageti.api.md'], ['.changeset/README.md'])).toContain('no changeset was added');
    expect(rule(['etc/trageti.api.md'], ['.changeset/sub/x.md'])).toContain('no changeset was added');
  });

  it('exits 2 with a clear message when the base ref does not exist', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--base', 'no-such-ref-xyz'], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('cannot diff against "no-such-ref-xyz"');
  });
});
