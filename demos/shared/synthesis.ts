import type {
  AssembledContext,
  ContextAssemblyOptions,
  RetrievalQuery,
  RetrievedAssertion,
  TragetiStore,
} from 'trageti';
import type { ExtractionProvider } from './providers.js';

export const DEFAULT_SYNTHESIS_TOKEN_BUDGET = 1000;

export interface SynthesisContextMeta {
  includedAssertions: number;
  totalAssertions: number;
  tokenEstimate: number;
  truncated: boolean;
  positionRange: { from: number; to: number };
}

export interface SynthesisResult {
  text: string;
  mode: 'live' | 'template';
  context: SynthesisContextMeta;
}

export interface SynthesisWarnLogger {
  warn(message: string): void;
}

export interface GenerateAssembledAnswerOptions {
  store: Pick<TragetiStore, 'assembleContext'>;
  extractor: ExtractionProvider;
  query: RetrievalQuery;
  annotation: string;
  tokenBudget?: number;
  live?: boolean;
  logger?: SynthesisWarnLogger;
}

export interface GenerateNarrativeSynthesisOptions {
  store: Pick<TragetiStore, 'assembleContext'>;
  extractor: ExtractionProvider;
  namespace: string;
  queryText: string;
  temporalAnchor: number;
  tokenBudget?: number;
  retrievalStrategy?: RetrievalQuery['retrievalStrategy'];
  live?: boolean;
  liveInstruction: string;
  fixtureText?: string;
  logger?: SynthesisWarnLogger;
}

export async function generateAssembledAnswer(options: GenerateAssembledAnswerOptions): Promise<SynthesisResult> {
  const ctx = await options.store.assembleContext(contextOptionsFromQuery(options.query, options.tokenBudget));
  const live = shouldUseLiveExtractor(options.extractor, options.live);
  if (live) {
    const text = await liveSynthesisOrNull(
      options.extractor,
      answerPrompt(options.annotation, options.query, ctx),
      'assembled answer',
      options.logger,
    );
    if (text !== null) return { text, mode: 'live', context: contextMeta(ctx) };
    options.logger?.warn('falling back to template synthesis for assembled answer');
  }
  return {
    text: templateAnswer(options.query, ctx),
    mode: 'template',
    context: contextMeta(ctx),
  };
}

export async function generateNarrativeSynthesis(options: GenerateNarrativeSynthesisOptions): Promise<SynthesisResult> {
  const ctx = await options.store.assembleContext({
    namespace: options.namespace,
    queryText: options.queryText,
    temporalAnchor: options.temporalAnchor,
    tokenBudget: options.tokenBudget ?? DEFAULT_SYNTHESIS_TOKEN_BUDGET,
    ...(options.retrievalStrategy ? { retrievalStrategy: options.retrievalStrategy } : {}),
  });
  const live = shouldUseLiveExtractor(options.extractor, options.live);
  if (live) {
    const text = await liveSynthesisOrNull(
      options.extractor,
      narrativePrompt(options.liveInstruction, ctx),
      'narrative synthesis',
      options.logger,
    );
    if (text !== null) return { text, mode: 'live', context: contextMeta(ctx) };
    options.logger?.warn('falling back to template synthesis for narrative synthesis');
  }
  return {
    text: options.fixtureText ?? templateAnswer({ queryText: options.queryText }, ctx),
    mode: 'template',
    context: contextMeta(ctx),
  };
}

const SYNTHESIS_MAX_ATTEMPTS = 2;

/**
 * Run a live synthesis extraction, re-attempting on empty or failed output.
 * Returns null when every attempt fails so the caller can fall back to the
 * deterministic template path instead of surfacing an empty answer.
 */
async function liveSynthesisOrNull(
  extractor: ExtractionProvider,
  prompt: string,
  label: string,
  logger?: SynthesisWarnLogger,
): Promise<string | null> {
  for (let attempt = 1; attempt <= SYNTHESIS_MAX_ATTEMPTS; attempt++) {
    try {
      const text = (await extractor.extract(prompt, { responseFormat: 'text' })).trim();
      if (text.length > 0) return text;
      logger?.warn(`${label} attempt ${String(attempt)}/${String(SYNTHESIS_MAX_ATTEMPTS)} returned empty output`);
    } catch (err) {
      logger?.warn(
        `${label} attempt ${String(attempt)}/${String(SYNTHESIS_MAX_ATTEMPTS)} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
  return null;
}

/**
 * Build context-assembly options from a retrieval query, so the context a
 * synthesis step sees is the one the query would retrieve. Every retrieval
 * field is carried over, including the reranker and the pre-ranking filters.
 */
export function contextOptionsFromQuery(query: RetrievalQuery, tokenBudget?: number): ContextAssemblyOptions {
  const options: ContextAssemblyOptions = {
    namespace: query.namespace,
    temporalAnchor: query.temporalAnchor,
    tokenBudget: tokenBudget ?? DEFAULT_SYNTHESIS_TOKEN_BUDGET,
  };
  if (query.queryEmbedding !== undefined) options.queryEmbedding = query.queryEmbedding;
  if (query.queryText !== undefined) options.queryText = query.queryText;
  if (query.queryTextMode !== undefined) options.queryTextMode = query.queryTextMode;
  if (query.temporalWindow !== undefined) options.temporalWindow = query.temporalWindow;
  if (query.entityTypes !== undefined) options.entityTypes = query.entityTypes;
  if (query.assertionTypes !== undefined) options.assertionTypes = query.assertionTypes;
  if (query.minConfidence !== undefined) options.minConfidence = query.minConfidence;
  if (query.includeSuperseded !== undefined) options.includeSuperseded = query.includeSuperseded;
  if (query.expandLinks !== undefined) options.expandLinks = query.expandLinks;
  if (query.maxDepth !== undefined) options.maxDepth = query.maxDepth;
  if (query.mode !== undefined) options.mode = query.mode;
  if (query.retrievalStrategy !== undefined) options.retrievalStrategy = query.retrievalStrategy;
  if (query.scorer !== undefined) options.scorer = query.scorer;
  if (query.reranker !== undefined) options.reranker = query.reranker;
  if (query.candidatePoolSize !== undefined) options.candidatePoolSize = query.candidatePoolSize;
  if (query.rerankCandidateLimit !== undefined) options.rerankCandidateLimit = query.rerankCandidateLimit;
  if (query.rerankTimeoutMs !== undefined) options.rerankTimeoutMs = query.rerankTimeoutMs;
  if (query.rerankFailureMode !== undefined) options.rerankFailureMode = query.rerankFailureMode;
  if (query.where !== undefined) options.where = query.where;
  if (query.existsIn !== undefined) options.existsIn = query.existsIn;
  if (query.middleware !== undefined) options.middleware = query.middleware;
  if (query.debug !== undefined) options.debug = query.debug;
  if (query.signal !== undefined) options.signal = query.signal;
  return options;
}

function shouldUseLiveExtractor(extractor: ExtractionProvider, live?: boolean): boolean {
  return live ?? extractor.provenance.kind !== 'fixture';
}

function contextMeta(ctx: AssembledContext): SynthesisContextMeta {
  return {
    includedAssertions: ctx.coverage.includedAssertions,
    totalAssertions: ctx.coverage.totalAssertions,
    tokenEstimate: ctx.tokenEstimate,
    truncated: ctx.truncated,
    positionRange: ctx.coverage.positionRange,
  };
}

function answerPrompt(annotation: string, query: RetrievalQuery, ctx: AssembledContext): string {
  return `Answer the demo query using only the assembled context below.

Query label: ${annotation}
Query text: ${query.queryText ?? '(query embedding only)'}
Temporal anchor: ${String(query.temporalAnchor)}
Retrieval mode: ${query.mode ?? 'snapshot'}

Rules:
- Write one concise grounded paragraph.
- Do not use outside knowledge.
- If the context is insufficient, say what is missing.
- Preserve temporal uncertainty and supersession when the context shows a change over time.

Context:
${ctx.text}`;
}

function narrativePrompt(instruction: string, ctx: AssembledContext): string {
  return `${instruction}

Use only the assembled context below. Be specific, avoid lists, and do not invent facts that are not directly supported. If the context is insufficient, preserve that uncertainty.

Context:
${ctx.text}`;
}

function templateAnswer(query: Pick<RetrievalQuery, 'queryText' | 'mode'>, ctx: AssembledContext): string {
  if (ctx.assertions.length === 0) {
    return 'The assembled context did not include any assertions for this query, so the demo cannot synthesize a supported answer.';
  }
  const selected = highestSignalAssertions(ctx.assertions, 4);
  const topic = query.queryText ? ` for "${query.queryText}"` : '';
  const trajectoryNote =
    query.mode === 'trajectory'
      ? ' Because this is trajectory context, the answer reflects how the stored picture changes over time.'
      : '';
  const truncationNote = ctx.truncated
    ? ' The context was truncated, so lower-priority supporting assertions may be omitted.'
    : '';
  return (
    `Based on ${String(ctx.coverage.includedAssertions)} assembled assertion(s)${topic}, the supported answer is: ` +
    sentenceList(selected.map((assertion) => assertion.content)) +
    `.${trajectoryNote}${truncationNote}`
  );
}

function highestSignalAssertions(assertions: readonly RetrievedAssertion[], limit: number): RetrievedAssertion[] {
  return [...assertions]
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.validFrom !== b.validFrom) return a.validFrom - b.validFrom;
      return a.id.localeCompare(b.id);
    })
    .slice(0, limit);
}

function sentenceList(parts: readonly string[]): string {
  const cleaned = parts.map((part) => stripTrailingPunctuation(part.trim())).filter((part) => part.length > 0);
  if (cleaned.length === 0) return 'no assertion text was available';
  if (cleaned.length === 1) return cleaned[0] ?? '';
  if (cleaned.length === 2) return `${cleaned[0]} and ${cleaned[1]}`;
  return `${cleaned.slice(0, -1).join('; ')}; and ${cleaned[cleaned.length - 1]}`;
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.!?]+$/u, '');
}
