import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** scripts/build-docs-pages.mjs: how repository documents become site pages (TRG-T4-006). */
const ROOT = resolve(__dirname, '../..');
const SCRIPT = pathToFileURL(join(ROOT, 'scripts/build-docs-pages.mjs')).href;

function adapt(markdown: string, sourcePath: string): { page: string; assets: string[] } {
  const program = `import { adaptPage } from ${JSON.stringify(SCRIPT)};
    const assets = [];
    const page = adaptPage(${JSON.stringify(markdown)}, ${JSON.stringify(sourcePath)}, (a) => assets.push(a));
    process.stdout.write(JSON.stringify({ page, assets }));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as { page: string; assets: string[] };
}

describe('build-docs-pages', () => {
  it('removes YAML front matter', () => {
    expect(adapt('---\nid: X\nversion: 1\n---\n\n# Title\n', '_docs/a.md').page).toBe('# Title\n');
  });

  it('copies relative images and points them at the site assets', () => {
    const result = adapt('![Diagram](./_docs/pic.jpg)', 'README.md');
    expect(result.page).toBe('![Diagram](/assets/pic.jpg)');
    expect(result.assets).toEqual(['_docs/pic.jpg']);
  });

  it('links to another site page when the target is one, keeping the anchor', () => {
    expect(adapt('[guide](../../_docs/guides/sqlcipher-profile.md#keys)', 'demos/x/README.md').page).toBe(
      '[guide](/guides/sqlcipher-profile#keys)',
    );
  });

  it('links to the repository for files that are not site pages', () => {
    expect(adapt('[spec](_docs/specs/README.md)', 'README.md').page).toBe(
      '[spec](https://github.com/qwandery/trageti/blob/main/_docs/specs/README.md)',
    );
    expect(adapt('[lib](../shared/regulated-store.ts)', 'demos/legal/README.md').page).toContain(
      'blob/main/demos/shared/regulated-store.ts',
    );
  });

  it('leaves absolute URLs, anchors and site-absolute links alone', () => {
    const text = '[a](https://example.com) [b](#section) [c](/guide) [d](mailto:x@example.com)';
    expect(adapt(text, 'README.md').page).toBe(text);
  });

  it('every source document it lists exists', () => {
    const program = `import { PAGES } from ${JSON.stringify(SCRIPT)}; process.stdout.write(JSON.stringify(PAGES));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' });
    const pages = JSON.parse(result.stdout) as Array<[string, string]>;
    expect(pages.length).toBeGreaterThan(3);
    for (const [source] of pages) expect(existsSync(join(ROOT, source)), source).toBe(true);
  });
});
