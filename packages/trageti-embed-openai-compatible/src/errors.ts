/**
 * Stable error codes. Never rename or repurpose a code; add a new one instead.
 */
export type OpenAICompatibleEmbeddingErrorCode =
  | 'EMBED_INVALID_OPTIONS'
  | 'EMBED_INVALID_INPUT'
  | 'EMBED_HOST_NOT_ALLOWED'
  | 'EMBED_HTTP_ERROR'
  | 'EMBED_REDIRECT_REFUSED'
  | 'EMBED_NETWORK_ERROR'
  | 'EMBED_TIMEOUT'
  | 'EMBED_ABORTED'
  | 'EMBED_INVALID_RESPONSE'
  | 'EMBED_DIMENSION_MISMATCH';

/** Metadata attached to an error. Counts and identifiers only, never content. */
export interface OpenAICompatibleEmbeddingErrorDetails {
  /** HTTP status, when the failure relates to a response. */
  status?: number;
  /** Zero-based index of the batch that failed. */
  batchIndex?: number;
  /** Total number of batches in the call. */
  batchCount?: number;
  /** Number of texts in the failing batch. */
  inputCount?: number;
  /** Number of HTTP attempts made for the failing batch. */
  attempts?: number;
}

/**
 * The only error type this adapter throws from `embed()`. The message is built
 * from the code and numeric details only. It never contains request text,
 * response bodies or vectors, or credentials, and no `cause` is attached.
 */
export class OpenAICompatibleEmbeddingError extends Error {
  readonly code: OpenAICompatibleEmbeddingErrorCode;
  readonly status: number | undefined;
  readonly batchIndex: number | undefined;
  readonly batchCount: number | undefined;
  readonly inputCount: number | undefined;
  readonly attempts: number | undefined;

  constructor(
    code: OpenAICompatibleEmbeddingErrorCode,
    message: string,
    details: OpenAICompatibleEmbeddingErrorDetails = {},
  ) {
    super(message);
    this.name = 'OpenAICompatibleEmbeddingError';
    this.code = code;
    this.status = details.status;
    this.batchIndex = details.batchIndex;
    this.batchCount = details.batchCount;
    this.inputCount = details.inputCount;
    this.attempts = details.attempts;
  }

  /** Returns a copy of this error with the attempt count recorded. */
  withAttempts(attempts: number): OpenAICompatibleEmbeddingError {
    return new OpenAICompatibleEmbeddingError(this.code, this.message, {
      ...(this.status !== undefined && { status: this.status }),
      ...(this.batchIndex !== undefined && { batchIndex: this.batchIndex }),
      ...(this.batchCount !== undefined && { batchCount: this.batchCount }),
      ...(this.inputCount !== undefined && { inputCount: this.inputCount }),
      attempts,
    });
  }
}
