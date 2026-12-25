import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The README quickstart is at most 25 lines and runs as printed against the
 * built package (TRG-T4-008). The code block is read from README.md, so the
 * published text is what is executed.
 */
const ROOT = resolve(__dirname, '../..');
const DIST = join(ROOT, 'dist/index.js');

function quickstart(): string {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const section = readme.split(/^## Quick start$/m)[1];
  if (section === undefined) throw new Error('README.md has no "## Quick start" section');
  const block = /```typescript\n([\s\S]*?)\n```/.exec(section);
  if (!block?.[1]) throw new Error('The Quick start section has no typescript code block');
  return block[1];
}

describe('README quickstart', () => {
  it('is at most 25 lines', () => {
    expect(quickstart().split('\n').length).toBeLessThanOrEqual(25);
  });

  it('runs as printed and prints what its comments say', () => {
    if (!existsSync(DIST)) throw new Error('dist/ is missing: run "npm run build" before the e2e tests');
    const code = quickstart();
    expect(code).toContain("from 'trageti'");
    const dir = mkdtempSync(join(ROOT, 'node_modules/.cache-quickstart-'));
    try {
      const file = join(dir, 'quickstart.mts');
      writeFileSync(file, code.replace("from 'trageti'", `from ${JSON.stringify(pathToFileURL(DIST).href)}`));
      // Run in the scratch directory: the quickstart creates quickstart.db in the current directory.
      const tsx = join(ROOT, 'node_modules/tsx/dist/cli.mjs');
      const result = spawnSync(process.execPath, [tsx, file], { encoding: 'utf8', cwd: dir });
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      // The comments in the README state the expected output; hold the code to them.
      const promised = [...code.matchAll(/console\.log\(.*\); \/\/ (.*)$/gm)].map((match) => match[1]);
      expect(promised).toHaveLength(2);
      expect(result.stdout.trim().split('\n')).toEqual(promised);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
