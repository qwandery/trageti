#!/usr/bin/env node
// Release audit gate (TRG-T3-014).
//
// Fails when `npm audit --omit=dev` reports a high or critical advisory that
// is not covered by a dated waiver in .audit-waivers.json. A waiver names the
// advisory, says why it does not apply, and expires: an expired waiver stops
// counting, so the decision is revisited.
//
// Waiver file format:
//   [{ "id": "GHSA-xxxx-xxxx-xxxx", "reason": "...", "expires": "2027-03-31" }]
//
// Usage: node scripts/check-audit.mjs            (runs npm audit)
//        node scripts/check-audit.mjs <file>     (reads a saved `npm audit --json` report)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BLOCKING = new Set(['high', 'critical']);

/**
 * @param {unknown} report Parsed `npm audit --json` output (npm 7+ format).
 * @param {Array<{ id: string; reason: string; expires: string }>} waivers
 * @param {Date} today
 * @returns {{ blocking: string[]; waived: string[]; invalidWaivers: string[] }}
 */
export function evaluateAudit(report, waivers, today) {
  const invalidWaivers = [];
  const active = new Set();
  for (const waiver of waivers) {
    const expires = new Date(`${waiver?.expires}T23:59:59Z`);
    if (!waiver?.id || !waiver.reason || Number.isNaN(expires.getTime())) {
      invalidWaivers.push(`invalid waiver entry: ${JSON.stringify(waiver)}`);
    } else if (expires < today) {
      invalidWaivers.push(`waiver for ${waiver.id} expired on ${waiver.expires}`);
    } else {
      active.add(waiver.id);
    }
  }

  const blocking = [];
  const waived = [];
  const vulnerabilities = report?.vulnerabilities ?? {};
  for (const [name, entry] of Object.entries(vulnerabilities)) {
    for (const via of entry.via ?? []) {
      // String entries point at another package; the advisory itself is an object.
      if (typeof via !== 'object' || !BLOCKING.has(via.severity)) continue;
      const id = /GHSA-[0-9a-z-]+/i.exec(via.url ?? '')?.[0] ?? String(via.source ?? via.title);
      const line = `${via.severity}: ${name}: ${via.title ?? id} (${id})`;
      (active.has(id) ? waived : blocking).push(line);
    }
  }
  return { blocking: [...new Set(blocking)].sort(), waived: [...new Set(waived)].sort(), invalidWaivers };
}

function main(argv) {
  let raw;
  if (argv[0]) {
    raw = readFileSync(argv[0], 'utf8');
  } else {
    try {
      raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
        encoding: 'utf8',
        shell: process.platform === 'win32',
      });
    } catch (err) {
      // npm audit exits non-zero when it finds anything; the report is on stdout.
      raw = err.stdout;
      if (!raw) {
        console.error('check-audit: npm audit produced no report');
        return 2;
      }
    }
  }
  const waiverFile = resolve('.audit-waivers.json');
  const waivers = existsSync(waiverFile) ? JSON.parse(readFileSync(waiverFile, 'utf8')) : [];
  const result = evaluateAudit(JSON.parse(raw), waivers, new Date());
  for (const line of result.waived) console.log(`check-audit: waived ${line}`);
  for (const line of result.invalidWaivers) console.error(`check-audit: ${line}`);
  for (const line of result.blocking) console.error(`check-audit: ${line}`);
  if (result.blocking.length > 0 || result.invalidWaivers.length > 0) return 1;
  console.log('check-audit: no unwaived high or critical advisory in runtime dependencies');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
