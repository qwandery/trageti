import type { Database, Options as BetterSqlite3ConstructorOptions } from 'better-sqlite3';
import type { Logger, Metrics } from '../internal/logger.js';

// ─── Core domain ─────────────────────────────────────────────────────────────

/** @public */
export interface Episode {
  id: string;
  namespace: string;
  /** Caller-defined ordinal: consistent, comparable, stable within a namespace. */
  position: number;
  /** ISO 8601 — real-world time of the event; display and audit only. */
  occurredAt: string;
  /** Caller-defined; opaque to the library. */
  type: string;
  content: string;
  /** ISO 8601 — when the system recorded this episode. */
  createdAt: string;
  /** Caller-registered extended columns, populated at query time. */
  extensions: Record<string, unknown>;
}

/** @public */
export interface Assertion {
  id: string;
  namespace: string;
  /** Caller-defined; opaque to the library. */
  type: string;
  /** The claim, in natural language. */
  content: string;
  /** Position at which this became true. */
  validFrom: number;
  /** Position at which superseded; null = currently valid. Must be > validFrom when set. */
  validUntil: number | null;
  /** 0.0–1.0; caller-assigned. */
  confidence: number;
  /** FK → episodes.id */
  sourceEpisodeId: string;
  /** FK → assertions.id — the assertion this replaces (strictly new → old). */
  supersedesId: string | null;
  /** Optional: groups assertions about the same entity. */
  entityId: string | null;
  /** Optional: caller-defined entity classification. */
  entityType: string | null;
  /** Required, always populated on read. At least one citation per spec v0.2. */
  citations: AssertionCitation[];
  /** ISO 8601 — when the system recorded this assertion. */
  createdAt: string;
  /** Caller-registered extended columns, populated at query time. */
  extensions: Record<string, unknown>;
}

/**
 * Source reference for an assertion. Every assertion must have at least one citation.
 * Multiple citations are permitted for assertions synthesised from more than one passage.
 *
 * @public
 */
export interface AssertionCitation {
  id: string;
  /** FK → trageti_assertions.id */
  assertionId: string;
  /** FK → trageti_episodes.id — required; validated at write time. Must share the assertion's namespace. */
  episodeId: string;
  /** Required, non-empty. Caller-defined reference string; format opaque to the library. */
  sourceRef: string;
  /** Verbatim text from the source passage. Strongly recommended; null permitted but warned on write. */
  excerpt: string | null;
  /** Optional positional anchor within the source; format caller-defined. */
  excerptStart?: string;
  /** Optional positional anchor within the source; format caller-defined. */
  excerptEnd?: string;
  /** Caller-defined additional citation data; stored as JSON. */
  metadata?: Record<string, unknown>;
  /** ISO 8601 */
  createdAt: string;
}

/**
 * Inline citation shape accepted by writeAssertion(). Caller supplies id; assertionId
 * and createdAt are filled in by the store at insert time.
 *
 * @public
 */
export type NewAssertionCitation = Omit<AssertionCitation, 'assertionId' | 'createdAt'>;

/**
 * Citation shape accepted by `writeCitation()` when attaching a citation to an
 * already-written assertion. The caller supplies `assertionId`; `createdAt` is
 * filled in by the store.
 *
 * @public
 */
export type NewLateCitation = Omit<AssertionCitation, 'createdAt'>;

/**
 * Legacy v0.2 input shape. v0.3 introduces NewAssertionInput (nullable fields
 * become optional) and NormalizedNewAssertion (validators receive null-filled
 * shape). NewAssertion is preserved for back-compat; v0.3 writeAssertion accepts
 * NewAssertionInput and normalizes to NormalizedNewAssertion internally.
 */
/**
 * @deprecated Use `NewAssertionInput` (the v0.3 write-API shape). `NewAssertion`
 * is retained as an alias for back-compat and will be removed in a future
 * major version.
 *
 * @public
 */
export type NewAssertion = NewAssertionInput;

/**
 * v0.3 public write-API shape. `validUntil`, `supersedesId`, `entityId`, and
 * `entityType` are optional; omitting them is equivalent to passing `null`.
 *
 * @public
 */
export type NewAssertionInput = Omit<
  Assertion,
  'createdAt' | 'extensions' | 'citations' | 'validUntil' | 'supersedesId' | 'entityId' | 'entityType'
> & {
  validUntil?: number | null;
  supersedesId?: string | null;
  entityId?: string | null;
  entityType?: string | null;
  citations: NewAssertionCitation[];
  /**
   * Values for declared assertion extension columns (`ColumnExtension` with
   * `table: 'trageti_assertions'`), keyed by column name. Written in the same
   * transaction as the assertion. A key that is not a declared column, or a
   * value that is not a string, finite number, boolean or null, fails
   * validation. Columns left out take their declared default.
   */
  extensions?: Record<string, FilterScalar>;
};

/**
 * v0.3 shape passed to AssertionValidator.validate(). Every nullable field is
 * explicit `null` (never `undefined`). `extensions` holds the values supplied
 * on write (an empty object when none were).
 *
 * @public
 */
export type NormalizedNewAssertion = Omit<Assertion, 'createdAt' | 'extensions' | 'citations'> & {
  citations: NewAssertionCitation[];
  extensions: Record<string, FilterScalar>;
};

// ─── Extension filters ────────────────────────────────────────────────────────

/**
 * A value that can be compared with an extension column.
 *
 * @public
 */
export type FilterScalar = string | number | boolean | null;

/**
 * A predicate on one declared assertion extension column:
 * - a scalar: equality (`null` means `IS NULL`);
 * - `{ in: [...] }`: membership, at most 500 values;
 * - `{ gt, gte, lt, lte }`: a numeric range, any combination.
 *
 * @public
 */
export type ColumnFilter =
  | FilterScalar
  | { in: FilterScalar[] }
  | { gt?: number; gte?: number; lt?: number; lte?: number };

/**
 * Keep only assertions that have a row in a declared extension table (a
 * `TableExtension` with an `assertionIdColumn`). `equals` adds column
 * equalities on that row. Typical use: a host-owned approvals table, with
 * `{ table: 'approvals', equals: { status: 'approved' } }`.
 *
 * @public
 */
export interface ExistsInFilter {
  table: string;
  equals?: Record<string, FilterScalar>;
}

/** v0.4 write-API shape for episodes. Extension-column values are not accepted
 * by the core writer; registered extension columns are read back under
 * `Episode.extensions`.
 *
 * @public
 */
export type NewEpisodeInput = Omit<Episode, 'createdAt' | 'extensions'>;

/** @public */
export interface AssertionLink {
  id: string;
  namespace: string;
  fromId: string;
  toId: string;
  /** Caller-defined; opaque to the library. */
  linkType: string;
  validFrom: number;
  validUntil: number | null;
  /** FK → episodes.id */
  sourceEpisodeId: string;
  /** ISO 8601 */
  createdAt: string;
  /** Caller-registered extended columns, populated at query time. */
  extensions: Record<string, unknown>;
}

/** v0.4 write-API shape for links. Extension-column values are not accepted by
 * the core writer; registered extension columns are read back under
 * `AssertionLink.extensions`.
 *
 * @public
 */
export type NewAssertionLinkInput = Omit<AssertionLink, 'createdAt' | 'extensions'>;

/** @public */
export interface NewEpisodeBundleInput {
  episode: NewEpisodeInput;
  assertions: NewAssertionInput[];
  links?: NewAssertionLinkInput[];
}

/** @public */
export interface EpisodeBundleWriteResult {
  episode: Episode;
  assertions: Assertion[];
  links: AssertionLink[];
}

/** Link shape returned by graph adapters. The store hydrates public
 * `AssertionLink.extensions` for built-in repository-backed links, so custom
 * adapters may omit the extensions bag.
 *
 * @public
 */
export type GraphAdapterLink = Omit<AssertionLink, 'extensions'> & {
  extensions?: Record<string, unknown>;
};

/** @public */
export interface NamespaceConfig {
  namespace: string;
  /** Null for vectorless namespaces in v0.3. */
  embeddingDimension: number | null;
  createdAt: string;
  /** Arbitrary caller metadata; stored as JSON. */
  config: Record<string, unknown>;
}

// ─── Retrieval ────────────────────────────────────────────────────────────────

/** @public */
export type RetrievalMode = 'snapshot' | 'trajectory';
/** @public */
export type RetrievalStrategy = 'hybrid' | 'vector' | 'bm25';
/** @public */
export type QueryTextMode = 'phrase' | 'fts5';

/**
 * The pipeline steps a retrieval pass can report (debug hook + explain).
 *
 * @public
 */
export type RetrievalStep =
  | 'validate'
  | 'temporal-filter'
  | 'semantic'
  | 'keyword'
  | 'score'
  | 'rerank'
  | 'rank'
  | 'graph-expand'
  | 'trajectory-expand';

/**
 * Per-step observability payload passed to `RetrievalDebug.onStep`.
 *
 * @public
 */
export interface RetrievalStepInfo {
  /** Pipeline step this payload describes. */
  step: RetrievalStep;
  /** Candidate count produced by / surviving this step. */
  candidateCount: number;
  /** Wall-clock time spent in this step, in milliseconds. */
  tookMs: number;
  /** Human-readable step notes. */
  notes?: string[];
  /** Additional structured step-specific details. */
  details?: Record<string, unknown>;
  /** Whether the step's optional branch actually applied. */
  applied?: boolean;
}

/** @public */
export interface RetrievalDebug {
  onStep?: (step: RetrievalStep, info: RetrievalStepInfo) => void;
}

/** @public */
export interface RetrievalQuery {
  namespace: string;
  /** Optional in v0.3; required when retrievalStrategy is 'vector' and no provider configured. */
  queryEmbedding?: Float32Array | number[];
  /** Enables BM25 scoring if provided. */
  queryText?: string;
  /** v0.3: default 'phrase' (escapes user input). 'fts5' preserves raw FTS5 syntax. */
  queryTextMode?: QueryTextMode;
  /** Retrieve assertions valid AT this position. */
  temporalAnchor: number;
  temporalWindow?: {
    from?: number;
    to?: number;
  };
  entityTypes?: string[];
  /** Any string values accepted — no enum enforced. */
  assertionTypes?: string[];
  minConfidence?: number;
  /** Default: false */
  includeSuperseded?: boolean;
  /** Default: false — one hop via GraphQueryAdapter */
  expandLinks?: boolean;
  maxDepth?: number;
  /** Default: 10 */
  limit?: number;
  /** Default: 'snapshot'. Trajectory mode attaches each result's supersession chain. */
  mode?: RetrievalMode;
  /** Default: 'hybrid'. */
  retrievalStrategy?: RetrievalStrategy;
  scorer?: IRetrievalScorer;
  /** Opt-in second-stage reranker. `null` disables a store-level reranker for this call. */
  reranker?: IRetrievalReranker | null;
  /**
   * Number of first-stage candidates fetched by each retrieval branch (vector
   * and keyword) before scoring. Default: `limit * 3`.
   *
   * What a larger pool does depends on the scorer. With `RRFScorer`'s default
   * rank-based recency, a candidate's score depends on the other candidates
   * fetched, so results change with the pool size and a large pool can let
   * recent but less relevant assertions displace relevant ones. With its
   * boost modes, scores do not depend on the pool and a larger pool only
   * costs time. Must be an integer from the effective
   * `limit` up to 10000; otherwise retrieval throws
   * `RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE`.
   */
  candidatePoolSize?: number;
  /**
   * Number of first-stage fused candidates passed to the reranker.
   * Default: `limit * 3`. Must be a positive integer not less than the
   * effective `limit`, so that every returned result has been reranked;
   * otherwise retrieval throws `RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`.
   */
  rerankCandidateLimit?: number;
  /**
   * Predicates on declared assertion extension columns, AND-combined. Applied
   * with the temporal filter, before ranking, in both the vector and the
   * keyword branch, so `limit` is filled from matching assertions and
   * `meta.matchedCount` counts only them. An undeclared column throws
   * `RETRIEVAL_INVALID_FILTER`. Values are bound parameters.
   */
  where?: Record<string, ColumnFilter>;
  /**
   * Predicates on declared extension tables, AND-combined with each other and
   * with `where`. Applied before ranking, like `where`. See `ExistsInFilter`.
   */
  existsIn?: ExistsInFilter[];
  /**
   * Deadline for the reranker call, in milliseconds (positive integer).
   * Overrides the store-level value. At the deadline the reranker's
   * `AbortSignal` aborts, the call is abandoned and a late result is
   * discarded, even if the reranker ignores the signal. No default: without
   * a value the reranker is bounded only by the caller's `signal`.
   */
  rerankTimeoutMs?: number;
  /**
   * What a reranker failure does (thrown error, timeout or invalid output).
   * `'throw'` (default) rejects the retrieval. `'fallback'` returns the
   * first-stage order, adds a `TRGT_RERANKER_FALLBACK` warning to
   * `meta.warnings` and sets `meta.rerankApplied` to `false`. Cancellation by
   * the caller's `signal` always rejects. Overrides the store-level value.
   */
  rerankFailureMode?: RerankFailureMode;
  middleware?: RetrievalMiddleware[];
  debug?: RetrievalDebug;
  /** Optional cancellation signal for provider-derived query embeddings. */
  signal?: AbortSignal;
}

/** @public */
export interface RetrievedAssertion extends Assertion {
  /**
   * The value that determined this result's position: the reranker score when
   * a reranker scored the candidate, otherwise the first-stage score. Results
   * are ordered by non-increasing `score`.
   */
  score: number;
  /**
   * Score breakdown. `firstStage` is always present. `rerank` is present if
   * and only if a reranker scored this candidate, and then equals `score`.
   */
  scores: {
    firstStage: number;
    rerank?: number;
  };
  /**
   * Raw scorer inputs; always populated for transparency.
   * bm25Score is the raw FTS5 BM25 value (negative; more-negative = better).
   * semanticDistance is null when this candidate came from a BM25-only branch.
   */
  scoreComponents: {
    semanticDistance: number | null;
    bm25Score: number | null;
    position: number;
  };
  linkedAssertions?: Assertion[];
  /**
   * Populated only when query.mode === 'trajectory'. Contains all *prior* versions
   * of this assertion in chronological order (oldest first), each with full citations.
   * Empty array means trajectory mode was requested but the result has no predecessors.
   * Absent (undefined) when mode is 'snapshot' or omitted.
   */
  supersessionChain?: Assertion[];
}

/**
 * A single non-fatal warning surfaced through a `RetrievalResult`.
 *
 * @public
 */
export interface RetrievalWarning {
  code: string;
  message: string;
}

/**
 * Metadata envelope returned alongside retrieval results.
 *
 * @public
 */
export interface RetrievalMeta {
  namespace: string;
  temporalAnchor: number;
  limit: number;
  /** Count of candidates considered before scoring/truncation. */
  candidateCount: number;
  /** Count of assertions matching namespace/filter/temporal predicates before retrieval ranking. */
  matchedCount: number;
  retrievalStrategy: RetrievalStrategy;
  vectorApplied: boolean;
  bm25Applied: boolean;
  /** Effective query-text mode, or `null` when the call carried no queryText. */
  queryTextMode: QueryTextMode | null;
  /**
   * True when a reranker scored the returned results. False when no reranker
   * was configured, when it had no candidates, or when it failed under
   * `rerankFailureMode: 'fallback'`.
   */
  rerankApplied: boolean;
  /** Wall-clock duration of the retrieval call, in milliseconds. */
  tookMs?: number;
  warnings: RetrievalWarning[];
}

/**
 * v0.3 retrieval envelope. `retrieve()` returns this shape; the bare-array
 * v0.2 return type is removed.
 *
 * @public
 */
export interface RetrievalResult {
  results: RetrievedAssertion[];
  meta: RetrievalMeta;
}

/** @public */
export interface RetrievalExplainStep {
  /** Pipeline step this entry describes. */
  step: RetrievalStep;
  /** SQL the step would execute, when applicable. */
  sql?: string;
  /** SQLite query plan for `sql`, when introspected. */
  queryPlan?: string;
  /** Estimated row count entering/leaving the step. */
  estimatedRows?: number;
  /** Whether the namespace's vec0 table is ready for this step. */
  vectorReady?: boolean;
  notes?: string[];
}

/** @public */
export interface RetrievalExplainResult {
  query: RetrievalQuery;
  retrievalStrategy: RetrievalStrategy;
  steps: RetrievalExplainStep[];
  wouldApplyVector: boolean;
  wouldApplyBm25: boolean;
  notes: string[];
}

/** @public */
export interface ScoredCandidate {
  assertion: Assertion;
  /** Cosine distance from sqlite-vec; null when candidate came from BM25-only. */
  semanticDistance: number | null;
  /** FTS5 BM25 score; null when no queryText or vector-only branch. More negative = better. */
  bm25Score: number | null;
  /** assertion's validFrom, for recency calculations. */
  position: number;
}

/** @public */
export interface ScoringContext {
  temporalAnchor: number;
  /** validFrom range across all assertions in the namespace; both null
   *  when the namespace has no assertions. */
  namespacePositionRange: {
    min: number | null;
    max: number | null;
  };
  query: RetrievalQuery;
}

/** @public */
export interface RerankCandidate {
  assertion: Assertion;
  firstStageScore: number;
  scoreComponents: RetrievedAssertion['scoreComponents'];
}

/** @public */
export interface RerankingContext {
  query: RetrievalQuery;
  temporalAnchor: number;
  limit: number;
  /**
   * Aborts when the caller's `signal` aborts or when `rerankTimeoutMs`
   * elapses. Present whenever either is configured.
   */
  signal?: AbortSignal;
}

/**
 * Behaviour on reranker failure. See `RetrievalQuery.rerankFailureMode`.
 *
 * @public
 */
export type RerankFailureMode = 'throw' | 'fallback';

/** @public */
export interface IRetrievalReranker {
  /**
   * Return one finite score per candidate. Higher scores rank first; ties keep
   * the first-stage deterministic ordering.
   */
  rerank(candidates: RerankCandidate[], context: RerankingContext): number[] | Promise<number[]>;
}

/** @public */
export type TokenCounter = (text: string) => number;

/** @public */
export interface FormatterTokenOptions {
  /** Default 0.25 when no tokenCounter is supplied. */
  tokensPerChar?: number;
  /** Optional model-specific token counter. Must return a finite non-negative number. */
  tokenCounter?: TokenCounter;
}

// ─── Context assembly ─────────────────────────────────────────────────────────

/** @public */
export interface ContextAssemblyOptions {
  namespace: string;
  queryEmbedding?: Float32Array | number[];
  queryText?: string;
  queryTextMode?: QueryTextMode;
  temporalAnchor: number;
  temporalWindow?: {
    from?: number;
    to?: number;
  };
  entityTypes?: string[];
  assertionTypes?: string[];
  minConfidence?: number;
  includeSuperseded?: boolean;
  tokenBudget: number;
  expandLinks?: boolean;
  maxDepth?: number;
  /** Default: 'snapshot'. Trajectory mode propagates to retrieve(). */
  mode?: RetrievalMode;
  retrievalStrategy?: RetrievalStrategy;
  scorer?: IRetrievalScorer;
  reranker?: IRetrievalReranker | null;
  /** First-stage candidates per retrieval branch. See `RetrievalQuery.candidatePoolSize`. */
  candidatePoolSize?: number;
  rerankCandidateLimit?: number;
  /** See `RetrievalQuery.where`. */
  where?: Record<string, ColumnFilter>;
  /** See `RetrievalQuery.existsIn`. */
  existsIn?: ExistsInFilter[];
  /** See `RetrievalQuery.rerankTimeoutMs`. */
  rerankTimeoutMs?: number;
  /** See `RetrievalQuery.rerankFailureMode`. */
  rerankFailureMode?: RerankFailureMode;
  middleware?: RetrievalMiddleware[];
  /**
   * Retrieve this many assertions before formatter truncation. A number is an
   * explicit cap. `false`/`null` disables token-budget expansion and uses the
   * default 100-row floor.
   */
  retrievalLimit?: number | false | null;
  /**
   * Controls default retrieval expansion from tokenBudget. Default estimates
   * 64 tokens per assertion, floors at 100, and caps at 1000. `false` disables
   * expansion.
   */
  retrievalExpansion?: false | { tokensPerAssertion?: number; maxLimit?: number };
  /** Optional tokenizer/counting hook used by built-in formatters. */
  tokenCounter?: TokenCounter;
  /** Per-call formatter override. */
  formatter?: ContextFormatter;
  /** Per-step retrieval debug hook (propagated to retrieve()). */
  debug?: RetrievalDebug;
  /** Optional cancellation signal (propagated to retrieve()). */
  signal?: AbortSignal;
}

/** @public */
export interface AssembledContext {
  text: string;
  assertions: RetrievedAssertion[];
  tokenEstimate: number;
  truncated: boolean;
  /** Formatter-specific metadata. */
  metadata: Record<string, unknown>;
  coverage: {
    totalAssertions: number;
    fetchedAssertions: number;
    includedAssertions: number;
    positionRange: { from: number; to: number };
  };
}

/** @public */
export interface FormattedContext {
  text: string;
  tokenEstimate: number;
  truncated: boolean;
  /** How many of the supplied assertions the formatter actually included
   *  (≤ the input count when truncated by token budget). An explicit field
   *  so context assembly never has to read a formatter-private metadata key. */
  includedCount: number;
  /** The assertions actually rendered into `text`, in render order. Optional
   *  for third-party `ContextFormatter`s; when present, `assembleContext()`
   *  uses it for `AssembledContext.assertions` so that field always matches
   *  the rendered text — required for formatters that reorder/regroup (e.g.
   *  `StructuredFormatter`). When absent, assembly falls back to the first
   *  `includedCount` of the input order. */
  includedAssertions?: RetrievedAssertion[];
  metadata: Record<string, unknown>;
}

// ─── Graph ────────────────────────────────────────────────────────────────────

/**
 * Adapter-facing traversal tuning. `GraphQueryAdapter` methods receive
 * `namespace` and the source ids as separate parameters, so this carries only
 * the traversal knobs. `maxDepth` is required here — the store resolves its
 * default before building this object.
 *
 * @public
 */
export interface GraphAdapterTraversalOptions {
  temporalAnchor: number;
  /** Hop budget. */
  maxDepth: number;
  /** undefined = all link types */
  linkTypes?: string[];
  /** When true, expired links (valid_until <= temporalAnchor) are traversed. */
  includeSuperseded?: boolean;
}

/**
 * Public options for `store.getConnected()`.
 *
 * @public
 */
export interface TraversalOptions {
  namespace: string;
  fromAssertionId: string;
  temporalAnchor: number;
  /** Hop budget. Optional — the store applies a documented default. */
  maxDepth?: number;
  /** undefined = all link types */
  linkTypes?: string[];
  includeSuperseded?: boolean;
}

/**
 * Public options for `store.findPath()`.
 *
 * @public
 */
export interface PathOptions {
  namespace: string;
  fromAssertionId: string;
  toAssertionId: string;
  temporalAnchor: number;
  /** Hop budget. Optional — the store applies a documented default. */
  maxDepth?: number;
  /** undefined = all link types */
  linkTypes?: string[];
  includeSuperseded?: boolean;
}

/**
 * Public options for `store.getTemporalSnapshot()`.
 *
 * @public
 */
export interface TemporalSnapshotOptions {
  namespace: string;
  atPosition: number;
  entityTypes?: string[];
  assertionTypes?: string[];
  includeSuperseded?: boolean;
}

// ─── Extension interfaces (contracts) ────────────────────────────────────────

/** @public */
export interface GraphQueryAdapter {
  findConnected(
    db: Database,
    namespace: string,
    fromIds: string[],
    options: GraphAdapterTraversalOptions,
  ): GraphAdapterLink[];

  findPath(
    db: Database,
    namespace: string,
    fromId: string,
    toId: string,
    options: GraphAdapterTraversalOptions,
  ): GraphAdapterLink[] | null;
}

/** @public */
export interface IRetrievalScorer {
  /**
   * Batch scoring hook. The retrieval pipeline always scores the full candidate
   * set so rank-based fusion and cross-candidate normalization can operate.
   * Must return an array whose length equals candidates.length; otherwise the
   * pipeline throws.
   */
  scoreBatch(candidates: ScoredCandidate[], context: ScoringContext): number[];
}

/**
 * @deprecated Use `IRetrievalScorer`.
 *
 * @public
 */
export type RetrievalScorer = IRetrievalScorer;

/** @public */
export interface ContextFormatter {
  format(assertions: RetrievedAssertion[], options: ContextAssemblyOptions): FormattedContext;
}

/** @public */
export interface AssertionValidator {
  validate(assertion: NormalizedNewAssertion): ValidationResult;
}

/** @public */
export interface ConnectionVerifier {
  verify(db: Database, logger?: Logger): void;
}

/** @public */
export interface RetrievalMiddleware {
  before?(query: RetrievalQuery): RetrievalQuery;
  after?(results: RetrievedAssertion[], query: RetrievalQuery): RetrievedAssertion[];
  /** Optional disposal hook; called from TragetiStore.close(). */
  dispose?(): void | Promise<void>;
}

// ─── Embedding provider ──────────────────────────────────────────────────────

/** @public */
export interface EmbedOptions {
  signal?: AbortSignal;
  purpose?: 'assertion' | 'query' | 'reindex';
}

/** @public */
export interface EmbeddingProvider {
  readonly name: string;
  readonly dimension: number;
  embed(texts: readonly string[], options?: EmbedOptions): Promise<Float32Array[]>;
}

// ─── Indexing ────────────────────────────────────────────────────────────────

/** @public */
export interface IndexBatchItem {
  assertionId: string;
  /** Optional pre-computed embedding. Required if no EmbeddingProvider is
   *  configured for the namespace. */
  embedding?: Float32Array | number[];
}

/** @public */
export interface IndexBatchOptions {
  /** Default 'fail-fast'. */
  onProviderError?: 'fail-fast' | 'skip';
  /** Default 64. Ignored in 'skip' mode. */
  batchSize?: number;
  signal?: AbortSignal;
}

/** @public */
export interface IndexBatchSkipped {
  assertionId: string;
  reason: string;
  errorCode?: string;
}

/** @public */
export interface IndexBatchResult {
  indexed: number;
  skipped: IndexBatchSkipped[];
}

// ─── Reindex / rebuild FTS ──────────────────────────────────────────────────

/** @public */
export interface ReindexOptions {
  /** Default 'staging-swap'. */
  strategy?: 'staging-swap' | 'in-place';
  /** Default 'fail-fast'. */
  onProviderError?: 'fail-fast' | 'skip';
  /** Default false. Required to commit a partial staging swap when skipped > 0. */
  allowPartialSwap?: boolean;
  /** Optional new dimension; defaults to the namespace's current dimension. */
  newDimension?: number;
  /** Per-batch row size while re-embedding. Default 64. */
  batchSize?: number;
  /** Optional cancellation signal. */
  signal?: AbortSignal;
  /** Embedding provider override for this reindex. */
  embeddingProvider?: EmbeddingProvider;
  /** Default true. When false, rebuild only active assertions and remove
   *  superseded embeddings from the target table. */
  includeSuperseded?: boolean;
}

/** @public */
export interface ReindexResult {
  reindexed: number;
  skipped: IndexBatchSkipped[];
  swappedAt?: string;
  durationMs: number;
}

/** @public */
export interface RebuildFtsOptions {
  tokenizer?: FTS5TokenizerConfig;
  batchSize?: number;
  signal?: AbortSignal;
}

/** @public */
export interface RebuildFtsResult {
  reindexedRows: number;
  newTokenizer: FTS5TokenizerConfig;
  durationMs: number;
}

// ─── Schema extensions ────────────────────────────────────────────────────────

/** @public */
export type LibraryTable = 'trageti_assertions' | 'trageti_episodes' | 'trageti_links';

/** @public */
export interface ColumnExtension {
  table: LibraryTable;
  /** Must not start with 'trageti_' or shadow any library column. */
  column: string;
  /** SQL column definition: type + optional DEFAULT + optional CHECK. */
  definition: string;
  /** Documentation only; not stored in the database. */
  description?: string;
}

/** @public */
export interface TableExtension {
  /** Must not start with 'trageti_'. */
  tableName: string;
  /** Full CREATE TABLE IF NOT EXISTS statement. */
  createSQL: string;
  /** v0.3: when true, deleteNamespace() requires cascade: true and generates a
   *  DELETE on the namespaceColumn. */
  referencesNamespace: boolean;
  /** v0.3: required when referencesNamespace is true. Validated at init() time
   *  against PRAGMA table_info on the created table. */
  namespaceColumn?: string;
  /**
   * Name of the column that holds an assertion ID. Declaring it makes the
   * table usable in `RetrievalQuery.existsIn`. Validated at init() time
   * against PRAGMA table_info on the created table.
   */
  assertionIdColumn?: string;
  description?: string;
}

/** @public */
export interface SchemaExtensions {
  columns?: ColumnExtension[];
  tables?: TableExtension[];
}

// ─── Migrations ───────────────────────────────────────────────────────────────

/** @public */
export interface Migration {
  version: number;
  description: string;
  /** v0.3: optional short name for migration logs. */
  name?: string;
  /** v0.3: when true, runner toggles PRAGMA foreign_keys around the migration. */
  requiresForeignKeyToggle?: boolean;
  up: (db: Database) => void;
}

/** @public */
export interface MigrationDescriptor {
  version: number;
  name: string;
  description: string;
  requiresForeignKeyToggle: boolean;
  /** ISO-8601 timestamp recorded when the migration was applied to this
   *  database, or `null` if it has not been applied yet. */
  appliedAt: string | null;
}

// ─── FTS5 tokenizer ───────────────────────────────────────────────────────────

/** @public */
export interface FTS5TokenizerConfig {
  tokenizer: string;
  tokenizerArgs?: string[];
  /** Opt out of the built-in tokenizer-name allow-list. The tokenizer name and
   *  args still must be safe SQL tokens because they are interpolated into FTS
   *  DDL. Set true only for a vetted custom FTS5 tokenizer name. */
  trustedCustomTokenizer?: boolean;
}

// ─── Init options ─────────────────────────────────────────────────────────────

/** @public */
export interface ValidationOptions {
  /** When true, writing a citation with null excerpt fails validation. When
   *  false (default), it emits TRGT_CITATION_EXCERPT_MISSING and proceeds. */
  requireCitationExcerpt?: boolean;
  /**
   * ID naming policy. IDs are database-global, not scoped to a namespace.
   * - `'none'` (default): any non-empty ID is accepted.
   * - `'namespace-prefix'`: every episode, assertion, link and citation ID
   *   written must start with `<namespace>:`. This rules out collisions
   *   between namespaces and keeps one tenant from naming another's IDs.
   * The policy applies to writes only; existing rows are not checked.
   */
  idPolicy?: IdPolicy;
}

/**
 * See `ValidationOptions.idPolicy`.
 *
 * @public
 */
export type IdPolicy = 'none' | 'namespace-prefix';

/**
 * See `TragetiStoreOptions.crossNamespaceLinks`.
 *
 * @public
 */
export type CrossNamespaceLinkPolicy = 'warn' | 'reject';

/** @public */
export interface TragetiStoreOptions {
  namespace: string;
  /** v0.3: optional. Omitting it registers the namespace as vectorless
   *  (BM25-only retrieval; cannot index vectors until upgradeNamespaceToVector). */
  embeddingDimension?: number;
  /** v0.3: optional embedding provider for the default namespace. */
  embeddingProvider?: EmbeddingProvider;
  maxEpisodeContentBytes?: number;
  graphAdapter?: GraphQueryAdapter;
  scorer?: IRetrievalScorer;
  reranker?: IRetrievalReranker;
  /** Store-level default for `RetrievalQuery.rerankTimeoutMs`. */
  rerankTimeoutMs?: number;
  /** Store-level default for `RetrievalQuery.rerankFailureMode`. Default `'throw'`. */
  rerankFailureMode?: RerankFailureMode;
  /**
   * Timing of namespace operation locks (taken by `reindexNamespace`).
   * - `heartbeatMs` (default 30 000): how often a running operation refreshes
   *   its lock. Time-based, so a long provider call does not look like a crash.
   * - `staleAfterMs` (default 900 000, 15 minutes): a lock whose last
   *   heartbeat is older than this is treated as left by a crashed process
   *   and cleared. Must be at least five times `heartbeatMs`.
   * Every process that shares the database should use the same values.
   */
  operationLocks?: { heartbeatMs?: number; staleAfterMs?: number };
  /**
   * What happens when a link's namespace, its source assertion's namespace and
   * its target assertion's namespace are not all equal.
   * - `'warn'` (default): the link is written and `TRGT_CROSS_NAMESPACE_LINK`
   *   is logged when the two endpoints are in different namespaces.
   * - `'reject'`: `writeLink` and bundle links fail with `ValidationError`.
   *   Use this when namespaces isolate tenants or data subjects.
   */
  crossNamespaceLinks?: CrossNamespaceLinkPolicy;
  defaultFormatter?: ContextFormatter;
  validators?: AssertionValidator[];
  connectionVerifier?: ConnectionVerifier;
  middleware?: RetrievalMiddleware[];
  fts5Tokenizer?: FTS5TokenizerConfig;
  schemaExtensions?: SchemaExtensions;
  /** v0.3: optional structured logger. Defaults to ConsoleLogger (warn/error to stderr). */
  logger?: Logger;
  /** v0.3: optional metrics sink. No default; emission is a no-op when unset. */
  metrics?: Metrics;
  validation?: ValidationOptions;
}

/** @public */
export interface CreateStoreOptions extends TragetiStoreOptions {
  /** Filename to open a new better-sqlite3 database, OR an existing Database
   *  instance to wrap. */
  database: string | Database;
  /**
   * Connection preparation (WAL journal mode, busy timeout, temp store,
   * loading `sqlite-vec`, extra pragmas).
   *
   * - `database` is a path: always applied, with defaults for anything unset.
   * - `database` is a connection the host opened: applied **only** when this
   *   option is supplied. Without it trageti changes none of those settings
   *   and loads no extension into the host's connection. The host is then
   *   responsible for WAL mode (needed for multi-process use), a busy
   *   timeout, and loading `sqlite-vec` if it uses vector namespaces.
   *
   * In both cases the connection verifier requires foreign-key enforcement
   * and turns it on if it is off; see `ConnectionVerifier`.
   */
  prepare?: PrepareDatabaseOptions;
  /**
   * When true, `database` must be a connection the host has already opened;
   * a string path is rejected with `ValidationError` before any file is
   * opened or created. Hosts that encrypt the database (for example with
   * SQLCipher) set this so that a path passed by mistake can never create an
   * unencrypted file. trageti does not inspect whether the handle is keyed:
   * encryption remains the host's responsibility. Default false.
   */
  requireHostHandle?: boolean;
  /** When true, close() also closes the underlying database. Defaults: true
   *  if `database` was a string (store opened it), false if a Database
   *  instance was passed in (caller owns it). */
  closeDatabaseOnStoreClose?: boolean;
}

/** Re-export of better-sqlite3's constructor options, so callers can pass
 *  strongly-typed forwarding options without importing better-sqlite3
 *  types directly.
 *
 * @public
 */
export type BetterSqlite3Options = BetterSqlite3ConstructorOptions;

/** @public */
export interface PrepareDatabaseOptions {
  /** Default true. */
  loadSqliteVec?: boolean;
  /**
   * Absolute path to the `sqlite-vec` loadable extension (`vec0.so`,
   * `vec0.dylib` or `vec0.dll`). Use it when the extension is bundled beside
   * the application, for example in an Electron or Tauri sidecar, where the
   * `sqlite-vec` npm package cannot resolve its own platform binary. The path
   * must be absolute and the file must exist; otherwise a `ValidationError`
   * is thrown before anything is loaded. Ignored when `loadSqliteVec` is
   * false. Load only a file you ship: an extension runs native code.
   */
  sqliteVecPath?: string;
  /** Default 'WAL'. */
  journalMode?: 'WAL' | 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'OFF';
  /** Default 5000. */
  busyTimeoutMs?: number;
  /** Default 'MEMORY'. */
  tempStore?: 'DEFAULT' | 'FILE' | 'MEMORY';
  pragmas?: Record<string, string | number>;
  /** Forwarded to `new Database(filename, options)` when source is a filename. */
  betterSqlite3?: BetterSqlite3Options;
}

/**
 * A vectorless namespace is upgraded by supplying a dimension, a provider, or
 * both. When both are supplied, `embeddingProvider.dimension` MUST match
 * `embeddingDimension`. When only a provider is supplied, the provider's
 * dimension becomes the namespace dimension.
 *
 * @public
 */
export type UpgradeNamespaceToVectorOptions =
  | {
      /** Dimension for the new vector configuration. */
      embeddingDimension: number;
      /** Optional provider to attach; when supplied, `provider.dimension`
       *  MUST match `embeddingDimension`. */
      embeddingProvider?: EmbeddingProvider;
    }
  | {
      /** Provider to attach. Its dimension becomes the namespace dimension. */
      embeddingProvider: EmbeddingProvider;
      embeddingDimension?: never;
    };

/** @public */
export interface InitNamespaceOptions {
  /** Embedding dimension. Omit for a vectorless namespace. On reopen of an
   *  existing vector-configured namespace, a mismatching value throws
   *  NamespaceDimensionMismatchError. */
  embeddingDimension?: number;
  /** Per-namespace embedding provider (process-local; never persisted). */
  embeddingProvider?: EmbeddingProvider;
  /** Arbitrary caller metadata stored as JSON. */
  config?: Record<string, unknown>;
}

/** @public */
export interface IndexingStateOptions {
  /** Default false. Include superseded assertions in indexing-state checks. */
  includeSuperseded?: boolean;
}

/** @public */
export interface DeleteNamespaceOptions {
  /**
   * Required when extension tables that hold per-namespace rows exist: tables
   * with `referencesNamespace: true`, and tables that declare an
   * `assertionIdColumn`. Their rows for the namespace are deleted too.
   */
  cascade?: boolean;
}

/**
 * What `deleteNamespace()` removed. Counts only; never content.
 *
 * @public
 */
export interface DeleteNamespaceResult {
  namespace: string;
  deleted: {
    episodes: number;
    assertions: number;
    citations: number;
    links: number;
    /** Rows removed from extension tables under `cascade`. */
    extensionRows: number;
  };
  /**
   * True when rows were deleted. Deleted rows are zeroed in the database
   * pages they occupied, but copies of their content can remain in the
   * full-text index and the write-ahead log until `purgeErasedData()` runs.
   * Run it, outside any transaction, to complete an erasure.
   */
  physicalCleanupPending: boolean;
}

/** @public */
export interface PurgeErasedDataOptions {
  /**
   * Also rebuild the database file with `VACUUM`. Needed only to scrub
   * content deleted without `secure_delete` (for example by an earlier
   * trageti version, or by the host's own statements). `VACUUM` rewrites the
   * whole file and needs free disk space of about the database size.
   * Default false.
   */
  vacuum?: boolean;
}

/**
 * Outcome of `purgeErasedData()`.
 *
 * @public
 */
export interface PurgeErasedDataResult {
  /** The full-text index was merged, dropping the entries of deleted rows. */
  fullTextOptimized: boolean;
  /** `VACUUM` ran (only when requested). */
  vacuumed: boolean;
  /**
   * The write-ahead log was checkpointed and truncated to zero bytes. False
   * when another connection held the log (a reader or writer was active), or
   * when the database is not in WAL mode and there is no log to truncate.
   */
  walTruncated: boolean;
  /** Journal mode of the connection, as SQLite reports it. */
  journalMode: string;
  /**
   * True when no erased content can remain in the database file or its log:
   * the full-text index was optimized and, in WAL mode, the log was
   * truncated. When false, retry once other connections are idle.
   */
  complete: boolean;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

/** @public */
export interface NamespaceStats {
  namespace: string;
  /** Null for vectorless namespaces. */
  embeddingDimension: number | null;
  /** True iff sqlite-vec is loaded AND the namespace's vec0 table exists. */
  vectorReady: boolean;
  episodeCount: number;
  assertionCount: number;
  activeAssertionCount: number;
  supersededCount: number;
  citationCount: number;
  linkCount: number;
  indexedCount: number;
  positionRange: { min: number | null; max: number | null };
}

// ─── Validation ───────────────────────────────────────────────────────────────

/** @public */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
}
