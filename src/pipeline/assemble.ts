import type { ContextAssemblyOptions, AssembledContext, ContextFormatter, RetrievalQuery } from '../domain/types.js';
import type { TragetiStore } from '../store/TragetiStore.js';
import { ErrorCode, RetrievalInputError } from '../errors/index.js';
import { DEFAULT_ASSEMBLY_RETRIEVAL_LIMIT } from '../internal/retrieval-defaults.js';
import { positiveIntegerOptionError } from '../internal/validate.js';

interface AssembleOptions extends ContextAssemblyOptions {
  globalFormatter: ContextFormatter;
}

const DEFAULT_EXPANSION_TOKENS_PER_ASSERTION = 64;
const DEFAULT_EXPANSION_MAX_LIMIT = 1000;

function resolveRetrievalLimit(options: ContextAssemblyOptions): number {
  if (options.retrievalLimit !== undefined) {
    if (options.retrievalLimit === false || options.retrievalLimit === null) return DEFAULT_ASSEMBLY_RETRIEVAL_LIMIT;
    const err = positiveIntegerOptionError(options.retrievalLimit, 'retrievalLimit');
    if (err) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_LIMIT, err);
    return options.retrievalLimit;
  }
  if (options.retrievalExpansion === false) return DEFAULT_ASSEMBLY_RETRIEVAL_LIMIT;

  const expansion = options.retrievalExpansion ?? {};
  const tokensPerAssertion = expansion.tokensPerAssertion ?? DEFAULT_EXPANSION_TOKENS_PER_ASSERTION;
  const maxLimit = expansion.maxLimit ?? DEFAULT_EXPANSION_MAX_LIMIT;
  const tokensErr = positiveIntegerOptionError(tokensPerAssertion, 'retrievalExpansion.tokensPerAssertion');
  if (tokensErr) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_LIMIT, tokensErr);
  const maxErr = positiveIntegerOptionError(maxLimit, 'retrievalExpansion.maxLimit');
  if (maxErr) throw new RetrievalInputError(ErrorCode.RETRIEVAL_INVALID_LIMIT, maxErr);
  const expanded = Math.ceil(options.tokenBudget / tokensPerAssertion);
  return Math.min(Math.max(DEFAULT_ASSEMBLY_RETRIEVAL_LIMIT, expanded), maxLimit);
}

export async function assembleContext(store: TragetiStore, options: AssembleOptions): Promise<AssembledContext> {
  // Public-input validation before any SQLite execution (spec §200-202).
  // tokenBudget is a soft cap; public contract requires a positive integer.
  const tb = options.tokenBudget;
  if (!Number.isInteger(tb) || tb <= 0) {
    throw new RetrievalInputError(
      ErrorCode.RETRIEVAL_INVALID_TOKEN_BUDGET,
      `tokenBudget must be a positive integer, got ${String(tb)}`,
    );
  }

  const query: RetrievalQuery = {
    namespace: options.namespace,
    temporalAnchor: options.temporalAnchor,
    limit: resolveRetrievalLimit(options),
  };
  if (options.queryEmbedding !== undefined) query.queryEmbedding = options.queryEmbedding;
  if (options.queryText !== undefined) query.queryText = options.queryText;
  if (options.queryTextMode !== undefined) query.queryTextMode = options.queryTextMode;
  if (options.temporalWindow !== undefined) query.temporalWindow = options.temporalWindow;
  if (options.entityTypes !== undefined) query.entityTypes = options.entityTypes;
  if (options.assertionTypes !== undefined) query.assertionTypes = options.assertionTypes;
  if (options.minConfidence !== undefined) query.minConfidence = options.minConfidence;
  if (options.includeSuperseded !== undefined) query.includeSuperseded = options.includeSuperseded;
  if (options.expandLinks !== undefined) query.expandLinks = options.expandLinks;
  if (options.maxDepth !== undefined) query.maxDepth = options.maxDepth;
  if (options.mode !== undefined) query.mode = options.mode;
  if (options.scorer !== undefined) query.scorer = options.scorer;
  if (options.reranker !== undefined) query.reranker = options.reranker;
  if (options.candidatePoolSize !== undefined) query.candidatePoolSize = options.candidatePoolSize;
  if (options.rerankCandidateLimit !== undefined) query.rerankCandidateLimit = options.rerankCandidateLimit;
  if (options.where !== undefined) query.where = options.where;
  if (options.existsIn !== undefined) query.existsIn = options.existsIn;
  if (options.rerankTimeoutMs !== undefined) query.rerankTimeoutMs = options.rerankTimeoutMs;
  if (options.rerankFailureMode !== undefined) query.rerankFailureMode = options.rerankFailureMode;
  if (options.middleware !== undefined) query.middleware = options.middleware;
  if (options.retrievalStrategy !== undefined) query.retrievalStrategy = options.retrievalStrategy;
  if (options.debug !== undefined) query.debug = options.debug;
  if (options.signal !== undefined) query.signal = options.signal;

  const retrieval = await store.retrieve(query);
  const assertions = retrieval.results;

  const formatter = options.formatter ?? options.globalFormatter;
  const formatted = formatter.format(assertions, options);

  // The assertions actually rendered into `text`. A formatter that reorders or
  // regroups (e.g. StructuredFormatter) reports them via `includedAssertions`;
  // for third-party formatters that omit it, fall back to the input prefix.
  const renderedAssertions =
    formatted.includedAssertions ?? (formatted.truncated ? assertions.slice(0, formatted.includedCount) : assertions);

  const positions = renderedAssertions.map((a) => a.validFrom);
  const from = positions.length > 0 ? Math.min(...positions) : options.temporalAnchor;
  const to = positions.length > 0 ? Math.max(...positions) : options.temporalAnchor;

  return {
    text: formatted.text,
    assertions: renderedAssertions,
    tokenEstimate: formatted.tokenEstimate,
    truncated: formatted.truncated,
    metadata: formatted.metadata,
    coverage: {
      totalAssertions: retrieval.meta.matchedCount,
      fetchedAssertions: assertions.length,
      includedAssertions: formatted.includedCount,
      positionRange: { from, to },
    },
  };
}
