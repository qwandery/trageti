import { OpenAICompatibleEmbeddingError } from './errors.js';

export interface BatchContext {
  batchIndex: number;
  batchCount: number;
  inputCount: number;
  dimension: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates a parsed `/v1/embeddings` response and returns the vectors in
 * request order (by the `index` field). Error messages carry counts only.
 */
export function validateEmbeddingsResponse(json: unknown, ctx: BatchContext): Float32Array[] {
  const fail = (code: 'EMBED_INVALID_RESPONSE' | 'EMBED_DIMENSION_MISMATCH', reason: string): never => {
    throw new OpenAICompatibleEmbeddingError(
      code,
      `Invalid embeddings response in batch ${ctx.batchIndex + 1}/${ctx.batchCount}: ${reason}`,
      { batchIndex: ctx.batchIndex, batchCount: ctx.batchCount, inputCount: ctx.inputCount },
    );
  };

  if (!isRecord(json) || !Array.isArray(json['data'])) {
    return fail('EMBED_INVALID_RESPONSE', 'body is not an object with a data array');
  }
  const data: unknown[] = json['data'];
  if (data.length !== ctx.inputCount) {
    return fail('EMBED_INVALID_RESPONSE', `expected ${ctx.inputCount} items, received ${data.length}`);
  }

  const ordered = new Array<Float32Array | undefined>(ctx.inputCount).fill(undefined);
  for (const item of data) {
    if (!isRecord(item)) return fail('EMBED_INVALID_RESPONSE', 'data item is not an object');
    const index = item['index'];
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= ctx.inputCount) {
      return fail('EMBED_INVALID_RESPONSE', 'data item index is missing or out of range');
    }
    if (ordered[index] !== undefined) return fail('EMBED_INVALID_RESPONSE', 'data item index is duplicated');
    const embedding = item['embedding'];
    if (!Array.isArray(embedding)) return fail('EMBED_INVALID_RESPONSE', 'embedding is not an array');
    const values: unknown[] = embedding;
    if (values.length !== ctx.dimension) {
      return fail('EMBED_DIMENSION_MISMATCH', `expected dimension ${ctx.dimension}, received ${values.length}`);
    }
    const vector = new Float32Array(ctx.dimension);
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fail('EMBED_INVALID_RESPONSE', 'embedding contains a non-finite or non-numeric value');
      }
      vector[i] = value;
    }
    ordered[index] = vector;
  }

  const result: Float32Array[] = [];
  for (const vector of ordered) {
    if (vector === undefined) return fail('EMBED_INVALID_RESPONSE', 'data indexes do not cover the batch');
    result.push(vector);
  }
  return result;
}
