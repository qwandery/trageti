/**
 * Worked example: longitudinal memory for a mental-health practice.
 *
 * Everything here is synthetic. No real person, session or record is used.
 *
 * The example shows the configuration a host that handles sensitive records
 * should use, end to end:
 *
 *  1. The host opens and keys an encrypted database; trageti never sees the key.
 *  2. One namespace per subject (client), with IDs prefixed by the namespace
 *     and links across namespaces rejected.
 *  3. Every assertion carries a citation with a verbatim excerpt.
 *  4. Embeddings come from a local server through the OpenAI-compatible
 *     adapter, which refuses any non-loopback host.
 *  5. Extracted facts are pending until a clinician approves them, and
 *     retrieval is gated on approval before ranking.
 *  6. Retrieval is reproducible and explainable, for audit.
 *  7. Erasing a subject removes their rows and the physical remnants.
 *
 * trageti stores and retrieves what the host gives it. It does not make
 * clinical judgements and it is not a compliance certification.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import type Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { TragetiStore } from 'trageti';
import type { LogFields, Logger, RetrievalQuery, SchemaExtensions } from 'trageti';
import { OpenAICompatibleEmbeddingProvider } from 'trageti-embed-openai-compatible';

const require = createRequire(import.meta.url);
export const DIMENSION = 16;

// ─── 1. A local embedding server ─────────────────────────────────────────────
// Stand-in for a local model server such as llama.cpp `llama-server
// --embedding`. It speaks the OpenAI embeddings wire format on loopback and
// returns a deterministic vector per text, so the example is reproducible.

function deterministicEmbedding(text: string): number[] {
  const digest = createHash('sha256').update(text).digest();
  const raw = Array.from({ length: DIMENSION }, (_unused, i) => (digest[i] ?? 0) / 255 - 0.5);
  const norm = Math.hypot(...raw) || 1;
  return raw.map((x) => x / norm);
}

export function startLocalEmbeddingServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string[] };
      const data = body.input.map((text, index) => ({ index, embedding: deterministicEmbedding(text) }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${String(port)}`,
        close: () =>
          new Promise((done) =>
            server.close(() => {
              done();
            }),
          ),
      });
    });
  });
}

// ─── 2. The host opens and keys the database ─────────────────────────────────

/**
 * Open an encrypted database the way a host does. The key comes from the
 * host's own key store; trageti never receives it. The cipher and key pragmas
 * must be the first statements on the connection.
 */
export function openEncryptedDatabase(file: string, key: string): Database.Database {
  const CipherDatabase = require('better-sqlite3-multiple-ciphers') as typeof Database;
  const db = new CipherDatabase(file);
  db.pragma("cipher = 'sqlcipher'");
  db.pragma('legacy = 4');
  db.pragma(`key = '${key.replace(/'/g, "''")}'`);
  // The connection belongs to the host: trageti changes none of its settings.
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  sqliteVec.load(db);
  return db;
}

// ─── 3. Host-declared schema: the approval queue ─────────────────────────────

const SCHEMA: SchemaExtensions = {
  tables: [
    {
      tableName: 'assertion_approvals',
      createSQL: `CREATE TABLE IF NOT EXISTS assertion_approvals (
        assertion_id TEXT NOT NULL,
        subject_namespace TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
        reviewed_at TEXT,
        PRIMARY KEY (assertion_id, subject_namespace)
      )`,
      referencesNamespace: true,
      namespaceColumn: 'subject_namespace',
      assertionIdColumn: 'assertion_id',
    },
  ],
};

/** Retrieval for clinical surfaces: approved assertions only, gated before ranking. */
const APPROVED_ONLY = [{ table: 'assertion_approvals', equals: { status: 'approved' } }];

// ─── 4. A logger that proves nothing sensitive is logged ─────────────────────

export interface CapturedLog {
  level: string;
  code: string;
  fields: LogFields | undefined;
}

export function capturingLogger(sink: CapturedLog[]): Logger {
  const at =
    (level: string) =>
    (code: string, fields?: LogFields): void => {
      sink.push({ level, code, fields });
    };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}

// ─── The example ─────────────────────────────────────────────────────────────

export interface ExampleResult {
  approvedOnly: string[];
  withoutGate: string[];
  sleepTrajectory: Array<{ id: string; content: string; validFrom: number; validUntil: number | null }>;
  asOfSessionOne: string[];
  explainNotes: string[];
  reproducible: boolean;
  crossSubjectLinkRejected: boolean;
  unprefixedIdRejected: boolean;
  missingExcerptRejected: boolean;
  nonLoopbackEmbeddingHostRejected: boolean;
  erasure: { deleted: Record<string, number>; purgeComplete: boolean; otherSubjectStillRetrievable: boolean };
  logs: CapturedLog[];
}

export interface ExampleOptions {
  /** Path of the encrypted database file to create. */
  file: string;
  /** The host's database key. */
  key: string;
}

/** Namespace for one subject. In a real system the suffix is an opaque random ID. */
const subject = (id: string): string => `subject-${id}`;

export async function runMentalHealthExample(options: ExampleOptions): Promise<ExampleResult> {
  const logs: CapturedLog[] = [];
  const embeddingServer = await startLocalEmbeddingServer();
  const db = openEncryptedDatabase(options.file, options.key);

  // The adapter accepts loopback hosts only, unless a host is allow-listed.
  let nonLoopbackEmbeddingHostRejected = false;
  try {
    new OpenAICompatibleEmbeddingProvider({
      baseUrl: 'https://embeddings.example.com',
      model: 'm',
      dimension: DIMENSION,
    });
  } catch {
    nonLoopbackEmbeddingHostRejected = true;
  }
  const embeddingProvider = new OpenAICompatibleEmbeddingProvider({
    baseUrl: embeddingServer.baseUrl,
    model: 'local-embedding-model',
    dimension: DIMENSION,
    prefixes: { query: 'search_query: ', assertion: 'search_document: ' },
  });

  const A = subject('a1f3');
  const B = subject('b7c9');

  const store = await TragetiStore.create({
    database: db,
    requireHostHandle: true, // a path passed by mistake can never create an unencrypted file
    namespace: A,
    embeddingDimension: DIMENSION,
    embeddingProvider,
    schemaExtensions: SCHEMA,
    crossNamespaceLinks: 'reject', // one subject's records never link to another's
    validation: {
      requireCitationExcerpt: true, // every assertion quotes its source
      idPolicy: 'namespace-prefix', // IDs cannot collide across subjects
    },
    logger: capturingLogger(logs),
  });
  await store.initNamespace(B, { embeddingDimension: DIMENSION, embeddingProvider });

  const approve = (namespace: string, assertionId: string, status: 'pending' | 'approved'): void => {
    db.prepare(
      `INSERT INTO assertion_approvals (assertion_id, subject_namespace, status, reviewed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(assertion_id, subject_namespace) DO UPDATE SET status = excluded.status, reviewed_at = excluded.reviewed_at`,
    ).run(assertionId, namespace, status, status === 'approved' ? '2026-03-01T10:00:00Z' : null);
  };

  /** Write one session (episode) and the facts extracted from it, all pending. */
  const writeSession = async (
    namespace: string,
    position: number,
    transcript: string,
    facts: Array<{ key: string; content: string; excerpt: string; type?: string; supersedes?: string }>,
  ): Promise<void> => {
    const episodeId = `${namespace}:session-${String(position)}`;
    await store.writeEpisodeBundle({
      episode: {
        id: episodeId,
        namespace,
        position,
        occurredAt: `2026-0${String(position)}-10T15:00:00Z`,
        type: 'therapy-session',
        content: transcript,
      },
      assertions: facts.map((fact) => ({
        id: `${namespace}:${fact.key}`,
        namespace,
        type: fact.type ?? 'observation',
        content: fact.content,
        validFrom: position,
        confidence: 0.9,
        sourceEpisodeId: episodeId,
        ...(fact.supersedes !== undefined && { supersedesId: `${namespace}:${fact.supersedes}` }),
        citations: [
          { id: `${namespace}:${fact.key}:c1`, episodeId, sourceRef: `${episodeId}#transcript`, excerpt: fact.excerpt },
        ],
      })),
    });
    for (const fact of facts) {
      await store.indexAssertion(`${namespace}:${fact.key}`);
      approve(namespace, `${namespace}:${fact.key}`, 'pending');
    }
  };

  // Subject A, three sessions. Sleep improves; the newer fact supersedes the older.
  await writeSession(A, 1, 'Synthetic session one transcript for subject A.', [
    { key: 'sleep-1', content: 'Reports sleeping about four hours a night.', excerpt: 'I get maybe four hours.' },
    {
      key: 'work-1',
      content: 'Describes high workload stress at the warehouse job.',
      excerpt: 'Work has been relentless.',
    },
  ]);
  await writeSession(A, 2, 'Synthetic session two transcript for subject A.', [
    {
      key: 'sleep-2',
      content: 'Reports sleeping about six hours a night.',
      excerpt: 'Closer to six hours now.',
      supersedes: 'sleep-1',
    },
    {
      key: 'goal-1',
      content: 'Sets a goal of a consistent bedtime routine.',
      excerpt: 'I want a fixed bedtime.',
      type: 'goal',
    },
  ]);
  await writeSession(A, 3, 'Synthetic session three transcript for subject A.', [
    {
      key: 'sleep-3',
      content: 'Reports sleeping seven hours most nights.',
      excerpt: 'Seven hours, most nights.',
      supersedes: 'sleep-2',
    },
    {
      key: 'note-unreviewed',
      content: 'Mentions sleeping poorly before a shift change.',
      excerpt: 'Before the shift change I slept badly.',
    },
  ]);
  // Subject B, one session.
  await writeSession(B, 1, 'Synthetic session one transcript for subject B.', [
    { key: 'sleep-1', content: 'Reports sleeping well, about eight hours.', excerpt: 'I sleep fine, eight hours.' },
  ]);

  // The clinician reviews the queue: everything is approved except one fact.
  for (const key of ['sleep-1', 'work-1', 'sleep-2', 'goal-1', 'sleep-3']) approve(A, `${A}:${key}`, 'approved');
  approve(B, `${B}:sleep-1`, 'approved');

  // ─── Retrieval, gated on approval before ranking ───────────────────────────
  const query: RetrievalQuery = { namespace: A, queryText: 'sleeping', temporalAnchor: 3, limit: 5 };
  const gated = await store.retrieve({ ...query, existsIn: APPROVED_ONLY });
  const ungated = await store.retrieve(query);

  // What was true as of session one? The anchor selects the version valid then.
  const asOfSessionOne = await store.retrieve({ ...query, temporalAnchor: 1, existsIn: APPROVED_ONLY });

  // How did it change? Trajectory mode returns the earlier versions.
  const trajectory = await store.retrieve({ ...query, mode: 'trajectory', limit: 1, existsIn: APPROVED_ONLY });
  const head = trajectory.results[0];
  const sleepTrajectory = [...(head?.supersessionChain ?? []), ...(head ? [head] : [])].map((a) => ({
    id: a.id,
    content: a.content,
    validFrom: a.validFrom,
    validUntil: a.validUntil,
  }));

  // ─── Audit: the same query explains itself and returns the same answer ─────
  const plan = await store.explain({ ...query, existsIn: APPROVED_ONLY });
  const again = await store.retrieve({ ...query, existsIn: APPROVED_ONLY });
  const fingerprint = (r: typeof gated): string => JSON.stringify(r.results.map((x) => [x.id, x.score]));

  // ─── The isolation rules hold ──────────────────────────────────────────────
  const rejected = async (run: () => Promise<unknown>): Promise<boolean> =>
    run().then(
      () => false,
      () => true,
    );
  const crossSubjectLinkRejected = await rejected(() =>
    store.writeLink({
      id: `${A}:link-to-b`,
      namespace: A,
      fromId: `${A}:sleep-3`,
      toId: `${B}:sleep-1`,
      linkType: 'related',
      validFrom: 3,
      validUntil: null,
      sourceEpisodeId: `${A}:session-3`,
    }),
  );
  const draft = {
    namespace: A,
    type: 'observation',
    content: 'x',
    validFrom: 3,
    confidence: 0.5,
    sourceEpisodeId: `${A}:session-3`,
  };
  const unprefixedIdRejected = await rejected(() =>
    store.writeAssertion({
      ...draft,
      id: 'no-prefix',
      citations: [{ id: `${A}:tmp:c`, episodeId: `${A}:session-3`, sourceRef: 'r', excerpt: 'x' }],
    }),
  );
  const missingExcerptRejected = await rejected(() =>
    store.writeAssertion({
      ...draft,
      id: `${A}:no-excerpt`,
      citations: [{ id: `${A}:no-excerpt:c`, episodeId: `${A}:session-3`, sourceRef: 'r', excerpt: null }],
    }),
  );

  // ─── Erasure of subject A ──────────────────────────────────────────────────
  const deletion = await store.deleteNamespace(A, { cascade: true });
  const purge = await store.purgeErasedData();
  const other = await store.retrieve({
    namespace: B,
    queryText: 'sleeping',
    temporalAnchor: 3,
    existsIn: APPROVED_ONLY,
  });

  await store.close();
  db.close();
  await embeddingServer.close();

  return {
    approvedOnly: gated.results.map((r) => r.id),
    withoutGate: ungated.results.map((r) => r.id),
    sleepTrajectory,
    asOfSessionOne: asOfSessionOne.results.map((r) => r.id),
    explainNotes: plan.steps.flatMap((step) => step.notes ?? []),
    reproducible: fingerprint(gated) === fingerprint(again),
    crossSubjectLinkRejected,
    unprefixedIdRejected,
    missingExcerptRejected,
    nonLoopbackEmbeddingHostRejected,
    erasure: {
      deleted: deletion.deleted,
      purgeComplete: purge.complete,
      otherSubjectStillRetrievable: other.results.map((r) => r.id).includes(`${B}:sleep-1`),
    },
    logs,
  };
}

/** True if `needle` appears as plain bytes in the database file or its log. */
export function plaintextOnDisk(file: string, needle: string): boolean {
  return [file, `${file}-wal`]
    .filter((path) => existsSync(path))
    .some((path) => readFileSync(path).includes(Buffer.from(needle, 'utf8')));
}
