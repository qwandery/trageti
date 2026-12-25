# trageti-embed-openai-compatible

An `EmbeddingProvider` for [trageti](https://github.com/qwandery/trageti) that talks to any server exposing the
OpenAI-style `POST /v1/embeddings` endpoint: llama.cpp (`llama-server --embedding`), vLLM, Ollama, LM Studio and
similar. Zero runtime dependencies; it uses the global `fetch` (Node 22+).

It is designed for local, privacy-sensitive use. It refuses to send text to any non-loopback host unless you list
that host explicitly, and its errors never contain your text, the vectors, the response body or your API key.

Status: alpha. The package does not import `trageti` at runtime; it declares its own minimal
structural types and satisfies the `EmbeddingProvider` interface structurally.

## Install

```sh
npm install trageti-embed-openai-compatible
```

`trageti` is an optional peer dependency (`>=0.4.2-alpha.0`).

## Usage

```ts
import { TragetiStore } from 'trageti';
import { OpenAICompatibleEmbeddingProvider } from 'trageti-embed-openai-compatible';

const embeddingProvider = new OpenAICompatibleEmbeddingProvider({
  baseUrl: 'http://127.0.0.1:8081',
  model: 'nomic-embed-text-v1.5',
  dimension: 768,
  prefixes: { query: 'search_query: ', assertion: 'search_document: ' },
});

const store = await TragetiStore.create({
  database: 'app.db',
  namespace: 'my-namespace',
  embeddingDimension: 768, // must equal the provider's `dimension`
  embeddingProvider,
});
```

The store then derives embeddings through the provider when it indexes assertions and when a retrieval supplies
`queryText` without a `queryEmbedding`.

### Local llama.cpp example

```sh
llama-server -m nomic-embed-text-v1.5.Q8_0.gguf --embedding --port 8081 --host 127.0.0.1
```

```ts
new OpenAICompatibleEmbeddingProvider({
  baseUrl: 'http://127.0.0.1:8081',
  model: 'nomic-embed-text-v1.5', // llama-server accepts any string
  dimension: 768, // must equal the model's output size
});
```

Bind `llama-server` to `127.0.0.1` so nothing else on the network can reach it either.

## Options

| Option         | Type                                     | Default                       | Description                                                                                                      |
| -------------- | ---------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `baseUrl`      | `string`                                 | required                      | Server root, for example `http://127.0.0.1:8080`. `/v1/embeddings` is appended. A path prefix is kept.           |
| `model`        | `string`                                 | required                      | Sent as the request `model` field.                                                                               |
| `dimension`    | `number`                                 | required                      | Expected vector length. Every returned vector must match it exactly.                                             |
| `name`         | `string`                                 | `openai-compatible:<model>`   | Value of the provider's `name` property.                                                                         |
| `apiKey`       | `string`                                 | none                          | Sent as `Authorization: Bearer <apiKey>` only when supplied. Must be a non-empty single line.                    |
| `allowedHosts` | `readonly string[]`                      | `[]`                          | Non-loopback hosts that may receive text. Exact, case-insensitive match on the URL host (`name`) or `name:port`. |
| `maxBatchSize` | `number`                                 | `64`                          | Maximum texts per HTTP request. Larger inputs are split and the results concatenated in input order.             |
| `prefixes`     | `{ query?: string; assertion?: string }` | none                          | Text prepended to every input depending on the `purpose` of the `embed` call (see below).                        |
| `timeoutMs`    | `number`                                 | `30000`                       | Timeout for each HTTP request, including reading the body.                                                       |
| `maxRetries`   | `number`                                 | `2`                           | Retries after the first attempt. `0` disables retries.                                                           |
| `backoffMs`    | `(retry: number) => number`              | jittered exponential, max 2 s | Delay before retry number `retry` (1-based). Inject `() => 0` in tests.                                          |
| `fetch`        | `typeof fetch`                           | global `fetch`                | Override for tests. The default path is tested against a real in-process HTTP server.                            |

### Prefixes

`embed(texts, { purpose })` selects the prefix:

- `purpose: 'query'` uses `prefixes.query`.
- `purpose: 'assertion'` and `purpose: 'reindex'` use `prefixes.assertion` (re-indexing embeds stored assertions).
- No `purpose`, or no configured prefix for it: the text is sent unchanged.

Some embedding models (for example the nomic and e5 families) require different prefixes for queries and documents.

## Behaviour

- Request body: `{ "model": ..., "input": [...], "encoding_format": "float" }`.
- Results are placed by the response `index` field, not by array position.
- Retries happen only for network errors and HTTP 408, 429, 500, 502, 503 and 504. Timeouts are not retried. A
  caller abort is never retried and also cancels a pending backoff wait.
- Redirects are never followed (`redirect: 'manual'`); a 3xx answer is an `EMBED_REDIRECT_REFUSED` error, so text
  cannot be forwarded to another host.
- The adapter writes nothing to the console or any logger.

## Security

- **Loopback by default.** The constructor throws `EMBED_HOST_NOT_ALLOWED` unless the host is `localhost`, in
  `127.0.0.0/8`, or `::1`. To use a LAN or remote server, list its host in `allowedHosts`; no wildcards or
  patterns. Allow-listing a host is your statement that sending text there is acceptable.
- Only `http:` and `https:` are accepted. URLs with embedded credentials (`user:pass@host`) are rejected; use
  `apiKey`. Plain `http:` to a non-loopback host sends text and the key unencrypted, so prefer `https:` there.
- **No content in errors.** Every failure is an `OpenAICompatibleEmbeddingError` whose message is built from the
  code and numbers only. It carries `code`, and where relevant `status`, `batchIndex`, `batchCount`, `inputCount`
  and `attempts`. It never includes request text, response bodies, vectors or the API key, and has no `cause`.

## Errors

All errors thrown by `embed()` (and by the constructor) are `OpenAICompatibleEmbeddingError`.

| `code`                     | Meaning                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `EMBED_INVALID_OPTIONS`    | A constructor option is invalid.                                                            |
| `EMBED_INVALID_INPUT`      | An input to `embed` is not a string.                                                        |
| `EMBED_HOST_NOT_ALLOWED`   | Scheme, credentials or host refused by the allow-list rules.                                |
| `EMBED_HTTP_ERROR`         | Non-2xx response (`status` set). Retried only for 408, 429 and 5xx as listed above.         |
| `EMBED_REDIRECT_REFUSED`   | The server answered with a 3xx redirect.                                                    |
| `EMBED_NETWORK_ERROR`      | Connection-level failure. Retried.                                                          |
| `EMBED_TIMEOUT`            | `timeoutMs` elapsed for a request.                                                          |
| `EMBED_ABORTED`            | The caller's `AbortSignal` fired.                                                           |
| `EMBED_INVALID_RESPONSE`   | Not JSON, wrong item count, bad or duplicate `index`, or a non-finite or non-numeric value. |
| `EMBED_DIMENSION_MISMATCH` | A vector's length differs from `dimension`.                                                 |

## Licence

MIT
