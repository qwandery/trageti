import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plaintextOnDisk } from '../mental-health/example.js';
import { runLegalExample } from './example.js';

/** The legal worked example runs end to end (TRG-T4-011). All data is synthetic. */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const A = 'matter-2026-0142';

describe('legal worked example', () => {
  it('filters privileged material before ranking and tracks a changed legal position', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trageti-example-legal-'));
    dirs.push(dir);
    const file = join(dir, 'matters.db');
    const result = await runLegalExample({ file, key: 'synthetic-example-key-not-a-secret' });

    // The internal view sees everything current; the external view sees only
    // material marked as not privileged.
    expect(result.internalView).toEqual([
      `${A}:advice-settle`,
      `${A}:fact-delivery`,
      `${A}:limitation-2`,
      `${A}:strategy-unmarked`,
    ]);
    expect(result.externalView).toEqual([`${A}:fact-delivery`, `${A}:limitation-2`]);
    // An assertion written without a marking is privileged: the default fails closed.
    expect(result.unmarkedDefaultsToPrivileged).toBe(true);

    // The appeal ruling superseded the first position; the earlier position is
    // still the answer as of the first ruling.
    expect(result.currentPosition).toEqual([`${A}:limitation-2`]);
    expect(result.positionAsOfFirstRuling).toEqual([`${A}:limitation-1`]);
    expect(result.positionHistory).toEqual([`${A}:limitation-1`, `${A}:limitation-2`]);

    // Audit: the plan names the filter column without its value, and repeats.
    expect(result.explainNotes).toContain('where: privilege = ?');
    expect(result.reproducible).toBe(true);

    expect(result.crossMatterLinkRejected).toBe(true);
    expect(result.erasure).toEqual({ assertions: 5, purgeComplete: true, otherMatterIntact: true });

    const logged = JSON.stringify(result.logs);
    for (const text of ['settlement', 'limitation period', 'contract claim', 'six years']) {
      expect(logged).not.toContain(text);
    }
    expect(plaintextOnDisk(file, 'dismissed')).toBe(false);
  });
});
