/**
 * Worked example: matter memory for a law practice. All data is synthetic.
 *
 * On top of the shared regulated-domain configuration
 * (`demos/shared/regulated-store.ts`) it shows:
 *
 *  - one namespace per matter, so one client's matter never mixes with another's
 *  - a host column marking privilege, used as a filter before ranking, so a
 *    surface that prepares material for an outside party never sees
 *    privileged content as a candidate
 *  - supersession of a legal position when a later ruling changes it, with the
 *    earlier position still answerable "as of" its date
 *
 * trageti stores and retrieves what the host gives it. Deciding what is
 * privileged, and what the law is, remains the lawyer's judgement.
 */
import type { SchemaExtensions } from 'trageti';
import { openRegulatedHost, recordDocument } from '../shared/regulated-store.js';
import type { CapturedLog } from '../mental-health/example.js';

const SCHEMA: SchemaExtensions = {
  columns: [
    {
      table: 'trageti_assertions',
      column: 'privilege',
      definition: "TEXT NOT NULL DEFAULT 'privileged' CHECK (privilege IN ('none', 'privileged', 'work-product'))",
      description: 'Fail-closed default: an assertion is privileged unless marked otherwise.',
    },
  ],
};

export interface LegalExampleResult {
  internalView: string[];
  externalView: string[];
  currentPosition: string[];
  positionAsOfFirstRuling: string[];
  positionHistory: string[];
  unmarkedDefaultsToPrivileged: boolean;
  explainNotes: string[];
  reproducible: boolean;
  crossMatterLinkRejected: boolean;
  erasure: { assertions: number; purgeComplete: boolean; otherMatterIntact: boolean };
  logs: CapturedLog[];
}

const matter = (id: string): string => `matter-${id}`;

export async function runLegalExample(options: { file: string; key: string }): Promise<LegalExampleResult> {
  const A = matter('2026-0142');
  const B = matter('2026-0977');
  const host = await openRegulatedHost({ ...options, firstNamespace: A, schemaExtensions: SCHEMA });
  const { store } = host;
  await host.addSubject(B);

  await recordDocument(store, A, 1, { kind: 'court-ruling', text: 'Synthetic first-instance ruling.' }, [
    {
      key: 'limitation-1',
      type: 'legal-position',
      content: 'The limitation period for the contract claim is three years.',
      excerpt: 'a period of three years applies',
      extensions: { privilege: 'none' },
    },
    {
      key: 'fact-delivery',
      content: 'Delivery of the goods was accepted on the agreed date.',
      excerpt: 'delivery was accepted on the agreed date',
      extensions: { privilege: 'none' },
    },
  ]);
  await recordDocument(store, A, 2, { kind: 'advice-note', text: 'Synthetic privileged advice note.' }, [
    {
      key: 'advice-settle',
      content: 'Advice to the client: the contract claim is weak and settlement is recommended.',
      excerpt: 'we recommend settlement of the contract claim',
      extensions: { privilege: 'privileged' },
    },
    {
      key: 'strategy-unmarked',
      content: 'Draft litigation strategy for the contract claim, not yet classified.',
      excerpt: 'draft strategy for the contract claim',
      // No privilege value: the column default applies.
    },
  ]);
  await recordDocument(store, A, 3, { kind: 'court-ruling', text: 'Synthetic appeal ruling.' }, [
    {
      key: 'limitation-2',
      type: 'legal-position',
      content: 'On appeal, the limitation period for the contract claim is six years.',
      excerpt: 'the applicable period is six years',
      supersedes: 'limitation-1',
      extensions: { privilege: 'none' },
    },
  ]);
  await recordDocument(store, B, 1, { kind: 'court-ruling', text: 'Synthetic ruling in another matter.' }, [
    {
      key: 'fact-1',
      content: 'The contract claim in this other matter was dismissed.',
      excerpt: 'the claim is dismissed',
      extensions: { privilege: 'none' },
    },
  ]);

  const query = { namespace: A, queryText: 'contract claim', temporalAnchor: 3, limit: 10 };
  const externalOnly = { privilege: 'none' };
  const internal = await store.retrieve(query);
  const external = await store.retrieve({ ...query, where: externalOnly });
  const again = await store.retrieve({ ...query, where: externalOnly });
  const plan = await store.explain({ ...query, where: externalOnly });

  const positions = { ...query, queryText: 'limitation period', assertionTypes: ['legal-position'] };
  const current = await store.retrieve(positions);
  const asOfFirst = await store.retrieve({ ...positions, temporalAnchor: 1 });
  const history = await store.retrieve({ ...positions, mode: 'trajectory' as const, limit: 1 });
  const head = history.results[0];

  const unmarked = (await store.getAssertions(A)).find((a) => a.id === `${A}:strategy-unmarked`);

  const crossMatterLinkRejected = await store
    .writeLink({
      id: `${A}:link`,
      namespace: A,
      fromId: `${A}:limitation-2`,
      toId: `${B}:fact-1`,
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
  const other = await store.retrieve({ namespace: B, queryText: 'contract claim', temporalAnchor: 3 });
  await host.shutdown();

  const ids = (r: { results: Array<{ id: string }> }): string[] => r.results.map((x) => x.id).sort();
  return {
    internalView: ids(internal),
    externalView: ids(external),
    currentPosition: ids(current),
    positionAsOfFirstRuling: ids(asOfFirst),
    positionHistory: [...(head?.supersessionChain ?? []), ...(head ? [head] : [])].map((a) => a.id),
    unmarkedDefaultsToPrivileged: unmarked?.extensions?.['privilege'] === 'privileged',
    explainNotes: plan.steps.flatMap((step) => step.notes ?? []),
    reproducible:
      JSON.stringify(external.results.map((r) => [r.id, r.score])) ===
      JSON.stringify(again.results.map((r) => [r.id, r.score])),
    crossMatterLinkRejected,
    erasure: {
      assertions: deletion.deleted['assertions'] ?? 0,
      purgeComplete: purge.complete,
      otherMatterIntact: other.results.length === 1,
    },
    logs: host.logs,
  };
}
