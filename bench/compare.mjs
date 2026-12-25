#!/usr/bin/env node
// Compare a benchmark results file with a checked-in baseline.
//
//   node bench/compare.mjs <baseline.json> <results.json> [--tolerance 0.1] [--waivers bench/waivers.json]
//
// Exit 0 when no tracked metric regressed by more than the tolerance, 1 otherwise.

import { existsSync, readFileSync } from 'node:fs';
import { compareResults } from './lib/compare.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args.splice(i, 2)[1] : fallback;
};
const tolerance = Number(flag('--tolerance', '0.1'));
const waiverFile = flag('--waivers', 'bench/waivers.json');
const [baselineFile, resultsFile] = args;
if (!baselineFile || !resultsFile) {
  console.error('usage: compare.mjs <baseline.json> <results.json> [--tolerance 0.1] [--waivers file]');
  process.exit(2);
}
const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
const current = JSON.parse(readFileSync(resultsFile, 'utf8'));
if (baseline.dataset?.fingerprint && baseline.dataset.fingerprint !== current.dataset?.fingerprint) {
  console.error('bench compare: the dataset differs from the baseline dataset; results are not comparable');
  process.exit(1);
}
const waivers = existsSync(waiverFile) ? JSON.parse(readFileSync(waiverFile, 'utf8')) : [];
const result = compareResults(baseline, current, { tolerance, waivers });
for (const line of result.improvements) console.log(`improved   ${line}`);
for (const line of result.waived) console.log(`waived     ${line}`);
for (const line of result.problems) console.error(`problem    ${line}`);
for (const line of result.regressions) console.error(`REGRESSION ${line}`);
console.log(
  `bench compare: ${String(result.tracked)} tracked metrics, ${String(result.regressions.length)} regressions`,
);
process.exit(result.ok ? 0 : 1);
