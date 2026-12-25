#!/usr/bin/env node
// Prepare the documentation site's pages from the repository's own documents
// (TRG-T4-006). The site publishes the same text the repository holds; this
// script only adapts it to its new location:
//
//  - YAML front matter is removed (it is repository metadata).
//  - Relative images are copied to docs/public/assets and re-pointed.
//  - Relative links to other repository files become links to the repository.
//
// Generated pages are not checked in. Run through `npm run docs:build`.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY = 'https://github.com/qwandery/trageti/blob/main/';

/** Source document, then the site page it becomes. */
export const PAGES = [
  ['README.md', 'docs/guide.md'],
  ['_docs/migration-to-1.0.md', 'docs/migration.md'],
  ['_docs/guides/sqlcipher-profile.md', 'docs/guides/sqlcipher-profile.md'],
  ['_docs/guides/electron-tauri-sidecar.md', 'docs/guides/electron-tauri-sidecar.md'],
  ['bench/README.md', 'docs/guides/benchmarks.md'],
];

const IMAGE = /\.(png|jpe?g|gif|svg|webp)$/i;

/**
 * Adapt one document. Pure apart from `copyAsset`, which is called with the
 * repository-relative path of each image the page uses.
 */
export function adaptPage(markdown, sourcePath, copyAsset) {
  const withoutFrontMatter = markdown.replace(/^---\n[\s\S]*?\n---\n+/, '');
  const sourceDir = posix.dirname(sourcePath);
  const sitePages = new Map(PAGES.map(([from, to]) => [from, `/${to.replace(/^docs\//, '').replace(/\.md$/, '')}`]));

  return withoutFrontMatter.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, bang, text, target) => {
    if (/^([a-z]+:|#|\/)/i.test(target)) return whole;
    const [path, hash = ''] = target.split('#');
    const repoPath = posix.normalize(posix.join(sourceDir, path));
    if (repoPath.startsWith('..')) return whole;
    const anchor = hash ? `#${hash}` : '';
    if (bang || IMAGE.test(path)) {
      copyAsset(repoPath);
      return `${bang}[${text}](/assets/${basename(repoPath)})`;
    }
    const page = sitePages.get(repoPath);
    return `[${text}](${page ? page + anchor : REPOSITORY + repoPath + anchor})`;
  });
}

function main() {
  const assets = join(ROOT, 'docs/public/assets');
  mkdirSync(assets, { recursive: true });
  const copyAsset = (repoPath) => {
    const from = join(ROOT, repoPath);
    if (!existsSync(from)) throw new Error(`docs: missing asset ${repoPath}`);
    copyFileSync(from, join(assets, basename(repoPath)));
  };
  for (const [from, to] of PAGES) {
    const target = join(ROOT, to);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, adaptPage(readFileSync(join(ROOT, from), 'utf8'), from, copyAsset));
    console.log(`docs: ${from} -> ${relative(ROOT, target)}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
