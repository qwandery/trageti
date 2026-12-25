import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plaintextOnDisk } from '../mental-health/example.js';
import { runMedicalExample } from './example.js';

/** The medical worked example runs end to end (TRG-T4-012). All data is synthetic. */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const A = 'patient-7f2c';

describe('medical worked example', () => {
  it('answers medication questions by time and keeps low-confidence findings out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trageti-example-medical-'));
    dirs.push(dir);
    const file = join(dir, 'patients.db');
    const result = await runMedicalExample({ file, key: 'synthetic-example-key-not-a-secret' });

    // The current dose, the dose at visit two, and the whole dose history.
    expect(result.currentMedication).toEqual([`${A}:med-3`]);
    expect(result.medicationAtVisitTwo).toEqual([`${A}:med-2`]);
    expect(result.doseHistory).toEqual([
      { id: `${A}:med-1`, validFrom: 1, validUntil: 2 },
      { id: `${A}:med-2`, validFrom: 2, validUntil: 3 },
      { id: `${A}:med-3`, validFrom: 3, validUntil: null },
    ]);

    // The confidence threshold drops the illegible-scan finding.
    expect(result.allFindings).toEqual([`${A}:finding-review`, `${A}:finding-scan`]);
    expect(result.confidentFindings).toEqual([`${A}:finding-review`]);
    // The confirmed diagnosis replaced the working diagnosis.
    expect(result.diagnoses).toEqual([`${A}:dx-2`]);

    expect(result.reproducible).toBe(true);
    expect(result.explainNotes.length).toBeGreaterThan(0);
    expect(result.crossPatientLinkRejected).toBe(true);
    expect(result.erasure).toEqual({ assertions: 7, purgeComplete: true, otherPatientIntact: true });

    const logged = JSON.stringify(result.logs);
    for (const text of ['examplamine', 'seasonal', 'intolerance', '20 mg']) {
      expect(logged).not.toContain(text);
    }
    expect(plaintextOnDisk(file, '5 mg')).toBe(false);
  });
});
