import { OpenAICompatibleEmbeddingError } from './errors.js';
import { resolveBaseUrl } from './host.js';
import { validateEmbeddingsResponse } from './validate.js';

/** Structural copy of trageti's `EmbedOptions`; the core is not imported at runtime. */
export interface EmbedCallOptions {
  signal?: AbortSignal;
  purpose?: 'assertion' | 'query' | 'reindex';
}

export interface OpenAICompatiblePrefixes {
  /** Prepended to texts embedded with `purpose: 'query'`. */
  query?: string;
  /** Prepended to texts embedded with `purpose: 'assertion'` or `'reindex'`. */
  assertion?: string;
}

export interface OpenAICompatibleEmbeddingOptions {
  /** Server root, for example `http://127.0.0.1:8080`. `/v1/embeddings` is appended. */
  baseUrl: string;
  /** Value of the request `model` field. */
  model: string;
  /** Vector length every response must have. */
  dimension: number;
  /** Provider name reported to trageti. Default `openai-compatible:<model>`. */
  name?: string;
  /** Sent as `Authorization: Bearer <apiKey>` only when supplied. */
  apiKey?: string;
  /** Non-loopback hosts that may receive text, matched exactly against the URL host. */
  allowedHosts?: readonly string[];
  /** Maximum texts per HTTP request. Default 64. */
  maxBatchSize?: number;
  prefixes?: OpenAICompatiblePrefixes;
  /** Per-HTTP-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Retries after the first attempt (network errors, HTTP 408/429/5xx only). Default 2. */
  maxRetries?: number;
  /** Delay before retry number `n` (1-based), in milliseconds. Default: jittered exponential. */
  backoffMs?: (retry: number) => number;
  /** `fetch` implementation. Defaults to the global `fetch`; intended for tests. */
  fetch?: typeof globalThis.fetch;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function defaultBackoff(retry: number): number {
  const base = Math.min(2000, 100 * 2 ** (retry - 1));
  return base * (0.5 + Math.random() * 0.5);
}

function requirePositiveInt(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_OPTIONS', `${name} must be a positive integer`);
  }
}

function abortedError(extra: {
  batchIndex: number;
  batchCount: number;
  inputCount: number;
}): OpenAICompatibleEmbeddingError {
  return new OpenAICompatibleEmbeddingError('EMBED_ABORTED', 'Embedding request was aborted by the caller', extra);
}

/**
 * `EmbeddingProvider` for any server exposing `POST /v1/embeddings` in the
 * OpenAI wire format (llama.cpp `llama-server --embedding`, vLLM, Ollama, ...).
 *
 * Only loopback hosts are accepted unless listed in `allowedHosts`. Errors
 * never contain request text, vectors, response bodies or the API key.
 */
export class OpenAICompatibleEmbeddingProvider {
  readonly name: string;
  readonly dimension: number;

  private readonly endpoint: string;
  private readonly model: string;
  private readonly apiKey: string | undefined;
  private readonly maxBatchSize: number;
  private readonly prefixes: OpenAICompatiblePrefixes;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly backoffMs: (retry: number) => number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(options: OpenAICompatibleEmbeddingOptions) {
    this.endpoint = `${resolveBaseUrl(options.baseUrl, options.allowedHosts ?? [])}/v1/embeddings`;
    if (typeof options.model !== 'string' || options.model === '') {
      throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_OPTIONS', 'model must be a non-empty string');
    }
    requirePositiveInt('dimension', options.dimension);
    this.maxBatchSize = options.maxBatchSize ?? 64;
    requirePositiveInt('maxBatchSize', this.maxBatchSize);
    this.timeoutMs = options.timeoutMs ?? 30_000;
    requirePositiveInt('timeoutMs', this.timeoutMs);
    this.maxRetries = options.maxRetries ?? 2;
    if (!Number.isInteger(this.maxRetries) || this.maxRetries < 0) {
      throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_OPTIONS', 'maxRetries must be a non-negative integer');
    }
    // eslint-disable-next-line no-control-regex -- header injection guard
    if (options.apiKey !== undefined && (options.apiKey === '' || /[\u0000-\u001f\u007f]/.test(options.apiKey))) {
      throw new OpenAICompatibleEmbeddingError(
        'EMBED_INVALID_OPTIONS',
        'apiKey must be a non-empty single-line string',
      );
    }
    this.model = options.model;
    this.dimension = options.dimension;
    this.name = options.name ?? `openai-compatible:${options.model}`;
    this.apiKey = options.apiKey;
    this.prefixes = options.prefixes ?? {};
    this.backoffMs = options.backoffMs ?? defaultBackoff;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async embed(texts: readonly string[], options: EmbedCallOptions = {}): Promise<Float32Array[]> {
    const { signal } = options;
    const batchCount = Math.ceil(texts.length / this.maxBatchSize);
    if (signal?.aborted === true) throw abortedError({ batchIndex: 0, batchCount, inputCount: texts.length });
    texts.forEach((text, i) => {
      if (typeof text !== 'string') {
        throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_INPUT', `Input ${i} is not a string`, {
          inputCount: texts.length,
        });
      }
    });

    const prefix =
      options.purpose === 'query'
        ? this.prefixes.query
        : options.purpose === undefined
          ? undefined
          : this.prefixes.assertion;
    const inputs = prefix ? texts.map((text) => prefix + text) : texts;

    const result: Float32Array[] = [];
    for (let b = 0; b < batchCount; b++) {
      const batch = inputs.slice(b * this.maxBatchSize, (b + 1) * this.maxBatchSize);
      result.push(...(await this.embedBatch(batch, b, batchCount, signal)));
    }
    return result;
  }

  private async embedBatch(
    batch: readonly string[],
    batchIndex: number,
    batchCount: number,
    signal: AbortSignal | undefined,
  ): Promise<Float32Array[]> {
    const ctx = { batchIndex, batchCount, inputCount: batch.length };
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted === true) throw abortedError(ctx).withAttempts(attempt - 1);
      try {
        return await this.requestOnce(batch, ctx, signal);
      } catch (error) {
        if (!(error instanceof OpenAICompatibleEmbeddingError)) throw error;
        const retryable =
          error.code === 'EMBED_NETWORK_ERROR' ||
          (error.code === 'EMBED_HTTP_ERROR' && error.status !== undefined && RETRYABLE_STATUS.has(error.status));
        if (!retryable || attempt > this.maxRetries) throw error.withAttempts(attempt);
        await this.wait(this.backoffMs(attempt), signal);
      }
    }
  }

  private wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  private async requestOnce(
    batch: readonly string[],
    ctx: { batchIndex: number; batchCount: number; inputCount: number },
    signal: AbortSignal | undefined,
  ): Promise<Float32Array[]> {
    const controller = new AbortController();
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onCallerAbort = (): void => {
      controller.abort();
    };
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          reject(new Error('aborted'));
        },
        { once: true },
      );
    });

    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.apiKey !== undefined) headers['authorization'] = `Bearer ${this.apiKey}`;

    const work = async (): Promise<Float32Array[]> => {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: this.model, input: batch, encoding_format: 'float' }),
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => undefined);
        throw new OpenAICompatibleEmbeddingError(
          'EMBED_REDIRECT_REFUSED',
          'Server answered with a redirect, which is never followed',
          {
            ...ctx,
            status: response.status,
          },
        );
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new OpenAICompatibleEmbeddingError(
          'EMBED_HTTP_ERROR',
          `Embedding request failed with HTTP ${response.status} (batch ${ctx.batchIndex + 1}/${ctx.batchCount})`,
          { ...ctx, status: response.status },
        );
      }
      const text = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new OpenAICompatibleEmbeddingError(
          'EMBED_INVALID_RESPONSE',
          `Invalid embeddings response in batch ${ctx.batchIndex + 1}/${ctx.batchCount}: body is not valid JSON`,
          ctx,
        );
      }
      return validateEmbeddingsResponse(json, { ...ctx, dimension: this.dimension });
    };

    try {
      return await Promise.race([work(), aborted]);
    } catch (error) {
      if (error instanceof OpenAICompatibleEmbeddingError) throw error;
      if (signal?.aborted === true) throw abortedError(ctx);
      if (state.timedOut) {
        throw new OpenAICompatibleEmbeddingError(
          'EMBED_TIMEOUT',
          `Embedding request timed out after ${this.timeoutMs} ms (batch ${ctx.batchIndex + 1}/${ctx.batchCount})`,
          ctx,
        );
      }
      // Deliberately drop the original error: it may carry request details.
      throw new OpenAICompatibleEmbeddingError(
        'EMBED_NETWORK_ERROR',
        `Embedding request failed at the network level (batch ${ctx.batchIndex + 1}/${ctx.batchCount})`,
        ctx,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}
