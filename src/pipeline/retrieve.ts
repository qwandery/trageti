import type { Database } from 'better-sqlite3';
import type {
  RetrievalQuery,
  RetrievalResult,
  RetrievalMeta,
  RetrievedAssertion,
  Assertion,
  IRetrievalScorer,
  RetrievalMiddleware,
  GraphQueryAdapter,
  ScoredCandidate,
  IRetrievalReranker,
  RerankCandidate,
  RerankFailureMode,
  RerankingContext,
  QueryTextMode,
  RetrievalStrategy,
  RetrievalStep,
  RetrievalStepInfo,
} from '../domain/types.js';
import type { AssertionRepository } from '../db/repositories/AssertionRepository.js';
import type { EmbeddingRepository } from '../db/repositories/EmbeddingRepository.js';
import { quoteIdent } from '../internal/sql-ident.js';
import { applyAfterHooks, applyMiddlewareAsync } from './middleware.js';
import { ErrorCode, RetrievalInputError, errorCodeOf } from '../errors/index.js';
import type { Logger, Metrics } from '../internal/logger.js';
import { observe } from '../internal/logger.js';
import { EMPTY_FILTER_SCHEMA, compileExtensionFilters } from './filters.js';
import type { CompiledExtensionFilters, ExtensionFilterSchema } from './filters.js';
import {
  DEFAULT_RETRIEVAL_LIMIT,
  MAX_CANDIDATE_POOL_SIZE,
  OVERSAMPLE_MULTIPLIER,
  VEC0_MAX_K,
} from '../internal/retrieval-defaults.js';
import { toFloat32Array, vectorValidationError } from '../internal/vector.js';
import {
  finiteNumberError,
  literalOptionError,
  nonNegativeIntegerOptionError,
  positiveIntegerOptionError,
  stringArrayOptionError,
} from '../internal/validate.js';

interface RetrieveContext {
  assertionRepo: AssertionRepository;
  embeddingRepo: EmbeddingRepository;
  getEmbeddingTable: (namespace: string) => string | null;
  getPositionRange: (namespace: string) => { min: number | null; max: number | null };
  /** Configured embedding dimension for a namespace, or null if vectorless. */
  getDimension: (namespace: string) => number | null;
  globalScorer: IRetrievalScorer;
  globalReranker?: IRetrievalReranker;
  globalRerankTimeoutMs?: number;
  globalRerankFailureMode?: RerankFailureMode;
  /** Host-declared columns and tables that `where` / `existsIn` may reference. */
  extensionFilterSchema?: ExtensionFilterSchema;
  globalMiddleware: readonly RetrievalMiddleware[];
  graphAdapter: GraphQueryAdapter;
  logger: Logger;
  metrics: Metrics | null;
}

/**
 * Invoke a `RetrievalDebug.onStep` hook safely. The hook is synchronous and
 * must not throw; a throwing handler is wrapped, swallowed, and logged once
 * as `TRGT_RETRIEVAL_DEBUG_HOOK_ERROR` so a broken hook never breaks retrieval.
 */
function debugStep(
  query: RetrievalQuery,
  logger: Logger,
  step: RetrievalStep,
  info: Omit<RetrievalStepInfo, 'step'>,
): void {
  const hook = query.debug?.onStep;
  if (!hook) return;
  try {
    hook(step, { step, ...info });
  } catch (err) {
    // Never log the raw error — it may carry caller content, query text, or
    // secrets. Only the thrown error's stable code (or 'UNKNOWN') is recorded.
    logger.warn('TRGT_RETRIEVAL_DEBUG_HOOK_ERROR', { step, errorCode: errorCodeOf(err) });
  }
}

interface Step1Row {
  id: string;
  content: string;
  valid_from: number;
  confidence: number;
  entity_type: string | null;
  created_at: string;
}

interface Step2Row {
  assertion_id: string;
  semantic_distance: number;
}

interface Step3Row {
  assertion_id: string;
  bm25_score: number;
}

const RETRIEVAL_STRATEGIES = ['hybrid', 'vector', 'bm25'] as const;
const RETRIEVAL_MODES = ['snapshot', 'trajectory'] as const;
const QUERY_TEXT_MODES = ['phrase', 'fts5'] as const;
const RERANK_FAILURE_MODES = ['throw', 'fallback'] as const;

export function validateRetrievalQuery(query: RetrievalQuery): void {
  const limit = query.limit ?? DEFAULT_RETRIEVAL_LIMIT;
  const limitError = positiveIntegerOptionError(limit, 'limit');
  if (limitError) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_LIMIT, limitError);

  const anchorError = finiteNumberError(query.temporalAnchor, 'temporalAnchor');
  if (anchorError) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_TEMPORAL_ANCHOR, anchorError);

  if (query.retrievalStrategy !== undefined) {
    const err = literalOptionError(query.retrievalStrategy, 'retrievalStrategy', RETRIEVAL_STRATEGIES);
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_STRATEGY, err);
  }
  if (query.mode !== undefined) {
    const err = literalOptionError(query.mode, 'mode', RETRIEVAL_MODES);
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_MODE, err);
  }
  if (query.queryTextMode !== undefined) {
    const err = literalOptionError(query.queryTextMode, 'queryTextMode', QUERY_TEXT_MODES);
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_QUERY_TEXT_MODE, err);
  }
  if (query.maxDepth !== undefined) {
    const err = nonNegativeIntegerOptionError(query.maxDepth, 'maxDepth');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_MAX_DEPTH, err);
  }
  if (query.candidatePoolSize !== undefined) {
    const err = positiveIntegerOptionError(query.candidatePoolSize, 'candidatePoolSize');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE, err);
    if (query.candidatePoolSize < limit || query.candidatePoolSize > MAX_CANDIDATE_POOL_SIZE) {
      throw new RetrievalInputError(
        ErrorCode.RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE,
        `candidatePoolSize (${String(query.candidatePoolSize)}) must be >= limit (${String(limit)}) and <= ${String(MAX_CANDIDATE_POOL_SIZE)}`,
      );
    }
  }
  if (query.rerankCandidateLimit !== undefined) {
    const err = positiveIntegerOptionError(query.rerankCandidateLimit, 'rerankCandidateLimit');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT, err);
    // A pool smaller than `limit` would return a tail of results that the
    // reranker never scored, mixing two score scales in one result list.
    if (query.rerankCandidateLimit < limit) {
      throw new RetrievalInputError(
        ErrorCode.RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT,
        `rerankCandidateLimit (${String(query.rerankCandidateLimit)}) must be >= limit (${String(limit)})`,
      );
    }
  }

  if (query.rerankTimeoutMs !== undefined) {
    const err = positiveIntegerOptionError(query.rerankTimeoutMs, 'rerankTimeoutMs');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_RERANK_OPTION, err);
  }
  if (query.rerankFailureMode !== undefined) {
    const err = literalOptionError(query.rerankFailureMode, 'rerankFailureMode', RERANK_FAILURE_MODES);
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_RERANK_OPTION, err);
  }

  const tw = query.temporalWindow;
  if (tw?.from !== undefined) {
    const err = finiteNumberError(tw.from, 'temporalWindow.from');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_TEMPORAL_WINDOW, err);
  }
  if (tw?.to !== undefined) {
    const err = finiteNumberError(tw.to, 'temporalWindow.to');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_TEMPORAL_WINDOW, err);
  }
  if (tw?.from !== undefined && tw.to !== undefined && tw.from > tw.to) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_INVALID_TEMPORAL_WINDOW,
      `temporalWindow.from (${String(tw.from)}) must not exceed temporalWindow.to (${String(tw.to)})`,
    );
  }

  if (
    query.minConfidence !== undefined &&
    (!Number.isFinite(query.minConfidence) || query.minConfidence < 0 || query.minConfidence > 1)
  ) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_INVALID_CONFIDENCE,
      `minConfidence must be within [0, 1], got ${String(query.minConfidence)}`,
    );
  }
  if (query.entityTypes !== undefined) {
    const err = stringArrayOptionError(query.entityTypes, 'entityTypes');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_FILTER, err);
  }
  if (query.assertionTypes !== undefined) {
    const err = stringArrayOptionError(query.assertionTypes, 'assertionTypes');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_FILTER, err);
  }
}

export async function retrieve(
  db: Database,
  ctx: RetrieveContext,
  query: RetrievalQuery,
  options: { skipBefore?: boolean } = {},
): Promise<RetrievalResult> {
  const started = Date.now();
  const callMiddleware = query.middleware ?? [];
  const core = (q: RetrievalQuery): Promise<RetrievalResult> => retrieveCore(db, ctx, q);
  const result = options.skipBefore
    ? await core(query)
    : await applyMiddlewareAsync(ctx.globalMiddleware, callMiddleware, query, core);
  if (options.skipBefore) {
    result.results = applyAfterHooks(ctx.globalMiddleware, callMiddleware, result.results, query);
  }
  result.meta.tookMs = Date.now() - started;
  observe(ctx.metrics ?? undefined, 'trageti.retrieve.tookMs', result.meta.tookMs);
  observe(ctx.metrics ?? undefined, 'trageti.retrieve.candidateCount', result.meta.candidateCount);
  return result;
}

/**
 * Escape user input for safe FTS5 phrase matching. Wraps in double quotes
 * and escapes inner double quotes; FTS5 treats the result as a literal
 * phrase rather than operator syntax (spec §queryTextMode: 'phrase' default).
 */
function escapeFts5Phrase(text: string): string {
  return `"${text.replace(/"/g, '""')}"`;
}

function buildMeta(
  query: RetrievalQuery,
  limit: number,
  strategy: RetrievalStrategy,
  queryTextMode: QueryTextMode | null,
  opts: {
    candidateCount: number;
    matchedCount: number;
    vectorApplied: boolean;
    bm25Applied: boolean;
    rerankApplied?: boolean;
  },
): RetrievalMeta {
  return {
    namespace: query.namespace,
    temporalAnchor: query.temporalAnchor,
    limit,
    candidateCount: opts.candidateCount,
    matchedCount: opts.matchedCount,
    retrievalStrategy: strategy,
    vectorApplied: opts.vectorApplied,
    bm25Applied: opts.bm25Applied,
    queryTextMode,
    rerankApplied: opts.rerankApplied ?? false,
    warnings: [],
  };
}

/** Internal marker for a reranker call abandoned at its deadline. */
class RerankTimeoutError extends Error {}

/**
 * Call the reranker under an optional deadline.
 *
 * The reranker receives a signal that aborts on the caller's signal or at the
 * deadline. A reranker that ignores the signal is still abandoned at the
 * deadline: the returned promise rejects with `RerankTimeoutError` and the
 * late result (or late rejection) is discarded.
 */
async function callReranker(
  reranker: IRetrievalReranker,
  inputs: RerankCandidate[],
  context: Omit<RerankingContext, 'signal'>,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): Promise<number[]> {
  if (timeoutMs === undefined) {
    return reranker.rerank(inputs, { ...context, ...(callerSignal !== undefined && { signal: callerSignal }) });
  }
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      deadline.abort();
      reject(new RerankTimeoutError());
    }, timeoutMs);
  });
  // Promise.resolve().then() also turns a synchronous throw into a rejection.
  const call = Promise.resolve().then(() => reranker.rerank(inputs, { ...context, signal }));
  // After a timeout nobody awaits `call`; keep its late rejection from
  // surfacing as an unhandled rejection.
  call.catch(() => undefined);
  try {
    return await Promise.race([call, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

async function retrieveCore(db: Database, ctx: RetrieveContext, query: RetrievalQuery): Promise<RetrievalResult> {
  validateRetrievalQuery(query);
  // Validated and compiled once; rejected before any query runs.
  const extensionFilters = compileExtensionFilters(query, ctx.extensionFilterSchema ?? EMPTY_FILTER_SCHEMA);
  const limit = query.limit ?? DEFAULT_RETRIEVAL_LIMIT;
  const oversample = query.candidatePoolSize ?? limit * OVERSAMPLE_MULTIPLIER;
  const mode = query.mode ?? 'snapshot';
  const strategy = query.retrievalStrategy ?? 'hybrid';
  const queryTextMode = query.queryTextMode ?? 'phrase';

  // Treat a whitespace-only queryText as absent.
  const hasQueryText = typeof query.queryText === 'string' && query.queryText.trim().length > 0;
  const hasQueryEmbedding = Boolean(query.queryEmbedding);

  // Meta reports the effective query-text mode only when a queryText was
  // actually supplied; a vector-only call carries no text mode.
  const metaQueryTextMode: QueryTextMode | null = hasQueryText ? queryTextMode : null;
  const emptyMeta = (vectorApplied: boolean, bm25Applied: boolean): RetrievalMeta =>
    buildMeta(query, limit, strategy, metaQueryTextMode, {
      candidateCount: 0,
      matchedCount: 0,
      vectorApplied,
      bm25Applied,
    });
  const applyVector = strategy !== 'bm25' && hasQueryEmbedding;
  const embeddingTable = applyVector ? ctx.getEmbeddingTable(query.namespace) : null;
  const vectorCanRun = applyVector && embeddingTable !== null;
  const vectorSkipReason = applyVector && !vectorCanRun ? 'VECTOR_INDEX_NOT_READY' : null;
  const applyBm25 = strategy !== 'vector' && hasQueryText;

  if (strategy === 'vector' && vectorSkipReason !== null) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_VECTOR_INDEX_NOT_READY,
      `Namespace "${query.namespace}" has no readable vector index table; index assertions before vector retrieval.`,
    );
  }

  const withVectorWarning = (result: RetrievalResult): RetrievalResult => {
    if (vectorSkipReason !== null) {
      result.meta.warnings.push({
        code: 'TRGT_RETRIEVE_VECTOR_SKIPPED',
        message: `vector retrieval skipped: ${vectorSkipReason}`,
      });
    }
    return result;
  };

  // Per-step wall-clock: each call returns the ms elapsed since the previous
  // call, i.e. the duration of the step just completed.
  let stepStart = Date.now();
  const sinceStep = (): number => {
    const now = Date.now();
    const d = now - stepStart;
    stepStart = now;
    return d;
  };

  // Strategy-specific input validation.
  if (strategy === 'vector' && !hasQueryEmbedding) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_REQUIRES_VECTOR_INPUT,
      "retrievalStrategy 'vector' requires queryEmbedding or an embedding provider",
    );
  }
  if (strategy === 'bm25' && !hasQueryText) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_REQUIRES_QUERY_TEXT,
      "retrievalStrategy 'bm25' requires a non-empty queryText",
    );
  }
  if (!hasQueryText && !hasQueryEmbedding) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_INPUT_EMPTY,
      'retrieve requires a non-empty queryText, a queryEmbedding, or both',
    );
  }

  // queryEmbedding length vs the namespace's configured dimension.
  if (query.queryEmbedding) {
    const dim = ctx.getDimension(query.namespace);
    const vectorError = vectorValidationError(query.queryEmbedding, dim, 'queryEmbedding');
    if (vectorError) {
      throw new RetrievalInputError(ErrorCode.RETRIEVAL_DIMENSION_MISMATCH, vectorError);
    }
  }

  debugStep(query, ctx.logger, 'validate', {
    candidateCount: 0,
    tookMs: sinceStep(),
  });

  // Step 1: Temporal filter (applies in all strategies). BM25-only and
  // hybrid fallback push these predicates into the FTS query instead of
  // materializing every temporal candidate id in JS first.
  const useVectorBoundedTemporalSelection = vectorCanRun;
  const useFtsBoundedTemporalSelection = !vectorCanRun && applyBm25 && hasQueryText;
  const step1 =
    useFtsBoundedTemporalSelection || useVectorBoundedTemporalSelection ? [] : runStep1(db, query, extensionFilters);
  const temporalCandidateCount =
    useFtsBoundedTemporalSelection || useVectorBoundedTemporalSelection
      ? countStep1(db, query, extensionFilters)
      : step1.length;
  debugStep(query, ctx.logger, 'temporal-filter', {
    candidateCount: temporalCandidateCount,
    tookMs: sinceStep(),
  });
  if (temporalCandidateCount === 0) {
    return withVectorWarning({
      results: [],
      meta: emptyMeta(strategy !== 'bm25' && hasQueryEmbedding, strategy !== 'vector' && hasQueryText),
    });
  }

  const step1Map = new Map(step1.map((r) => [r.id, r]));

  // Step 2: Vector candidate selection (when applicable).
  const step2Rows: Step2Row[] = [];
  if (applyVector && query.queryEmbedding) {
    const rows =
      embeddingTable === null
        ? []
        : runStep2Temporal(db, embeddingTable, query, query.queryEmbedding, oversample, extensionFilters);
    for (const r of rows) step2Rows.push(r);
  }
  debugStep(query, ctx.logger, 'semantic', {
    applied: vectorCanRun,
    candidateCount: step2Rows.length,
    tookMs: sinceStep(),
  });

  // Step 3: BM25. BM25 selects its own candidates over the temporal candidate
  // set, independently of Step 2 (vector). In hybrid retrieval both branches
  // contribute candidates and the union is scored, so a strong keyword hit is
  // kept even when it is absent from the vector top-k.
  const bm25Map = new Map<string, number>();
  if (applyBm25 && query.queryText) {
    const ftsText = queryTextMode === 'phrase' ? escapeFts5Phrase(query.queryText) : query.queryText;
    try {
      const step3 = runStep3Temporal(db, query, ftsText, oversample, extensionFilters);
      for (const row of step3) bm25Map.set(row.assertion_id, row.bm25_score);
    } catch (err) {
      // A malformed raw FTS5 expression surfaces as a SQLite parse error. Under
      // 'phrase' mode the escaping above prevents this; under 'fts5' mode the
      // caller's expression is at fault. Never echo the offending query text or
      // the raw SQLite syntax fragment — both can carry caller content
      // (spec Security Considerations: untrusted query text).
      if (queryTextMode === 'fts5') {
        throw new RetrievalInputError(
          ErrorCode.RETRIEVAL_INVALID_QUERY_TEXT,
          "queryText is not a valid FTS5 expression for queryTextMode: 'fts5'. " +
            "Use queryTextMode: 'phrase' for literal text, or correct the FTS5 query syntax.",
        );
      }
      throw err;
    }
  }

  debugStep(query, ctx.logger, 'keyword', {
    applied: applyBm25,
    candidateCount: bm25Map.size,
    tookMs: sinceStep(),
  });

  // Build the candidate set: the union of the vector-selected rows (when
  // Step 2 ran) and the BM25 hits (when Step 3 ran). A candidate found by only
  // one branch carries a null score component for the other.
  const candidateIds = new Set<string>();
  if (vectorCanRun) {
    for (const r of step2Rows) candidateIds.add(r.assertion_id);
  }
  for (const id of bm25Map.keys()) candidateIds.add(id);
  if (candidateIds.size === 0) {
    return withVectorWarning({
      results: [],
      meta: buildMeta(query, limit, strategy, metaQueryTextMode, {
        candidateCount: 0,
        matchedCount: temporalCandidateCount,
        vectorApplied: vectorCanRun,
        bm25Applied: applyBm25,
      }),
    });
  }

  const oversampledIds =
    useFtsBoundedTemporalSelection || useVectorBoundedTemporalSelection
      ? [...candidateIds]
      : [...candidateIds].filter((id) => step1Map.has(id));
  const hydrated = ctx.assertionRepo.getByIds(oversampledIds);
  const hydratedById = new Map(hydrated.map((a) => [a.id, a]));
  const semanticById = new Map(step2Rows.map((r) => [r.assertion_id, r.semantic_distance]));
  if (useFtsBoundedTemporalSelection) {
    for (const assertion of hydrated) {
      step1Map.set(assertion.id, {
        id: assertion.id,
        content: assertion.content,
        valid_from: assertion.validFrom,
        confidence: assertion.confidence,
        entity_type: assertion.entityType,
        created_at: assertion.createdAt,
      });
    }
  }
  if (useVectorBoundedTemporalSelection) {
    for (const assertion of hydrated) {
      step1Map.set(assertion.id, {
        id: assertion.id,
        content: assertion.content,
        valid_from: assertion.validFrom,
        confidence: assertion.confidence,
        entity_type: assertion.entityType,
        created_at: assertion.createdAt,
      });
    }
  }

  const candidates: Array<{
    id: string;
    candidate: ScoredCandidate;
    s1: Step1Row;
    assertion: Assertion;
  }> = [];
  for (const id of oversampledIds) {
    const s1row = step1Map.get(id);
    const assertion = hydratedById.get(id);
    if (!s1row || !assertion) continue;
    candidates.push({
      id,
      s1: s1row,
      assertion,
      candidate: {
        assertion,
        semanticDistance: semanticById.get(id) ?? null,
        bm25Score: bm25Map.get(id) ?? null,
        position: s1row.valid_from,
      },
    });
  }

  // Step 4: Score.
  const scorer = query.scorer ?? ctx.globalScorer;
  const positionRange = ctx.getPositionRange(query.namespace);
  const scoringContext = {
    temporalAnchor: query.temporalAnchor,
    namespacePositionRange: positionRange,
    query,
  };

  const scores = scorer.scoreBatch(
    candidates.map((c) => c.candidate),
    scoringContext,
  );
  if (scores.length !== candidates.length) {
    throw new RetrievalInputError(
      ErrorCode.SCORER_BATCH_LENGTH_MISMATCH,
      `RetrievalScorer.scoreBatch returned ${String(scores.length)} scores for ${String(candidates.length)} candidates`,
    );
  }
  // Scorer output must be finite — NaN / ±Infinity would corrupt ranking.
  for (const s of scores) {
    if (!Number.isFinite(s)) {
      throw new RetrievalInputError(
        ErrorCode.SCORER_INVALID_OUTPUT,
        `RetrievalScorer produced a non-finite score (${String(s)})`,
      );
    }
  }
  debugStep(query, ctx.logger, 'score', {
    candidateCount: candidates.length,
    tookMs: sinceStep(),
  });

  // Step 5: Rank with deterministic tie-breaking
  //   (score DESC, validFrom DESC, createdAt ASC, id ASC).
  type RankedCandidate = (typeof candidates)[number] & {
    score: number;
    firstStageScore: number;
    rerankScore?: number;
  };
  // `score` is the ordering score. It starts as the first-stage score and is
  // replaced by the reranker score for every candidate a reranker scores;
  // `firstStageScore` keeps the original for the `scores` breakdown.
  const ranked: RankedCandidate[] = candidates.map((c, i) => ({
    ...c,
    score: scores[i] ?? 0,
    firstStageScore: scores[i] ?? 0,
  }));
  const byScoreThenTuple = (a: RankedCandidate, b: RankedCandidate): number => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.s1.valid_from !== a.s1.valid_from) return b.s1.valid_from - a.s1.valid_from;
    if (a.assertion.createdAt !== b.assertion.createdAt) {
      return a.assertion.createdAt < b.assertion.createdAt ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  ranked.sort(byScoreThenTuple);

  const reranker = query.reranker === null ? undefined : (query.reranker ?? ctx.globalReranker);
  let rerankApplied = false;
  let rerankFallbackCode: string | null = null;
  const rerankCount = reranker
    ? Math.min(query.rerankCandidateLimit ?? limit * OVERSAMPLE_MULTIPLIER, ranked.length)
    : 0;
  if (reranker && rerankCount > 0) {
    const rerankPool = ranked.slice(0, rerankCount);
    const rerankInputs: RerankCandidate[] = rerankPool.map((c) => ({
      assertion: c.assertion,
      firstStageScore: c.score,
      scoreComponents: {
        semanticDistance: c.candidate.semanticDistance,
        bm25Score: c.candidate.bm25Score,
        position: c.candidate.assertion.validFrom,
      },
    }));
    const failureMode = query.rerankFailureMode ?? ctx.globalRerankFailureMode ?? 'throw';
    const timeoutMs = query.rerankTimeoutMs ?? ctx.globalRerankTimeoutMs;
    try {
      let rerankScores: number[];
      try {
        rerankScores = await callReranker(
          reranker,
          rerankInputs,
          { query, temporalAnchor: query.temporalAnchor, limit },
          query.signal,
          timeoutMs,
        );
      } catch (err) {
        if (err instanceof RerankTimeoutError) {
          throw new RetrievalInputError(
            ErrorCode.RERANKER_TIMEOUT,
            `IRetrievalReranker.rerank did not finish within rerankTimeoutMs (${String(timeoutMs)} ms)`,
          );
        }
        throw new RetrievalInputError(
          ErrorCode.RERANKER_ERROR,
          `IRetrievalReranker.rerank failed: ${errorCodeOf(err)}`,
        );
      }
      if (rerankScores.length !== rerankPool.length) {
        throw new RetrievalInputError(
          ErrorCode.RERANKER_BATCH_LENGTH_MISMATCH,
          `IRetrievalReranker.rerank returned ${String(rerankScores.length)} scores for ${String(rerankPool.length)} candidates`,
        );
      }
      for (const s of rerankScores) {
        if (!Number.isFinite(s)) {
          throw new RetrievalInputError(
            ErrorCode.RERANKER_INVALID_OUTPUT,
            `IRetrievalReranker produced a non-finite score (${String(s)})`,
          );
        }
      }
      // The reranker score becomes the ordering score. Ties fall under the same
      // determinism tuple as the first stage (validFrom DESC, createdAt ASC,
      // id ASC), so reranked output is reproducible.
      const rerankedPool: RankedCandidate[] = rerankPool.map((c, i) => {
        const rerankScore = rerankScores[i] ?? 0;
        return { ...c, score: rerankScore, rerankScore };
      });
      rerankedPool.sort(byScoreThenTuple);
      // Validation guarantees the pool covers `limit`, so every returned result
      // comes from the reranked pool. Candidates beyond the pool are dropped
      // from `ranked` rather than left behind with first-stage scores.
      ranked.length = 0;
      ranked.push(...rerankedPool);
      rerankApplied = true;
    } catch (err) {
      // Fallback keeps the first-stage order in `ranked`. A caller that
      // cancelled the retrieval gets the error, never a fallback result.
      if (failureMode !== 'fallback' || query.signal?.aborted === true) throw err;
      rerankFallbackCode = errorCodeOf(err);
      ctx.logger.warn('TRGT_RERANKER_FALLBACK', { namespace: query.namespace, errorCode: rerankFallbackCode });
    }
  }
  debugStep(query, ctx.logger, 'rerank', {
    applied: rerankApplied,
    candidateCount: rerankCount,
    tookMs: sinceStep(),
  });

  const topCandidates = ranked.slice(0, limit);

  const results: RetrievedAssertion[] = topCandidates.map((c) => ({
    ...c.candidate.assertion,
    score: c.score,
    scores:
      c.rerankScore === undefined
        ? { firstStage: c.firstStageScore }
        : { firstStage: c.firstStageScore, rerank: c.rerankScore },
    scoreComponents: {
      semanticDistance: c.candidate.semanticDistance,
      bm25Score: c.candidate.bm25Score,
      position: c.candidate.assertion.validFrom,
    },
  }));

  // `rank` reports the final ranked + truncated result set. It is emitted here
  // — immediately after sort/truncate — so it precedes the optional graph and
  // trajectory expansion steps, which decorate (never reorder) these results.
  debugStep(query, ctx.logger, 'rank', {
    candidateCount: results.length,
    tookMs: sinceStep(),
  });

  // Step 6: Graph expansion (optional). `includeSuperseded` is a
  // retrieval-wide option, so it propagates into link traversal too.
  let linkedCount = 0;
  if (query.expandLinks && results.length > 0) {
    const fromIds = results.map((r) => r.id);
    const links = ctx.graphAdapter.findConnected(db, query.namespace, fromIds, {
      temporalAnchor: query.temporalAnchor,
      maxDepth: query.maxDepth ?? 1,
      ...(query.includeSuperseded !== undefined && {
        includeSuperseded: query.includeSuperseded,
      }),
    });

    const linkedById = new Map<string, Assertion[]>();
    const targets = ctx.assertionRepo.getByIdsValidAt(
      [...new Set(links.map((link) => link.toId))],
      query.temporalAnchor,
      query.includeSuperseded === undefined ? {} : { includeSuperseded: query.includeSuperseded },
    );
    const targetById = new Map(targets.map((target) => [target.id, target]));
    for (const link of links) {
      const target = targetById.get(link.toId);
      if (!target) continue;
      const existing = linkedById.get(link.fromId) ?? [];
      if (!existing.some((a) => a.id === target.id)) {
        existing.push(target);
        linkedById.set(link.fromId, existing);
      }
    }

    for (const result of results) {
      const linked = linkedById.get(result.id);
      if (linked && linked.length > 0) {
        result.linkedAssertions = linked;
        linkedCount += linked.length;
      }
    }
  }
  debugStep(query, ctx.logger, 'graph-expand', {
    applied: Boolean(query.expandLinks && results.length > 0),
    candidateCount: linkedCount,
    tookMs: sinceStep(),
  });

  // Step 7: Trajectory expansion (v0.2). Always populate supersessionChain
  // when mode === 'trajectory' (using [] when there are no predecessors);
  // omit it entirely otherwise.
  let trajectoryCount = 0;
  if (mode === 'trajectory') {
    const chainsById = ctx.assertionRepo.getSupersessionChains(results.map((r) => r.id));
    for (const result of results) {
      const chain = chainsById.get(result.id) ?? [];
      result.supersessionChain = chain.length > 0 ? chain.slice(0, -1) : [];
      trajectoryCount += result.supersessionChain.length;
    }
  }
  debugStep(query, ctx.logger, 'trajectory-expand', {
    applied: mode === 'trajectory',
    candidateCount: trajectoryCount,
    tookMs: sinceStep(),
  });

  const meta = buildMeta(query, limit, strategy, metaQueryTextMode, {
    candidateCount: candidates.length,
    matchedCount: temporalCandidateCount,
    vectorApplied: vectorCanRun && step2Rows.length > 0,
    bm25Applied: applyBm25 && bm25Map.size > 0,
    rerankApplied,
  });
  if (rerankFallbackCode !== null) {
    meta.warnings.push({
      code: 'TRGT_RERANKER_FALLBACK',
      message: `reranker failed (${rerankFallbackCode}); results are in first-stage order`,
    });
  }
  return withVectorWarning({ results, meta });
}

function runStep1(db: Database, query: RetrievalQuery, filters: CompiledExtensionFilters): Step1Row[] {
  // `valid_from <= anchor` always applies. The upper bound
  // `(valid_until IS NULL OR valid_until > anchor)` selects exactly the
  // version valid AT the anchor — including the middle of a supersession
  // chain. It is dropped only for includeSuperseded:true, which then returns
  // every assertion that existed by the anchor (closed ones included).
  // NOTE: there is intentionally no `(supersedes_id IS NULL OR valid_until IS
  // NULL)` clause — that would wrongly drop a temporally-valid mid-chain row.
  const { conditions, params } = buildTemporalPredicate(query, filters);

  const sql = `SELECT a.id, a.content, a.valid_from, a.confidence, a.entity_type, a.created_at
               FROM trageti_assertions a
               WHERE ${conditions.join(' AND ')}`;

  return db.prepare<unknown[], Step1Row>(sql).all(...params);
}

function countStep1(db: Database, query: RetrievalQuery, filters: CompiledExtensionFilters): number {
  const { conditions, params } = buildTemporalPredicate(query, filters);
  const row = db
    .prepare<
      unknown[],
      { count: number }
    >(`SELECT COUNT(*) AS count FROM trageti_assertions a WHERE ${conditions.join(' AND ')}`)
    .get(...params);
  return row?.count ?? 0;
}

function buildTemporalPredicate(
  query: RetrievalQuery,
  filters: CompiledExtensionFilters,
): { conditions: string[]; params: unknown[] } {
  const conditions: string[] = ['a.namespace = ?', 'a.valid_from <= ?'];
  const params: unknown[] = [query.namespace, query.temporalAnchor];

  if (!query.includeSuperseded) {
    conditions.push('(a.valid_until IS NULL OR a.valid_until > ?)');
    params.push(query.temporalAnchor);
  }
  if (query.minConfidence !== undefined) {
    conditions.push('a.confidence >= ?');
    params.push(query.minConfidence);
  }
  if (query.temporalWindow?.from !== undefined) {
    conditions.push('a.valid_from >= ?');
    params.push(query.temporalWindow.from);
  }
  if (query.temporalWindow?.to !== undefined) {
    conditions.push('a.valid_from <= ?');
    params.push(query.temporalWindow.to);
  }
  if (query.entityTypes && query.entityTypes.length > 0) {
    conditions.push(`a.entity_type IN (${query.entityTypes.map(() => '?').join(',')})`);
    params.push(...query.entityTypes);
  }
  if (query.assertionTypes && query.assertionTypes.length > 0) {
    conditions.push(`a.type IN (${query.assertionTypes.map(() => '?').join(',')})`);
    params.push(...query.assertionTypes);
  }
  // Host-declared extension predicates join the temporal filter, so every
  // branch (plain, vector-bounded, FTS-bounded) and the matched count see the
  // same candidate set.
  conditions.push(...filters.conditions);
  params.push(...filters.params);

  return { conditions, params };
}

function runStep2Temporal(
  db: Database,
  embeddingTable: string,
  query: RetrievalQuery,
  queryEmbedding: Float32Array | number[],
  limit: number,
  filters: CompiledExtensionFilters,
): Step2Row[] {
  const vec = toFloat32Array(queryEmbedding);
  const { conditions, params } = buildTemporalPredicate(query, filters);

  // Tables created with the cosine metric support sqlite-vec's nearest-
  // neighbour query, which is several times faster than computing the distance
  // to every row. It cannot apply the temporal predicate itself, so the nearest
  // k rows of the whole table are fetched and the valid ones kept. Any valid
  // assertion outside those k rows is farther away than every row inside, so
  // once `limit` valid rows are found, or the table is exhausted, the result is
  // exactly what the full scan returns.
  if (limit <= VEC0_MAX_K && embeddingTableUsesCosineMetric(db, embeddingTable)) {
    const nearest = db.prepare<unknown[], Step2Row & { is_valid: number }>(`
      SELECT knn.assertion_id, knn.distance AS semantic_distance, (a.id IS NOT NULL) AS is_valid
      FROM (
        SELECT assertion_id, distance FROM ${quoteIdent(embeddingTable)}
        WHERE embedding MATCH ? AND k = ?
      ) knn
      LEFT JOIN trageti_assertions a ON a.id = knn.assertion_id AND ${conditions.join(' AND ')}
      ORDER BY knn.distance ASC
    `);
    for (let k = Math.min(VEC0_MAX_K, limit * KNN_OVERFETCH); ; k = Math.min(VEC0_MAX_K, k * KNN_GROWTH)) {
      const rows = nearest.all(vec, k, ...params);
      const valid = rows.filter((row) => row.is_valid === 1);
      const tableExhausted = rows.length < k;
      if (valid.length >= limit || tableExhausted) {
        return valid.slice(0, limit).map((row) => ({
          assertion_id: row.assertion_id,
          semantic_distance: row.semantic_distance,
        }));
      }
      // Too few of the nearest rows were valid (a selective filter, an early
      // anchor, many superseded rows). Widen the search; at sqlite-vec's limit,
      // fall through to the full scan, which has no such limit.
      if (k === VEC0_MAX_K) break;
    }
  }

  // Full scan: tables created before the cosine metric was declared (until
  // they are reindexed), and candidate pools larger than sqlite-vec's k limit.
  const sql = `
    SELECT ae.assertion_id,
           vec_distance_cosine(ae.embedding, ?) AS semantic_distance
    FROM ${quoteIdent(embeddingTable)} ae
    WHERE ae.assertion_id IN (
      SELECT a.id FROM trageti_assertions a
      WHERE ${conditions.join(' AND ')}
    )
    ORDER BY semantic_distance ASC
    LIMIT ?
  `;
  return db.prepare<unknown[], Step2Row>(sql).all(vec, ...params, limit);
}

/** The first nearest-neighbour query fetches this many times the pool, to absorb rows the filter drops. */
const KNN_OVERFETCH = 2;
/** Each retry multiplies k by this. */
const KNN_GROWTH = 4;

/**
 * Whether the namespace's vec0 table declares the cosine distance metric.
 * Tables created by earlier versions declare none (sqlite-vec then uses L2 for
 * nearest-neighbour queries), so they keep the full scan until a staging-swap
 * reindex recreates them.
 */
function embeddingTableUsesCosineMetric(db: Database, embeddingTable: string): boolean {
  const row = db
    .prepare<[string], { sql: string | null }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(embeddingTable);
  return /distance_metric\s*=\s*cosine/i.test(row?.sql ?? '');
}

function runStep3Temporal(
  db: Database,
  query: RetrievalQuery,
  queryText: string,
  limit: number,
  filters: CompiledExtensionFilters,
): Step3Row[] {
  const { conditions, params } = buildTemporalPredicate(query, filters);
  // CROSS JOIN fixes the join order: SQLite never reorders it. The full-text
  // index must be the outer loop, so the cost follows the number of matching
  // rows. With a plain JOIN the planner drove from the assertions table and
  // probed the full-text index once per valid assertion, which made every
  // keyword query cost time proportional to the namespace size.
  const sql = `
    SELECT a.id AS assertion_id, bm25(trageti_fulltext) AS bm25_score
    FROM trageti_fulltext
    CROSS JOIN trageti_assertions a ON a.rowid = trageti_fulltext.rowid
    WHERE trageti_fulltext MATCH ?
      AND ${conditions.join(' AND ')}
    ORDER BY bm25(trageti_fulltext) ASC
    LIMIT ?
  `;
  return db.prepare<unknown[], Step3Row>(sql).all(queryText, ...params, limit);
}
