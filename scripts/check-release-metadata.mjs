#!/usr/bin/env node
// Release-metadata consistency check (TRG-T1-011).
//
// Fails (exit 1) unless these agree:
//   - package.json "version"
//   - package-lock.json "version" and packages[""].version
//   - the top entry of CHANGELOG.md
//   - .changeset/pre.json mode and tag
//   - package.json publishConfig.tag
//
// A prerelease version (for example 1.0.0-rc.2) requires Changesets pre mode
// with the same tag and the same publishConfig.tag, so a prerelease can never
// be published to the `latest` dist-tag by accident. A stable version requires
// that pre mode is off and that publishConfig.tag is absent or `latest`.
//
// Usage: node scripts/check-release-metadata.mjs [--root <dir>]
// Zero dependencies, so it can run before `npm ci`.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {string} root Repository root to check.
 * @returns {string[]} One message per inconsistency; empty when consistent.
 */
export function checkReleaseMetadata(root) {
  const errors = [];
  const readJson = (rel) => {
    const file = join(root, rel);
    if (!existsSync(file)) {
      errors.push(`${rel}: file not found`);
      return null;
    }
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
      return null;
    }
  };

  const pkg = readJson('package.json');
  if (!pkg) return errors;
  const version = pkg.version;
  if (typeof version !== 'string' || version.length === 0) {
    errors.push('package.json: "version" is missing');
    return errors;
  }

  const lock = readJson('package-lock.json');
  if (lock) {
    if (lock.version !== version) {
      errors.push(`package-lock.json: "version" is ${String(lock.version)}, expected ${version}`);
    }
    const rootPackage = lock.packages?.[''];
    if (rootPackage?.version !== version) {
      errors.push(`package-lock.json: packages[""].version is ${String(rootPackage?.version)}, expected ${version}`);
    }
  }

  const changelogFile = join(root, 'CHANGELOG.md');
  if (!existsSync(changelogFile)) {
    errors.push('CHANGELOG.md: file not found');
  } else {
    const heading = /^##\s+\[?v?([0-9][^\s\]]*)\]?/m.exec(readFileSync(changelogFile, 'utf8'));
    if (!heading) {
      errors.push('CHANGELOG.md: no version heading ("## <version>") found');
    } else if (heading[1] !== version) {
      errors.push(`CHANGELOG.md: top entry is ${heading[1]}, expected ${version}`);
    }
  }

  // "1.0.0-rc.2" -> "rc"; "1.0.0" -> null. Build metadata (+...) is ignored.
  const prerelease = /^\d+\.\d+\.\d+-([0-9A-Za-z-]+)/.exec(version.split('+')[0]);
  const expectedTag = prerelease ? prerelease[1] : null;

  const preFile = join(root, '.changeset', 'pre.json');
  const pre = existsSync(preFile) ? readJson(join('.changeset', 'pre.json')) : null;
  const preActive = pre !== null && pre.mode === 'pre';
  if (expectedTag !== null) {
    if (!preActive) {
      errors.push(`.changeset/pre.json: version ${version} is a prerelease, but Changesets pre mode is not active`);
    } else if (pre.tag !== expectedTag) {
      errors.push(`.changeset/pre.json: tag is ${String(pre.tag)}, expected ${expectedTag}`);
    }
  } else if (preActive) {
    errors.push(`.changeset/pre.json: pre mode is active (tag ${String(pre.tag)}), but ${version} is a stable version`);
  }

  const publishTag = pkg.publishConfig?.tag;
  if (expectedTag !== null) {
    if (publishTag !== expectedTag) {
      errors.push(`package.json: publishConfig.tag is ${String(publishTag)}, expected ${expectedTag}`);
    }
  } else if (publishTag !== undefined && publishTag !== 'latest') {
    errors.push(`package.json: publishConfig.tag is ${String(publishTag)}, but ${version} is a stable version`);
  }

  return errors;
}

function main(argv) {
  const rootFlag = argv.indexOf('--root');
  if (rootFlag !== -1 && argv[rootFlag + 1] === undefined) {
    console.error('check-release-metadata: --root requires a directory');
    return 2;
  }
  const root = resolve(rootFlag === -1 ? '.' : argv[rootFlag + 1]);
  const errors = checkReleaseMetadata(root);
  if (errors.length === 0) {
    console.log('check-release-metadata: release metadata is consistent');
    return 0;
  }
  for (const error of errors) console.error(`check-release-metadata: ${error}`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
