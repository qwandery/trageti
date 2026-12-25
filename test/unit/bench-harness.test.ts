import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Benchmark harness: the dataset generator is deterministic (TRG-T4-001) and
 * the comparison fails on a regression beyond the tolerance (TRG-T4-004).
 */
const ROOT = resolve(__dirname, '../..');
const DATASET = pathToFileURL(join(ROOT, 'bench/lib/dataset.mjs')).href;
const COMPARE = pathToFileURL(join(ROOT, 'bench/lib/compare.mjs')).href;

/** Evaluate an ES-module expression in a child process and return its JSON value. */
function evaluate(body: string): unknown {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as unknown;
}

interface Manifest {
  size: number;
  episodeCount: number;
  fingerprint: string;
}

const manifest = (options: string): Manifest =>
  evaluate(`import { createDataset } from ${JSON.stringify(DATASET)};
    process.stdout.write(JSON.stringify(createDataset(${options}).manifest()));`) as Manifest;

describe('benchmark dataset generator', () => {
  it('is deterministic: the same inputs give the same fingerprint in separate processes', () => {
    const a = manifest('{ size: 1000, dimension: 32 }');
    const b = manifest('{ size: 1000, dimension: 32 }');
    expect(a).toEqual(b);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.episodeCount).toBe(50);
  });

  it('a different seed, size or dimension gives a different dataset', () => {
    const base = manifest('{ size: 1000, dimension: 32 }').fingerprint;
    expect(manifest('{ size: 1000, dimension: 32, seed: 7 }').fingerprint).not.toBe(base);
    expect(manifest('{ size: 2000, dimension: 32 }').fingerprint).not.toBe(base);
    expect(manifest('{ size: 1000, dimension: 64 }').fingerprint).not.toBe(base);
  });

  it('produces unit vectors, supersession chains across episodes and consistent bookkeeping', () => {
    const facts = evaluate(
      `import { createDataset } from ${JSON.stringify(DATASET)};
       const d = createDataset({ size: 100, dimension: 16 });
       const v = d.vector(5);
       const second = d.bundle('n', 1).assertions;
       process.stdout.write(JSON.stringify({
         norm: Math.hypot(...v),
         supersedes: second.slice(0, 6).map((a) => a.supersedesId ?? null),
         superseded: [0, 1, 5, 80, 85].map((i) => d.isSuperseded(i)),
         validFrom: [d.bundle('n', 0).assertions[0].validFrom, second[0].validFrom],
       }));`,
    ) as {
      norm: number;
      supersedes: Array<string | null>;
      superseded: boolean[];
      validFrom: number[];
    };
    expect(facts.norm).toBeCloseTo(1, 5);
    // Slots 0 and 5 of the second episode supersede the same slots of the first.
    expect(facts.supersedes).toEqual(['a-0', null, null, null, null, 'a-5']);
    // a-0 and a-5 are superseded; a-1 is not; the last episode's slots are current.
    expect(facts.superseded).toEqual([true, false, true, false, false]);
    expect(facts.validFrom[1]).toBeGreaterThan(facts.validFrom[0] as number);
  });
});

interface Comparison {
  ok: boolean;
  regressions: string[];
  waived: string[];
  problems: string[];
  tracked: number;
}

function compare(baseline: unknown, current: unknown, options: unknown = {}): Comparison {
  return evaluate(`import { compareResults } from ${JSON.stringify(COMPARE)};
    const o = ${JSON.stringify(options)}; if (o.today) o.today = new Date(o.today);
    process.stdout.write(JSON.stringify(compareResults(${JSON.stringify(baseline)}, ${JSON.stringify(current)}, o)));`) as Comparison;
}

const BASELINE = {
  metrics: { latencyMs: { bm25: { p95: 10 } }, recallAt10: { vector: 0.9 }, ingest: { assertionsPerSecond: 1000 } },
};
const TODAY = '2026-12-25T12:00:00Z';

describe('benchmark regression comparison', () => {
  it('passes when every tracked metric is within 10 percent', () => {
    const current = {
      metrics: {
        latencyMs: { bm25: { p95: 10.9 } },
        recallAt10: { vector: 0.85 },
        ingest: { assertionsPerSecond: 910 },
      },
    };
    expect(compare(BASELINE, current)).toMatchObject({ ok: true, regressions: [], tracked: 3 });
  });

  it('fails on a synthetic regression in each direction', () => {
    const slower = {
      metrics: {
        latencyMs: { bm25: { p95: 11.5 } },
        recallAt10: { vector: 0.9 },
        ingest: { assertionsPerSecond: 1000 },
      },
    };
    expect(compare(BASELINE, slower).regressions).toHaveLength(1);
    const lessRecall = {
      metrics: { latencyMs: { bm25: { p95: 10 } }, recallAt10: { vector: 0.7 }, ingest: { assertionsPerSecond: 1000 } },
    };
    expect(compare(BASELINE, lessRecall).regressions.join()).toContain('recallAt10.vector');
    const lessThroughput = {
      metrics: { latencyMs: { bm25: { p95: 10 } }, recallAt10: { vector: 0.9 }, ingest: { assertionsPerSecond: 800 } },
    };
    expect(compare(BASELINE, lessThroughput).ok).toBe(false);
  });

  it('an improvement is not a regression, and untracked metrics are ignored', () => {
    const better = {
      metrics: {
        latencyMs: { bm25: { p95: 2 }, vector: { p95: 999 } },
        recallAt10: { vector: 1 },
        ingest: { assertionsPerSecond: 5000 },
      },
    };
    expect(compare(BASELINE, better).ok).toBe(true);
  });

  it('a tracked metric missing from the results is a problem', () => {
    const result = compare(BASELINE, { metrics: { latencyMs: { bm25: { p95: 10 } }, recallAt10: { vector: 0.9 } } });
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toContain('ingest.assertionsPerSecond');
  });

  it('a dated waiver covers a regression until it expires', () => {
    const slower = {
      metrics: { latencyMs: { bm25: { p95: 20 } }, recallAt10: { vector: 0.9 }, ingest: { assertionsPerSecond: 1000 } },
    };
    const waiver = { metric: 'latencyMs.bm25.p95', reason: 'known', expires: '2027-01-31' };
    expect(compare(BASELINE, slower, { waivers: [waiver], today: TODAY })).toMatchObject({
      ok: true,
      waived: [expect.any(String)],
    });
    const expired = compare(BASELINE, slower, { waivers: [{ ...waiver, expires: '2026-12-01' }], today: TODAY });
    expect(expired.ok).toBe(false);
    expect(expired.regressions).toHaveLength(1);
  });

  it('the command-line tool exits 1 on a regression and refuses a different dataset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trageti-bench-test-'));
    try {
      const write = (name: string, value: unknown): string => {
        const file = join(dir, name);
        writeFileSync(file, JSON.stringify(value));
        return file;
      };
      const baseline = write('baseline.json', { dataset: { fingerprint: 'aaa' }, ...BASELINE });
      const run = (current: unknown): number | null =>
        spawnSync(
          process.execPath,
          [
            join(ROOT, 'bench/compare.mjs'),
            baseline,
            write('current.json', current),
            '--waivers',
            join(dir, 'none.json'),
          ],
          { encoding: 'utf8' },
        ).status;
      expect(run({ dataset: { fingerprint: 'aaa' }, ...BASELINE })).toBe(0);
      expect(
        run({ dataset: { fingerprint: 'aaa' }, metrics: { ...BASELINE.metrics, recallAt10: { vector: 0.1 } } }),
      ).toBe(1);
      expect(run({ dataset: { fingerprint: 'bbb' }, ...BASELINE })).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the checked-in 10k baseline tracks only platform-independent metrics', () => {
    const tracked = evaluate(`import { flattenMetrics } from ${JSON.stringify(COMPARE)};
      import { readFileSync } from 'node:fs';
      const b = JSON.parse(readFileSync(${JSON.stringify(join(ROOT, 'bench/baselines/10k.json'))}, 'utf8'));
      process.stdout.write(JSON.stringify(Object.keys(flattenMetrics(b.metrics))));`) as string[];
    const independent = /^(recallAt10|topicPrecisionAt10|poolStabilityAt10)\./;
    expect(tracked.filter((metric) => !independent.test(metric) && metric !== 'dbSizeBytes')).toEqual([]);
    expect(tracked.length).toBeGreaterThan(3);
  });
});
