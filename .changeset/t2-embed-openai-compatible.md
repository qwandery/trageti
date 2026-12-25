---
'trageti-embed-openai-compatible': minor
---

First release of `trageti-embed-openai-compatible`: an `EmbeddingProvider` for any server that exposes `POST /v1/embeddings` in the OpenAI wire format, such as llama.cpp `llama-server --embedding`.

- Loopback hosts only, unless a host is listed in `allowedHosts`. Redirects are never followed.
- Batching, per-purpose text prefixes, `AbortSignal`, per-request timeout and bounded retries.
- Responses are validated for count, index, dimension and finite values.
- Errors never contain request text, vectors, response bodies or the API key.
- Zero runtime dependencies.
