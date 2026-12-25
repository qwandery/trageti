#!/usr/bin/env node
// API-report change check (TRG-T2-031).
//
// The checked-in API report (etc/trageti.api.md) is the reviewed public
// surface. A change to it is a change to the contract, so it must come with a
// changeset that tells consumers about it. This script fails when the report
// differs from the base revision and no changeset file was added.
//
// Usage: node scripts/check-api-changeset.mjs [--base <git ref>]
// The base defaults to origin/$GITHUB_BASE_REF, then origin/develop.

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const API_REPORT = 'etc/trageti.api.md';

/**
 * @param {string[]} changedFiles Paths changed against the base, repo-relative.
 * @param {string[]} addedFiles Paths added against the base, repo-relative.
 * @returns {string | null} An error message, or null when the rule holds.
 */
export function apiChangesetError(changedFiles, addedFiles) {
  if (!changedFiles.includes(API_REPORT)) return null;
  const changesetAdded = addedFiles.some(
    (file) => /^\.changeset\/[^/]+\.md$/.test(file) && !file.endsWith('/README.md'),
  );
  if (changesetAdded) return null;
  return `${API_REPORT} changed but no changeset was added. Run "npx changeset" and describe the API change.`;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function main(argv) {
  const flag = argv.indexOf('--base');
  const base =
    flag !== -1 && argv[flag + 1]
      ? argv[flag + 1]
      : process.env.GITHUB_BASE_REF
        ? `origin/${process.env.GITHUB_BASE_REF}`
        : 'origin/develop';
  let changed;
  let added;
  try {
    changed = git(['diff', '--name-only', `${base}...HEAD`]);
    added = git(['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`]);
  } catch {
    console.error(`check-api-changeset: cannot diff against "${base}". Fetch it, or pass --base <ref>.`);
    return 2;
  }
  const error = apiChangesetError(changed, added);
  if (error) {
    console.error(`check-api-changeset: ${error}`);
    return 1;
  }
  console.log('check-api-changeset: ok');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
