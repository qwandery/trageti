import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/** scripts/check-audit.mjs (TRG-T3-014): the release audit gate and its dated waivers. */
const SCRIPT = resolve(__dirname, '../../scripts/check-audit.mjs');

interface Result {
  blocking: string[];
  waived: string[];
  invalidWaivers: string[];
}

function evaluate(report: unknown, waivers: unknown[], today: string): Result {
  const program = `import { evaluateAudit } from ${JSON.stringify(SCRIPT)};
    process.stdout.write(JSON.stringify(evaluateAudit(${JSON.stringify(report)}, ${JSON.stringify(waivers)}, new Date(${JSON.stringify(today)}))));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as Result;
}

const advisory = (severity: string, ghsa: string) => ({
  severity,
  title: `issue ${ghsa}`,
  url: `https://github.com/advisories/${ghsa}`,
  source: 1,
});

const REPORT = {
  vulnerabilities: {
    'pkg-high': { via: [advisory('high', 'GHSA-aaaa-bbbb-cccc')] },
    'pkg-critical': { via: [advisory('critical', 'GHSA-dddd-eeee-ffff')] },
    'pkg-moderate': { via: [advisory('moderate', 'GHSA-1111-2222-3333')] },
    'pkg-transitive': { via: ['pkg-high'] },
  },
};
const TODAY = '2026-12-25T12:00:00Z';

describe('check-audit', () => {
  it('blocks on high and critical advisories and ignores lower severities', () => {
    const result = evaluate(REPORT, [], TODAY);
    expect(result.blocking).toHaveLength(2);
    expect(result.blocking.join('\n')).toContain('GHSA-aaaa-bbbb-cccc');
    expect(result.blocking.join('\n')).toContain('GHSA-dddd-eeee-ffff');
    expect(result.blocking.join('\n')).not.toContain('GHSA-1111-2222-3333');
  });

  it('a dated waiver that has not expired removes its advisory from the blocking list', () => {
    const result = evaluate(
      REPORT,
      [{ id: 'GHSA-aaaa-bbbb-cccc', reason: 'not reachable', expires: '2027-01-31' }],
      TODAY,
    );
    expect(result.blocking).toHaveLength(1);
    expect(result.waived).toHaveLength(1);
    expect(result.invalidWaivers).toEqual([]);
  });

  it('an expired waiver stops counting and is reported', () => {
    const result = evaluate(REPORT, [{ id: 'GHSA-aaaa-bbbb-cccc', reason: 'x', expires: '2026-12-24' }], TODAY);
    expect(result.blocking).toHaveLength(2);
    expect(result.invalidWaivers).toEqual(['waiver for GHSA-aaaa-bbbb-cccc expired on 2026-12-24']);
  });

  it('a waiver is valid through the end of its expiry day', () => {
    const result = evaluate(REPORT, [{ id: 'GHSA-aaaa-bbbb-cccc', reason: 'x', expires: '2026-12-25' }], TODAY);
    expect(result.waived).toHaveLength(1);
  });

  it('a waiver without a reason or a date is invalid', () => {
    const result = evaluate(
      REPORT,
      [
        { id: 'GHSA-aaaa-bbbb-cccc', expires: '2027-01-01' },
        { id: 'GHSA-dddd-eeee-ffff', reason: 'x' },
      ],
      TODAY,
    );
    expect(result.invalidWaivers).toHaveLength(2);
    expect(result.blocking).toHaveLength(2);
  });

  it('a clean report passes', () => {
    expect(evaluate({ vulnerabilities: {} }, [], TODAY)).toEqual({ blocking: [], waived: [], invalidWaivers: [] });
  });
});
