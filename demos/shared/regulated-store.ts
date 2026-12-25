/**
 * The store configuration shared by the regulated-domain worked examples
 * (mental health, legal, medical). It applies the same checklist to each:
 *
 *  - the host opens and keys an encrypted database; a path can never be used
 *  - one namespace per subject, namespace-prefixed IDs, no links across subjects
 *  - every assertion quotes its source
 *  - embeddings come from a local server on the loopback interface
 *  - a capturing logger, so each example can show that no content is logged
 *
 * All data in the examples is synthetic.
 */
import type Database from 'better-sqlite3';
import { TragetiStore } from 'trageti';
import type { SchemaExtensions } from 'trageti';
import { OpenAICompatibleEmbeddingProvider } from 'trageti-embed-openai-compatible';
import {
  DIMENSION,
  capturingLogger,
  openEncryptedDatabase,
  startLocalEmbeddingServer,
} from '../mental-health/example.js';
import type { CapturedLog } from '../mental-health/example.js';

export interface RegulatedHost {
  store: TragetiStore;
  db: Database.Database;
  logs: CapturedLog[];
  /** Initialise another subject's namespace with the same embedding setup. */
  addSubject(namespace: string): Promise<void>;
  /** Close the store, the database and the local embedding server. */
  shutdown(): Promise<void>;
}

export interface RegulatedHostOptions {
  file: string;
  key: string;
  firstNamespace: string;
  schemaExtensions?: SchemaExtensions;
}

export async function openRegulatedHost(options: RegulatedHostOptions): Promise<RegulatedHost> {
  const logs: CapturedLog[] = [];
  const server = await startLocalEmbeddingServer();
  const db = openEncryptedDatabase(options.file, options.key);
  const embeddingProvider = new OpenAICompatibleEmbeddingProvider({
    baseUrl: server.baseUrl,
    model: 'local-embedding-model',
    dimension: DIMENSION,
  });
  const store = await TragetiStore.create({
    database: db,
    requireHostHandle: true,
    namespace: options.firstNamespace,
    embeddingDimension: DIMENSION,
    embeddingProvider,
    crossNamespaceLinks: 'reject',
    validation: { requireCitationExcerpt: true, idPolicy: 'namespace-prefix' },
    logger: capturingLogger(logs),
    ...(options.schemaExtensions && { schemaExtensions: options.schemaExtensions }),
  });
  return {
    store,
    db,
    logs,
    addSubject: async (namespace) => {
      await store.initNamespace(namespace, { embeddingDimension: DIMENSION, embeddingProvider });
    },
    shutdown: async () => {
      await store.close();
      db.close();
      await server.close();
    },
  };
}

export interface RecordedFact {
  key: string;
  content: string;
  excerpt: string;
  type?: string;
  confidence?: number;
  supersedes?: string;
  extensions?: Record<string, string | number | null>;
}

/** Write one source document and the facts taken from it, and index the facts. */
export async function recordDocument(
  store: TragetiStore,
  namespace: string,
  position: number,
  document: { kind: string; text: string },
  facts: RecordedFact[],
): Promise<void> {
  const episodeId = `${namespace}:doc-${String(position)}`;
  await store.writeEpisodeBundle({
    episode: {
      id: episodeId,
      namespace,
      position,
      occurredAt: `2026-0${String(position)}-15T09:00:00Z`,
      type: document.kind,
      content: document.text,
    },
    assertions: facts.map((fact) => ({
      id: `${namespace}:${fact.key}`,
      namespace,
      type: fact.type ?? 'fact',
      content: fact.content,
      validFrom: position,
      confidence: fact.confidence ?? 0.9,
      sourceEpisodeId: episodeId,
      ...(fact.supersedes !== undefined && { supersedesId: `${namespace}:${fact.supersedes}` }),
      ...(fact.extensions !== undefined && { extensions: fact.extensions }),
      citations: [
        { id: `${namespace}:${fact.key}:c1`, episodeId, sourceRef: `${episodeId}#text`, excerpt: fact.excerpt },
      ],
    })),
  });
  for (const fact of facts) await store.indexAssertion(`${namespace}:${fact.key}`);
}
