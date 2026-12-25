import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ErrorCode } from '../../src/errors/index.js';

/**
 * Contract snapshot (TRG-T2-029, INV-02, INV-03).
 *
 * `ErrorCode` values, `TRGT_*` log codes and `trageti.*` metric names are public
 * contract. `test/contract/contract-snapshot.json` is the checked-in record of
 * every one of them. Removing or renaming a name is always a failure; adding a
 * name fails until it is added to the snapshot (which needs a changeset).
 *
 * Set `UPDATE_CONTRACT_SNAPSHOT=1` to write additions into the snapshot.
 * Removals are never written: they still fail.
 */
const ROOT = resolve(__dirname, '../..');
const SNAPSHOT_PATH = join(ROOT, 'test/contract/contract-snapshot.json');

interface ContractSurfaces {
  errorCodes: string[];
  logCodes: string[];
  metricNames: string[];
}

const SURFACE_KEYS = ['errorCodes', 'logCodes', 'metricNames'] as const;

const SURFACE_LABELS: Record<(typeof SURFACE_KEYS)[number], string> = {
  errorCodes: 'ErrorCode value',
  logCodes: 'TRGT_* log code',
  metricNames: 'trageti.* metric name',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** Distinct matches of a global pattern's first capture group, sorted. */
function distinct(pattern: RegExp, text: string): string[] {
  return [...new Set([...text.matchAll(pattern)].map((m) => m[1] as string))].sort();
}

function currentSurfaces(): ContractSurfaces {
  const source = sourceFiles(join(ROOT, 'src'))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  return {
    errorCodes: [...new Set(Object.values(ErrorCode))].sort(),
    logCodes: distinct(/'(TRGT_[A-Z0-9_]+)/g, source),
    // Metric names contain capital letters, e.g. trageti.retrieve.tookMs.
    metricNames: distinct(/'(trageti\.[A-Za-z0-9_.]+)'/g, source),
  };
}

function readSnapshot(): ContractSurfaces {
  const raw: unknown = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
  if (typeof raw !== 'object' || raw === null) throw new Error('contract snapshot is not an object');
  const record = raw as Record<string, unknown>;
  const out = {} as ContractSurfaces;
  for (const key of SURFACE_KEYS) {
    const value = record[key];
    if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string')) {
      throw new Error(`contract snapshot field "${key}" must be a string array`);
    }
    out[key] = value;
  }
  return out;
}

interface ContractDiff {
  /** In the snapshot but missing from src: a removal or rename. Always a failure. */
  removed: string[];
  /** In src but missing from the snapshot: an addition. */
  added: string[];
}

function diffSurface(label: string, snapshot: readonly string[], current: readonly string[]): ContractDiff {
  const snap = new Set(snapshot);
  const cur = new Set(current);
  return {
    removed: snapshot.filter((n) => !cur.has(n)).map((n) => `${label} ${n}`),
    added: current.filter((n) => !snap.has(n)).map((n) => `${label} ${n}`),
  };
}

function diffContract(snapshot: ContractSurfaces, current: ContractSurfaces): ContractDiff {
  const removed: string[] = [];
  const added: string[] = [];
  for (const key of SURFACE_KEYS) {
    const d = diffSurface(SURFACE_LABELS[key], snapshot[key], current[key]);
    removed.push(...d.removed);
    added.push(...d.added);
  }
  return { removed, added };
}

function removalMessage(removed: readonly string[]): string {
  return (
    `Public contract names were removed or renamed, which the contract forbids (AGENTS.md "Contracts", INV-02/INV-03). ` +
    `Never rename or repurpose a code; restore it and add a new one instead:\n  ${removed.join('\n  ')}`
  );
}

function additionMessage(added: readonly string[]): string {
  return (
    `New public contract names are not in test/contract/contract-snapshot.json. ` +
    `Add them to the snapshot (UPDATE_CONTRACT_SNAPSHOT=1 npx vitest run test/unit/contract-snapshot.test.ts), ` +
    `document them in the verification matrix, and add a changeset:\n  ${added.join('\n  ')}`
  );
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

describe('contract snapshot', () => {
  it('snapshot file lists sorted, unique names for every surface', () => {
    const snapshot = readSnapshot();
    for (const key of SURFACE_KEYS) {
      expect(snapshot[key], key).toEqual(sortedUnique(snapshot[key]));
      expect(snapshot[key].length, key).toBeGreaterThan(0);
    }
  });

  it('src contract surfaces still match the snapshot', () => {
    const current = currentSurfaces();
    // Guard against a broken extractor reporting an empty surface.
    expect(current.errorCodes.length).toBeGreaterThan(30);
    expect(current.logCodes.length).toBeGreaterThan(10);
    expect(current.metricNames.length).toBeGreaterThan(3);

    const snapshot = readSnapshot();
    const diff = diffContract(snapshot, current);

    // Removals are never auto-updated.
    expect(diff.removed, removalMessage(diff.removed)).toEqual([]);

    if (diff.added.length > 0 && process.env['UPDATE_CONTRACT_SNAPSHOT'] === '1') {
      const merged: ContractSurfaces = {
        errorCodes: sortedUnique([...snapshot.errorCodes, ...current.errorCodes]),
        logCodes: sortedUnique([...snapshot.logCodes, ...current.logCodes]),
        metricNames: sortedUnique([...snapshot.metricNames, ...current.metricNames]),
      };
      writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(merged, null, 2)}\n`);
      return;
    }
    expect(diff.added, additionMessage(diff.added)).toEqual([]);
  });
});

describe('contract snapshot comparison logic', () => {
  const base: ContractSurfaces = {
    errorCodes: ['A_CODE', 'B_CODE'],
    logCodes: ['TRGT_ONE'],
    metricNames: ['trageti.retrieve.tookMs'],
  };

  it('reports no difference for identical surfaces', () => {
    expect(diffContract(base, structuredClone(base))).toEqual({ removed: [], added: [] });
  });

  it('reports a removed error code as a removal', () => {
    const diff = diffContract(base, { ...base, errorCodes: ['A_CODE'] });
    expect(diff).toEqual({ removed: ['ErrorCode value B_CODE'], added: [] });
    expect(removalMessage(diff.removed)).toMatch(/contract forbids/);
    expect(removalMessage(diff.removed)).toContain('B_CODE');
  });

  it('reports a rename as one removal and one addition', () => {
    const diff = diffContract(base, { ...base, logCodes: ['TRGT_UNO'] });
    expect(diff.removed).toEqual(['TRGT_* log code TRGT_ONE']);
    expect(diff.added).toEqual(['TRGT_* log code TRGT_UNO']);
  });

  it('is case-sensitive for metric names', () => {
    const diff = diffContract(base, { ...base, metricNames: ['trageti.retrieve.tookms'] });
    expect(diff.removed).toEqual(['trageti.* metric name trageti.retrieve.tookMs']);
    expect(diff.added).toEqual(['trageti.* metric name trageti.retrieve.tookms']);
  });

  it('reports an added name as an addition that needs the snapshot and a changeset', () => {
    const diff = diffContract(base, { ...base, metricNames: [...base.metricNames, 'trageti.new.metric'] });
    expect(diff.removed).toEqual([]);
    expect(diff.added).toEqual(['trageti.* metric name trageti.new.metric']);
    const message = additionMessage(diff.added);
    expect(message).toMatch(/snapshot/);
    expect(message).toMatch(/changeset/);
    expect(message).toContain('trageti.new.metric');
  });

  it('extracts mixed-case metric names from source text', () => {
    const text = `metrics.timing('trageti.retrieve.tookMs', 1); log('TRGT_FOO_1', {});`;
    expect(distinct(/'(trageti\.[A-Za-z0-9_.]+)'/g, text)).toEqual(['trageti.retrieve.tookMs']);
    expect(distinct(/'(TRGT_[A-Z0-9_]+)/g, text)).toEqual(['TRGT_FOO_1']);
  });
});
