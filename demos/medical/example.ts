/**
 * Worked example: a patient's medication and diagnosis timeline. All data is
 * synthetic.
 *
 * On top of the shared regulated-domain configuration
 * (`demos/shared/regulated-store.ts`) it shows:
 *
 *  - a medication whose dose changes over time, as a supersession chain
 *  - "what was the patient taking at visit two?" answered by the temporal anchor
 *  - trajectory mode returning the full history of a current fact
 *  - a confidence threshold that keeps low-confidence extractions (for example
 *    from a poorly scanned letter) out of a clinical summary
 *
 * trageti stores and retrieves what the host gives it. It does not check
 * doses, interactions or diagnoses, and it is not a medical device.
 */
import { openRegulatedHost, recordDocument } from '../shared/regulated-store.js';
import type { CapturedLog } from '../mental-health/example.js';

export interface MedicalExampleResult {
  currentMedication: string[];
  medicationAtVisitTwo: string[];
  doseHistory: Array<{ id: string; validFrom: number; validUntil: number | null }>;
  allFindings: string[];
  confidentFindings: string[];
  diagnoses: string[];
  explainNotes: string[];
  reproducible: boolean;
  crossPatientLinkRejected: boolean;
  erasure: { assertions: number; purgeComplete: boolean; otherPatientIntact: boolean };
  logs: CapturedLog[];
}

const patient = (id: string): string => `patient-${id}`;

export async function runMedicalExample(options: { file: string; key: string }): Promise<MedicalExampleResult> {
  const A = patient('7f2c');
  const B = patient('91ab');
  const host = await openRegulatedHost({ ...options, firstNamespace: A });
  const { store } = host;
  await host.addSubject(B);

  await recordDocument(store, A, 1, { kind: 'clinic-visit', text: 'Synthetic visit one note.' }, [
    {
      key: 'med-1',
      type: 'medication',
      content: 'Prescribed examplamine 10 mg once daily.',
      excerpt: 'start examplamine 10 mg daily',
    },
    {
      key: 'dx-1',
      type: 'diagnosis',
      content: 'Working diagnosis: seasonal condition, mild.',
      excerpt: 'likely mild seasonal condition',
      confidence: 0.6,
    },
  ]);
  await recordDocument(store, A, 2, { kind: 'clinic-visit', text: 'Synthetic visit two note.' }, [
    {
      key: 'med-2',
      type: 'medication',
      content: 'Examplamine increased to 20 mg once daily.',
      excerpt: 'increase examplamine to 20 mg',
      supersedes: 'med-1',
    },
    {
      key: 'finding-scan',
      type: 'finding',
      content: 'Scanned referral letter mentions examplamine intolerance; text partly illegible.',
      excerpt: 'intolerance (illegible)',
      confidence: 0.3,
    },
  ]);
  await recordDocument(store, A, 3, { kind: 'clinic-visit', text: 'Synthetic visit three note.' }, [
    {
      key: 'med-3',
      type: 'medication',
      content: 'Examplamine reduced to 15 mg once daily after review.',
      excerpt: 'reduce examplamine to 15 mg',
      supersedes: 'med-2',
    },
    {
      key: 'dx-2',
      type: 'diagnosis',
      content: 'Diagnosis confirmed: seasonal condition, moderate.',
      excerpt: 'confirmed, moderate',
      supersedes: 'dx-1',
      confidence: 0.95,
    },
    {
      key: 'finding-review',
      type: 'finding',
      content: 'Examplamine tolerated well at review.',
      excerpt: 'tolerating examplamine well',
      confidence: 0.9,
    },
  ]);
  await recordDocument(store, B, 1, { kind: 'clinic-visit', text: 'Synthetic visit for another patient.' }, [
    {
      key: 'med-1',
      type: 'medication',
      content: 'Prescribed examplamine 5 mg once daily.',
      excerpt: 'examplamine 5 mg',
    },
  ]);

  const base = { namespace: A, queryText: 'examplamine', temporalAnchor: 3, limit: 10 };
  const medication = { ...base, assertionTypes: ['medication'] };
  const current = await store.retrieve(medication);
  const atVisitTwo = await store.retrieve({ ...medication, temporalAnchor: 2 });
  const history = await store.retrieve({ ...medication, mode: 'trajectory' as const, limit: 1 });
  const head = history.results[0];

  const findings = { ...base, assertionTypes: ['finding'] };
  const all = await store.retrieve(findings);
  const confident = await store.retrieve({ ...findings, minConfidence: 0.8 });
  const again = await store.retrieve({ ...findings, minConfidence: 0.8 });
  const plan = await store.explain({ ...findings, minConfidence: 0.8 });

  const diagnoses = await store.retrieve({ ...base, queryText: 'seasonal condition', assertionTypes: ['diagnosis'] });

  const crossPatientLinkRejected = await store
    .writeLink({
      id: `${A}:link`,
      namespace: A,
      fromId: `${A}:med-3`,
      toId: `${B}:med-1`,
      linkType: 'related',
      validFrom: 3,
      validUntil: null,
      sourceEpisodeId: `${A}:doc-3`,
    })
    .then(
      () => false,
      () => true,
    );

  const deletion = await store.deleteNamespace(A, { cascade: true });
  const purge = await store.purgeErasedData();
  const other = await store.retrieve({ namespace: B, queryText: 'examplamine', temporalAnchor: 3 });
  await host.shutdown();

  const ids = (r: { results: Array<{ id: string }> }): string[] => r.results.map((x) => x.id).sort();
  return {
    currentMedication: ids(current),
    medicationAtVisitTwo: ids(atVisitTwo),
    doseHistory: [...(head?.supersessionChain ?? []), ...(head ? [head] : [])].map((a) => ({
      id: a.id,
      validFrom: a.validFrom,
      validUntil: a.validUntil,
    })),
    allFindings: ids(all),
    confidentFindings: ids(confident),
    diagnoses: ids(diagnoses),
    explainNotes: plan.steps.flatMap((step) => step.notes ?? []),
    reproducible:
      JSON.stringify(confident.results.map((r) => [r.id, r.score])) ===
      JSON.stringify(again.results.map((r) => [r.id, r.score])),
    crossPatientLinkRejected,
    erasure: {
      assertions: deletion.deleted['assertions'] ?? 0,
      purgeComplete: purge.complete,
      otherPatientIntact: other.results.length === 1,
    },
    logs: host.logs,
  };
}
