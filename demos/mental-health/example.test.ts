import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plaintextOnDisk, runMentalHealthExample } from './example.js';

/**
 * The mental-health worked example runs end to end (TRG-T4-010) and each
 * property it claims is asserted here, so the example cannot drift from the
 * library's behaviour. All data is synthetic.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const A = 'subject-a1f3';
const B = 'subject-b7c9';

describe('mental-health worked example', () => {
  it('demonstrates the whole configuration on an encrypted database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trageti-example-mh-'));
    dirs.push(dir);
    const file = join(dir, 'clinical.db');
    const result = await runMentalHealthExample({ file, key: 'synthetic-example-key-not-a-secret' });

    // Approval gating before ranking: the unreviewed fact never appears, and
    // the current version of the sleep fact does.
    expect(result.approvedOnly).toContain(`${A}:sleep-3`);
    expect(result.approvedOnly).not.toContain(`${A}:note-unreviewed`);
    expect(result.withoutGate).toContain(`${A}:note-unreviewed`);
    // Superseded versions are not current at the latest anchor.
    expect(result.approvedOnly).not.toContain(`${A}:sleep-1`);
    expect(result.approvedOnly).not.toContain(`${A}:sleep-2`);

    // Temporal position: as of session one, the first version was the truth.
    expect(result.asOfSessionOne).toContain(`${A}:sleep-1`);
    expect(result.asOfSessionOne).not.toContain(`${A}:sleep-3`);

    // Trajectory: the full history of the sleep fact, oldest first.
    expect(result.sleepTrajectory.map((s) => s.id)).toEqual([`${A}:sleep-1`, `${A}:sleep-2`, `${A}:sleep-3`]);
    expect(result.sleepTrajectory.map((s) => s.validUntil)).toEqual([2, 3, null]);

    // Audit: the plan names the gate without values, and the answer repeats.
    expect(result.explainNotes).toContain('existsIn: assertion_approvals (status)');
    expect(result.reproducible).toBe(true);

    // Isolation and provenance rules are enforced, not advisory.
    expect(result.crossSubjectLinkRejected).toBe(true);
    expect(result.unprefixedIdRejected).toBe(true);
    expect(result.missingExcerptRejected).toBe(true);
    expect(result.nonLoopbackEmbeddingHostRejected).toBe(true);

    // Erasure: subject A's rows are gone, the remnants are purged, B is intact.
    expect(result.erasure.deleted).toMatchObject({ episodes: 3, assertions: 6, citations: 6 });
    expect(result.erasure.deleted['extensionRows']).toBe(6);
    expect(result.erasure.purgeComplete).toBe(true);
    expect(result.erasure.otherSubjectStillRetrievable).toBe(true);

    // Nothing sensitive reached the logs: no assertion text, excerpt or query.
    const logged = JSON.stringify(result.logs);
    for (const text of ['four hours', 'Closer to six', 'warehouse', 'sleeping', 'transcript']) {
      expect(logged).not.toContain(text);
    }

    // The database really is encrypted: synthetic content written for subject
    // B, which was not erased, is not readable from the file.
    expect(plaintextOnDisk(file, 'eight hours')).toBe(false);
    expect(plaintextOnDisk(file, B)).toBe(false);
  });
});
