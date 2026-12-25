/**
 * v0.3 error model.
 *
 * Stable `code` values are part of the public contract. Every error class
 * exposes a `.code` value that callers can match on without parsing messages.
 *
 * Codes use the TRGT_ prefix for stability and a few sub-namespaces:
 *   - VALIDATION_* — write-time validation
 *   - INDEXING_*   — indexAssertion / indexBatch
 *   - RETRIEVAL_*  — retrieve / explain input validation
 *   - SCORER_*     — scorer / RetrievalScorer contract violations
 *   - MIGRATION_*  — migration runner / tokenizer compatibility
 *   - STORE_*      — lifecycle (closed, not initialized, hash collision)
 *   - SCHEMA_*     — schema-extension validation
 *   - PEER_DEP_*   — missing sqlite-vec or other peer dependency
 *   - REINDEX_*    — reindex failures
 *   - EMBEDDING_*  — embedding-provider failures
 */

/**
 * Stable error codes. Public contract: a code is never renamed or repurposed.
 *
 * @public
 */
export const ErrorCode = {
  // v0.2 codes — preserved for back-compat
  NAMESPACE_NOT_INITIALIZED: 'NAMESPACE_NOT_INITIALIZED',
  NAMESPACE_HASH_COLLISION: 'NAMESPACE_HASH_COLLISION',
  SCHEMA_EXTENSION_ERROR: 'SCHEMA_EXTENSION_ERROR',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  MIGRATION_ERROR: 'MIGRATION_ERROR',
  CONNECTION_VERIFICATION_ERROR: 'CONNECTION_VERIFICATION_ERROR',

  // v0.3 codes
  STORE_CLOSED: 'STORE_CLOSED',
  NAMESPACE_DIMENSION_MISMATCH: 'NAMESPACE_DIMENSION_MISMATCH',
  MIGRATION_COMPATIBILITY: 'MIGRATION_COMPATIBILITY',
  REFERENCED_EXTENSION_TABLE: 'REFERENCED_EXTENSION_TABLE',
  PURGE_IN_TRANSACTION: 'PURGE_IN_TRANSACTION',
  STORE_BUSY: 'STORE_BUSY',
  MISSING_PEER_DEPENDENCY: 'MISSING_PEER_DEPENDENCY',
  EMBEDDING_PROVIDER_ERROR: 'EMBEDDING_PROVIDER_ERROR',
  REINDEX_ERROR: 'REINDEX_ERROR',
  REINDEX_PARTIAL_REJECTED: 'REINDEX_PARTIAL_REJECTED',
  REINDEX_ALREADY_RUNNING: 'REINDEX_ALREADY_RUNNING',
  REINDEX_LOCK_LOST: 'REINDEX_LOCK_LOST',
  REINDEX_INVALID_STRATEGY: 'REINDEX_INVALID_STRATEGY',
  REINDEX_INVALID_PROVIDER_ERROR_MODE: 'REINDEX_INVALID_PROVIDER_ERROR_MODE',

  // Domain-prefixed codes used inside IndexingError / RetrievalInputError / DefaultScorer
  INDEXING_NAMESPACE_VECTORLESS: 'INDEXING_NAMESPACE_VECTORLESS',
  INDEXING_ASSERTION_NOT_FOUND: 'ASSERTION_NOT_FOUND',
  INDEXING_EMBEDDING_DIMENSION_MISMATCH: 'EMBEDDING_DIMENSION_MISMATCH',
  INDEXING_NO_EMBEDDING_AND_NO_PROVIDER: 'NO_EMBEDDING_AND_NO_PROVIDER',
  INDEXING_INVALID_PROVIDER_ERROR_MODE: 'INDEXING_INVALID_PROVIDER_ERROR_MODE',

  RETRIEVAL_INPUT_EMPTY: 'RETRIEVAL_INPUT_EMPTY',
  RETRIEVAL_REQUIRES_QUERY_TEXT: 'RETRIEVAL_REQUIRES_QUERY_TEXT',
  RETRIEVAL_INVALID_QUERY_TEXT: 'RETRIEVAL_INVALID_QUERY_TEXT',
  RETRIEVAL_REQUIRES_VECTOR_INPUT: 'RETRIEVAL_REQUIRES_VECTOR_INPUT',
  RETRIEVAL_DIMENSION_MISMATCH: 'RETRIEVAL_DIMENSION_MISMATCH',
  RETRIEVAL_INVALID_LIMIT: 'RETRIEVAL_INVALID_LIMIT',
  RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT: 'RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT',
  RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE: 'RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE',
  RETRIEVAL_INVALID_RERANK_OPTION: 'RETRIEVAL_INVALID_RERANK_OPTION',
  RETRIEVAL_INVALID_MAX_DEPTH: 'RETRIEVAL_INVALID_MAX_DEPTH',
  RETRIEVAL_NAMESPACE_VECTORLESS: 'RETRIEVAL_NAMESPACE_VECTORLESS',
  RETRIEVAL_INVALID_TEMPORAL_WINDOW: 'RETRIEVAL_INVALID_TEMPORAL_WINDOW',
  RETRIEVAL_INVALID_CONFIDENCE: 'RETRIEVAL_INVALID_CONFIDENCE',
  RETRIEVAL_INVALID_TOKEN_BUDGET: 'RETRIEVAL_INVALID_TOKEN_BUDGET',
  RETRIEVAL_INVALID_STRATEGY: 'RETRIEVAL_INVALID_STRATEGY',
  RETRIEVAL_INVALID_MODE: 'RETRIEVAL_INVALID_MODE',
  RETRIEVAL_INVALID_QUERY_TEXT_MODE: 'RETRIEVAL_INVALID_QUERY_TEXT_MODE',
  RETRIEVAL_INVALID_TEMPORAL_ANCHOR: 'RETRIEVAL_INVALID_TEMPORAL_ANCHOR',
  RETRIEVAL_INVALID_FILTER: 'RETRIEVAL_INVALID_FILTER',
  RETRIEVAL_VECTOR_INDEX_NOT_READY: 'RETRIEVAL_VECTOR_INDEX_NOT_READY',

  SCORER_NO_USABLE_SIGNAL: 'SCORER_NO_USABLE_SIGNAL',
  SCORER_INVALID_OUTPUT: 'SCORER_INVALID_OUTPUT',
  SCORER_BATCH_LENGTH_MISMATCH: 'SCORER_BATCH_LENGTH_MISMATCH',
  SCORER_REQUIRES_BATCH_CONTEXT: 'SCORER_REQUIRES_BATCH_CONTEXT',
  RERANKER_ERROR: 'RERANKER_ERROR',
  RERANKER_TIMEOUT: 'RERANKER_TIMEOUT',
  RERANKER_INVALID_OUTPUT: 'RERANKER_INVALID_OUTPUT',
  RERANKER_BATCH_LENGTH_MISMATCH: 'RERANKER_BATCH_LENGTH_MISMATCH',
  TOKEN_COUNTER_ERROR: 'TOKEN_COUNTER_ERROR',
  TOKEN_COUNTER_INVALID_OUTPUT: 'TOKEN_COUNTER_INVALID_OUTPUT',
  SUPERSESSION_DEPTH_EXCEEDED: 'SUPERSESSION_DEPTH_EXCEEDED',
  NAMESPACE_OPERATION_LOCKED: 'NAMESPACE_OPERATION_LOCKED',

  // Internal-invariant violations — a "this should never happen" guard tripped.
  INTERNAL_INVARIANT: 'INTERNAL_INVARIANT',
} as const;

/** @public */
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** @public */
export class TragetiError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'TragetiError';
    this.code = code;
  }
}

/**
 * The database was busy: another connection held the write lock for longer
 * than the connection's `busy_timeout`. Nothing was written. Safe to retry.
 */
export class StoreBusyError extends TragetiError {
  /** The driver's result code, for example `SQLITE_BUSY` or `SQLITE_BUSY_SNAPSHOT`. */
  readonly sqliteCode: string;
  readonly operation: string;

  constructor(operation: string, sqliteCode: string) {
    super(
      ErrorCode.STORE_BUSY,
      `The database is busy: ${operation} could not obtain the write lock within busy_timeout (${sqliteCode}). Nothing was written; retry.`,
    );
    this.name = 'StoreBusyError';
    this.operation = operation;
    this.sqliteCode = sqliteCode;
  }
}

/** Map a driver busy error to `StoreBusyError`; return any other error unchanged. */
export function asStoreBusy(err: unknown, operation: string): unknown {
  if (err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string') {
    if (err.code === 'SQLITE_BUSY' || err.code.startsWith('SQLITE_BUSY_')) {
      return new StoreBusyError(operation, err.code);
    }
  }
  return err;
}

/** @public */
export class NamespaceNotInitializedError extends TragetiError {
  constructor(namespace: string) {
    super(
      ErrorCode.NAMESPACE_NOT_INITIALIZED,
      `Namespace "${namespace}" has not been initialized. Call store.init() or store.initNamespace() first.`,
    );
    this.name = 'NamespaceNotInitializedError';
  }
}

/** @public */
export class NamespaceHashCollisionError extends TragetiError {
  constructor(namespace: string, collidingNamespace: string, tableName: string) {
    super(
      ErrorCode.NAMESPACE_HASH_COLLISION,
      `Namespace "${namespace}" hashes to embedding table "${tableName}", which is already in use by namespace "${collidingNamespace}". Rename one of the namespaces.`,
    );
    this.name = 'NamespaceHashCollisionError';
  }
}

/** @public */
export class SchemaExtensionError extends TragetiError {
  readonly violations: string[];

  constructor(violations: string[]) {
    super(ErrorCode.SCHEMA_EXTENSION_ERROR, `Schema extension validation failed:\n${violations.join('\n')}`);
    this.name = 'SchemaExtensionError';
    this.violations = violations;
  }
}

/** @public */
export class ValidationError extends TragetiError {
  readonly errors: string[];

  constructor(errors: string[], context = 'Assertion') {
    super(ErrorCode.VALIDATION_ERROR, `${context} validation failed:\n${errors.join('\n')}`);
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

/** @public */
export class MigrationError extends TragetiError {
  readonly migrationVersion: number;
  readonly violations?: ReadonlyArray<Record<string, unknown>>;

  constructor(version: number, cause: unknown, options?: { violations?: ReadonlyArray<Record<string, unknown>> }) {
    super(
      ErrorCode.MIGRATION_ERROR,
      `Migration v${version} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'MigrationError';
    this.migrationVersion = version;
    if (options?.violations) this.violations = options.violations;
  }
}

/** @public */
export class ConnectionVerificationError extends TragetiError {
  constructor(reason: string) {
    super(ErrorCode.CONNECTION_VERIFICATION_ERROR, `Connection verification failed: ${reason}`);
    this.name = 'ConnectionVerificationError';
  }
}

// ─── v0.3 errors ────────────────────────────────────────────────────────────

/** @public */
export class StoreClosedError extends TragetiError {
  constructor(operation?: string) {
    super(
      ErrorCode.STORE_CLOSED,
      operation
        ? `TragetiStore has been closed; cannot invoke "${operation}".`
        : 'TragetiStore has been closed; no further operations are allowed.',
    );
    this.name = 'StoreClosedError';
  }
}

/** @public */
export class NamespaceDimensionMismatchError extends TragetiError {
  readonly namespace: string;
  /** The namespace's registered dimension, or `null` when it is vectorless
   *  (the caller attempted a vectorless → vector re-registration). */
  readonly expected: number | null;
  readonly actual: number;

  constructor(namespace: string, expected: number | null, actual: number) {
    super(
      ErrorCode.NAMESPACE_DIMENSION_MISMATCH,
      expected === null
        ? `Namespace "${namespace}" is registered as vectorless (no embedding dimension). ` +
            `To add vector support call ` +
            `store.upgradeNamespaceToVector("${namespace}", { embeddingDimension: ${String(actual)} }) ` +
            `— re-registering it via initNamespace() with a dimension is not the upgrade path.`
        : `Namespace "${namespace}" was registered with embedding dimension ${String(expected)}; got ${String(actual)}.`,
    );
    this.name = 'NamespaceDimensionMismatchError';
    this.namespace = namespace;
    this.expected = expected;
    this.actual = actual;
  }
}

/** @public */
export class MigrationCompatibilityError extends TragetiError {
  readonly kind: string;
  readonly details: Record<string, unknown>;

  constructor(kind: string, message: string, details: Record<string, unknown> = {}) {
    super(ErrorCode.MIGRATION_COMPATIBILITY, message);
    this.name = 'MigrationCompatibilityError';
    this.kind = kind;
    this.details = details;
  }
}

/** @public */
export class ReferencedExtensionTableError extends TragetiError {
  readonly namespace: string;
  readonly blockingTables: string[];

  constructor(namespace: string, blockingTables: string[]) {
    super(
      ErrorCode.REFERENCED_EXTENSION_TABLE,
      `Cannot delete namespace "${namespace}" — extension tables reference it: ${blockingTables.join(', ')}. Pass { cascade: true } to delete per-namespace rows from each.`,
    );
    this.name = 'ReferencedExtensionTableError';
    this.namespace = namespace;
    this.blockingTables = blockingTables;
  }
}

/** @public */
export class MissingPeerDependencyError extends TragetiError {
  readonly packageName: string;
  readonly installCommand: string;
  readonly alternative?: string;

  constructor(packageName: string, installCommand: string, alternative?: string) {
    const altSuffix = alternative ? ` Alternative: ${alternative}` : '';
    super(
      ErrorCode.MISSING_PEER_DEPENDENCY,
      `Missing peer dependency "${packageName}". Install with: ${installCommand}.${altSuffix}`,
    );
    this.name = 'MissingPeerDependencyError';
    this.packageName = packageName;
    this.installCommand = installCommand;
    if (alternative !== undefined) this.alternative = alternative;
  }
}

/** @public */
export class IndexingError extends TragetiError {
  readonly assertionId?: string;

  constructor(code: string, message: string, options: { assertionId?: string } = {}) {
    super(code, message);
    this.name = 'IndexingError';
    if (options.assertionId !== undefined) this.assertionId = options.assertionId;
  }
}

/** @public */
export class RetrievalInputError extends TragetiError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'RetrievalInputError';
  }
}

/** Per-item failure entry shared by IndexBatchResult and ReindexResult.
 *
 * @public
 */
export interface SkippedEntry {
  assertionId: string;
  reason: string;
  errorCode?: string;
}

/** @public */
export class ReindexError extends TragetiError {
  readonly namespace: string;
  readonly indexed: number;
  /** Populated for a REINDEX_PARTIAL_REJECTED error: the per-item skips that
   *  the staging build collected under `onProviderError: 'skip'`. */
  readonly skipped?: readonly SkippedEntry[];
  /** Populated for a REINDEX_PARTIAL_REJECTED error: actionable recovery guidance. */
  readonly advice?: string;

  constructor(
    namespace: string,
    indexed: number,
    cause: unknown,
    options?: { code?: string; skipped?: readonly SkippedEntry[]; advice?: string },
  ) {
    // A string `cause` is library-generated (safe); a raw Error from a
    // provider may carry sensitive payloads, so only its stable code is shown.
    const detail = typeof cause === 'string' ? cause : `cause code: ${errorCodeOf(cause)}`;
    super(
      options?.code ?? ErrorCode.REINDEX_ERROR,
      `Reindex failed for namespace "${namespace}" after indexing ${indexed} rows: ${detail}`,
      { cause },
    );
    this.name = 'ReindexError';
    this.namespace = namespace;
    this.indexed = indexed;
    if (options?.skipped) this.skipped = options.skipped;
    if (options?.advice) this.advice = options.advice;
  }
}

/** @public */
export class EmbeddingProviderError extends TragetiError {
  readonly providerName: string;
  readonly indexed: number;

  constructor(providerName: string, indexed: number, cause: unknown, extraMessage?: string) {
    const tail = extraMessage ? ` ${extraMessage}` : '';
    // A raw provider Error message may carry remote payloads, prompt
    // fragments, query text, request IDs, or secrets — never interpolate it.
    // A string `cause` is library-generated (safe by construction).
    const detail = typeof cause === 'string' ? cause : `cause code: ${errorCodeOf(cause)}`;
    super(
      ErrorCode.EMBEDDING_PROVIDER_ERROR,
      `Embedding provider "${providerName}" failed after ${indexed} rows: ${detail}.${tail}`,
      { cause },
    );
    this.name = 'EmbeddingProviderError';
    this.providerName = providerName;
    this.indexed = indexed;
  }
}

/**
 * Derive a short, sanitized, stable error-code token from an unknown thrown
 * value — the thrown error's `.code` when it carries one, otherwise `'UNKNOWN'`.
 * Used for `skipped[].errorCode` and `TRGT_RETRIEVAL_DEBUG_HOOK_ERROR` logging,
 * where a raw error message must never be surfaced (it may leak content,
 * query text, or secrets).
 */
export function errorCodeOf(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code: unknown = err.code;
    if (typeof code === 'string' && code.length > 0) {
      return code.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64);
    }
  }
  return 'UNKNOWN';
}
