# trageti

Temporally-aware retrieval-augmented generation over SQLite.

> **Pre-release.** trageti has not reached 1.0. The API and the on-disk format can still change between pre-release versions. npm's `latest` tag currently points at an alpha only because no stable version exists yet; install a specific version or the `alpha` tag, and pin it.

Package `0.4.2-alpha.0` is the alpha release for the revised v0.4.1 review remediation line.

`trageti` stores, indexes, and retrieves _episodic assertions_ — discrete, typed claims with explicit validity windows — with retrieval that respects temporal position as a first-class constraint alongside semantic similarity and full-text matching.

## Features

- **Temporal validity windows** — every assertion carries `validFrom` / `validUntil` positions; retrieval only returns claims that were current at the requested anchor
- **Hybrid retrieval** — semantic (cosine via sqlite-vec) + BM25 full-text + recency, combined by a pluggable scorer
- **Vectorless mode** — register a namespace with no embedding dimension and run BM25-only retrieval without installing `sqlite-vec`
- **Supersession chains** — replace a claim by writing its successor; history is preserved and queryable
- **Graph traversal** — follow typed links between assertions with depth limits and temporal filtering
- **Namespace-scoped storage** — namespace-aware core tables plus separate embedding tables per vector namespace; explicit cross-namespace links are permitted
- **Schema extensions** — add custom columns or tables while keeping migration safety
- **Pluggable everything** — swap out the scorer, formatter, graph adapter, validator, logger, metrics, or middleware

![Infographic explaining why temporally-aware RAG needs Trageti](_docs/20260602-Infographic-Why-Would-I-Need-Trageti_watermark.jpg)

## Installation

```bash
npm install trageti better-sqlite3
npm install sqlite-vec        # optional — only needed for vector retrieval
```

`sqlite-vec` is an **optional** peer dependency. Install it for hybrid or
vector retrieval; skip it entirely if you only need BM25-only (vectorless)
retrieval.

**Platform notes for sqlite-vec:**

- Node.js >= 22 required
- Pre-built binaries ship for Linux x64, macOS (arm64 + x64), and Windows x64
- For other platforms, see the [sqlite-vec documentation](https://alexgarcia.xyz/sqlite-vec)

## Quick start

This runs as it is: a local database file, keyword retrieval, no embedding model. It records a fact, replaces it with a newer one, and asks what was true at two points in time.

```typescript
import { TragetiStore, selfCitation } from 'trageti';

const ns = 'notes';
const store = await TragetiStore.create({
  database: 'quickstart.db',
  namespace: ns,
  prepare: { loadSqliteVec: false },
});
await store.writeEpisode({ id: 'ep-1', namespace: ns, position: 1, occurredAt: '', type: 'note', content: 'Plans.' });

const fact = (id: string, content: string, validFrom: number, supersedesId?: string) => ({
  ...{ id, namespace: ns, type: 'fact', content, validFrom, confidence: 0.9, sourceEpisodeId: 'ep-1' },
  ...(supersedesId && { supersedesId }),
  citations: [selfCitation({ assertionId: id, episodeId: 'ep-1', content })],
});
await store.writeAssertion(fact('a-1', 'The launch is planned for March.', 1));
await store.writeAssertion(fact('a-2', 'The launch has moved to May.', 5, 'a-1'));

const asOf = (temporalAnchor: number) => store.retrieve({ namespace: ns, queryText: 'launch', temporalAnchor });
console.log((await asOf(2)).results[0]?.content); // The launch is planned for March.
console.log((await asOf(9)).results[0]?.content); // The launch has moved to May.

await store.close();
```

The sections below add vector search, citations to source documents, and the rest of the API.

## Quick start — hybrid retrieval

```typescript
import { TragetiStore } from 'trageti';

// create() opens the database, applies the v0.3 default pragmas
// (WAL, busy_timeout, temp_store), loads sqlite-vec, and runs init().
const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'my-namespace',
  embeddingDimension: 1536,
});

// Write an episode (provenance anchor).
await store.writeEpisode({
  id: 'ep-1',
  namespace: 'my-namespace',
  position: 1,
  occurredAt: new Date().toISOString(),
  type: 'document',
  content: 'Source document excerpt...',
});

// Write an assertion derived from the episode. Every assertion must carry
// at least one citation. Nullable fields (validUntil, supersedesId,
// entityId, entityType) may be omitted — they default to null.
await store.writeAssertion({
  id: 'a-1',
  namespace: 'my-namespace',
  type: 'fact',
  content: 'The system uses SQLite for storage.',
  validFrom: 1,
  confidence: 0.95,
  sourceEpisodeId: 'ep-1',
  citations: [
    {
      id: 'cit-1',
      episodeId: 'ep-1',
      sourceRef: 'chunk:1',
      excerpt: 'Source document excerpt mentioning SQLite for storage...',
    },
  ],
});

// Index with your embedding model.
const embedding = await myEmbeddingModel.embed('The system uses SQLite for storage.');
await store.indexAssertion('a-1', embedding);

// Retrieve — returns a { results, meta } envelope. Only assertions valid
// at temporalAnchor are returned.
const { results, meta } = await store.retrieve({
  namespace: 'my-namespace',
  queryEmbedding: embedding,
  queryText: 'storage solution',
  temporalAnchor: 1,
  limit: 10, // optional — defaults to 10
});
console.log(results.length, 'results via', meta.retrievalStrategy);

// Close when done. Because create() opened the database, close() closes it.
await store.close();
```

## Quick start — BM25-only (vectorless, no sqlite-vec)

Omit `embeddingDimension` to register a vectorless namespace. It needs no
`sqlite-vec` install and supports BM25-only retrieval.

```typescript
import { TragetiStore } from 'trageti';

const store = await TragetiStore.create({
  database: 'logs.db',
  namespace: 'logs',
  prepare: { loadSqliteVec: false }, // sqlite-vec not needed
});

await store.writeEpisode({
  /* ... */
});
await store.writeAssertion({
  /* ... */
});

const { results } = await store.retrieve({
  namespace: 'logs',
  queryText: 'connection timeout',
  temporalAnchor: 100,
  retrievalStrategy: 'bm25',
});

await store.close();
```

A vectorless namespace can be upgraded to vector-configured later with
`store.upgradeNamespaceToVector(namespace, { embeddingDimension })`.

## Lifecycle and the database handle

`TragetiStore.create()` is the recommended entry point. Ownership of the
database handle determines what `close()` does:

- `create({ database: 'file.db' })` — trageti opens the handle; `close()`
  closes it.
- `create({ database: existingDb })` — the caller owns the handle; `close()`
  leaves it open. Pass `closeDatabaseOnStoreClose: true` to delegate closing.
  trageti does not change the connection's journal mode, busy timeout or temp
  store, and does not load `sqlite-vec` into it. Configure those yourself, or
  pass `prepare: { ... }` to have trageti apply them. The connection verifier
  still turns on foreign-key enforcement, which trageti requires.

The low-level path remains available for callers that already manage a
`Database`:

```typescript
import Database from 'better-sqlite3';
import { TragetiStore, prepareDatabase } from 'trageti';

const db = prepareDatabase('my-store.db'); // applies pragmas, loads sqlite-vec
const store = new TragetiStore(db, { namespace: 'ns', embeddingDimension: 1536 });
await store.init();
```

The default connection verifier **enforces foreign keys**: it sets
`PRAGMA foreign_keys = ON`, re-checks it, and throws
`ConnectionVerificationError` if enforcement cannot be enabled.

### Encrypted databases

trageti does not encrypt anything and never handles keys. To use an encrypted
database (for example SQLCipher), the host opens the connection, applies the
key, and passes the open handle to trageti.

- Set `requireHostHandle: true` on `TragetiStore.create()` in such a host. A
  string path is then rejected with a `ValidationError` before any file is
  opened, so a path passed by mistake can never create an unencrypted database
  file. trageti does not check that the handle is keyed.
- `prepareDatabase({ pragmas })` rejects `key`, `rekey`, `hexkey`, `textkey`
  and every `cipher*` pragma. Key material must not pass through trageti. The
  error message never contains the value.

## Core concepts

### Episodes

An `Episode` is a provenance anchor — a timestamped record that a piece of information was observed at a given `position` in the timeline. All assertions reference a source episode.

### Assertions

An `Assertion` is a discrete claim. Key fields:

- `validFrom` — the position at which this claim became current
- `validUntil` — the position at which it was superseded (null = still current)
- `confidence` — 0–1 reliability weight
- `entityId` / `entityType` — optional entity tagging for grouped queries

### Choosing IDs

Episode, assertion, link and citation IDs are **database-global**, not scoped
to a namespace. Two namespaces in the same database cannot both contain an
assertion with ID `a-1`: the second write fails with a `ValidationError`.

- Use globally unique IDs such as UUIDs, or prefix every ID with its namespace
  (`${namespace}:${localId}`).
- In a multi-tenant database, never derive IDs from tenant-controlled values
  alone. An ID collision reveals that the ID exists in another namespace, and
  a guessed ID can be used as a link endpoint. Generate IDs server-side.

```typescript
import { randomUUID } from 'node:crypto';

const assertionId = randomUUID(); // unique across every namespace
const prefixedId = `${namespace}:${localId}`; // alternative: namespace prefix
```

To enforce the prefix convention, set `validation: { idPolicy:
'namespace-prefix' }` on the store. Every episode, assertion, link and
citation ID written must then start with `<namespace>:`; anything else fails
with a `ValidationError`. The policy applies to writes only, and the default
is `'none'`.

### Positions

`position` is a monotonically increasing numeric value (float). All temporal operations work relative to a `temporalAnchor` that you supply at query time. A position could represent document sequence number, timestamp, turn number, version, or any other ordinal.

### Supersession

When a claim changes, write the successor assertion with `supersedesId`
pointing at the prior one. The library **atomically** closes the
predecessor's `validUntil` in the same transaction — a single call:

```typescript
await store.writeAssertion({
  id: 'a-2',
  namespace: 'my-namespace',
  type: 'fact',
  content: 'The system now uses Postgres for storage.',
  validFrom: 5,
  supersedesId: 'a-1', // atomically sets a-1.validUntil = 5
  sourceEpisodeId: 'ep-5',
  confidence: 0.95,
  citations: [{ id: 'cit-2', episodeId: 'ep-5', sourceRef: 'chunk:9', excerpt: '...' }],
});
```

Queries at `validAt < 5` still see `a-1`; queries at `validAt >= 5` do not.

For the rare no-replacement case (a data correction where the predecessor is
simply wrong and nothing supersedes it), use the escape hatch
`store.advanced.closeAssertion(assertionId, { validUntil })`.

## Retrieval

```typescript
const { results, meta } = await store.retrieve({
  namespace: 'my-namespace',
  queryEmbedding: embedding, // optional
  queryText: 'storage solution', // optional — enables BM25 scoring
  queryTextMode: 'phrase', // default — escapes FTS5 operators
  retrievalStrategy: 'hybrid', // default — 'hybrid' | 'vector' | 'bm25'
  temporalAnchor: 10,
  limit: 20,
  minConfidence: 0.7, // optional filter
  entityTypes: ['concept'], // optional filter
  expandLinks: true, // attach graph neighbours
  maxDepth: 2,
  mode: 'snapshot', // or 'trajectory' — see below
});
```

`retrieve()` returns a `RetrievalResult` envelope:

- `results` — the ranked `RetrievedAssertion[]`, ordered by non-increasing
  `score`. Each result carries:
  - `score` — the value that determined its position: the reranker score when
    a reranker scored it, otherwise the first-stage score.
  - `scores` — the breakdown `{ firstStage, rerank? }`. `firstStage` is always
    present. `rerank` is present only when a reranker scored the result.
  - `scoreComponents` — the raw scorer inputs (`semanticDistance`,
    `bm25Score`, `position`).
- `meta` — `{ namespace, temporalAnchor, limit, candidateCount, matchedCount,
retrievalStrategy, vectorApplied, bm25Applied, queryTextMode, tookMs,
warnings }`. `matchedCount` is the number of assertions that match the
  namespace, filter and temporal predicates before ranking. `candidateCount`
  is the number considered for scoring.

### Retrieval strategies

- `hybrid` (default) — use vector and BM25 signals when available.
- `vector` — semantic only; requires either `queryEmbedding` or `queryText` plus a configured `EmbeddingProvider`.
- `bm25` — keyword only; requires `queryText`; never needs `sqlite-vec`.

In `hybrid` mode, vector and BM25 each contribute temporal candidates when
available, then scores are fused. This means a strong keyword hit is not
discarded merely because it was absent from the vector top-k.

For second-stage precision ranking, pass an opt-in `reranker` at store or query
level. Rerankers run over the fused top candidates before final truncation and
must return one finite score per candidate. A query-level `reranker: null`
disables the store-level reranker for that call.

With a reranker, each result's `score` is its reranker score and
`scores.firstStage` keeps the first-stage score. Reranker ties are broken by
the same deterministic order as the first stage (`validFrom` descending,
`createdAt` ascending, `id` ascending). `rerankCandidateLimit` sets how many
fused candidates the reranker sees (default `limit * 3`). It must be a positive
integer not less than `limit`, so that every returned result has been
reranked; otherwise retrieval throws
`RETRIEVAL_INVALID_RERANK_CANDIDATE_LIMIT`.

### Ranking, recency and the candidate pool

Each branch (vector and keyword) fetches `limit * 3` candidates by relevance, and the scorer orders them.

The default scorer, `RRFScorer`, computes relevance by reciprocal rank fusion over the vector and keyword lists, and then applies recency as a boost: `relevance * (1 + recencyBoost * recency)`. Recency is a value between 0 and 1 taken from the assertion's position within the namespace, and `recencyBoost` defaults to 0.25, so the most recent assertion's relevance is raised by 25%. Two properties follow:

- **Results do not depend on the pool size.** A candidate's score is the same whichever other candidates were fetched, so a larger `candidatePoolSize` costs time and changes nothing once the pool covers the answer.
- **Recency reorders relevant assertions; it does not promote irrelevant ones.**

```typescript
import { RRFScorer, TragetiStore } from 'trageti';

const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'my-namespace',
  embeddingDimension: 384,
  // Optional: these are the defaults.
  scorer: new RRFScorer({ recencyMode: 'position-boost', recencyBoost: 0.25 }),
});
```

Other `recencyMode` values:

- `'anchor-boost'`: the same, with recency measured by closeness to the query's temporal anchor.
- `'position-rank'` and `'anchor-distance'`: recency is a third ranked list fused with the same weight as relevance. `'position-rank'` was the default before 1.0. A candidate's recency rank depends on which other candidates were fetched, so results change with the pool size, and a large pool lets recent but weakly relevant assertions displace relevant ones. Use these only with a small pool.

`candidatePoolSize` sets how many candidates each branch fetches (an integer from `limit` up to 10000; otherwise retrieval throws `RETRIEVAL_INVALID_CANDIDATE_POOL_SIZE`). `bench/README.md` has measurements for both kinds of mode and shows how to run them on your own data.

### Vector search performance

New namespaces search vectors with sqlite-vec's nearest-neighbour query. A
namespace created by a version before this one computes the distance to every
assertion instead, which is several times slower on large namespaces. Results
are identical either way. To move an existing namespace to the faster search,
run `reindexNamespace(namespace)` with the default staging-swap strategy.

A reranker usually calls a model, so bound it:

- `rerankTimeoutMs` (store or query level) sets a deadline. The reranker
  receives an `AbortSignal` that aborts at the deadline or when the caller's
  `signal` aborts. A reranker that ignores the signal is still abandoned at
  the deadline, and its late result is discarded. A timeout throws
  `RERANKER_TIMEOUT`.
- `rerankFailureMode: 'throw' | 'fallback'` (default `'throw'`) chooses what a
  reranker failure does. With `'fallback'`, a thrown error, a timeout or an
  invalid score list returns the first-stage order instead, adds a
  `TRGT_RERANKER_FALLBACK` warning to `meta.warnings` and logs it. A
  cancellation by the caller always rejects.
- `meta.rerankApplied` reports whether a reranker scored the returned results.

### Query text modes

- `phrase` (default) — user input is wrapped as a literal FTS5 phrase;
  operators like `AND` / `OR` / `NEAR` are treated as text. Safe for
  untrusted input.
- `fts5` — raw FTS5 syntax; operators are interpreted. Use only with
  trusted, well-formed queries.

### Trajectory mode

`mode: 'trajectory'` adds the supersession history of each result:

```typescript
const { results } = await store.retrieve({
  namespace: 'my-namespace',
  queryEmbedding: embedding,
  temporalAnchor: 10,
  mode: 'trajectory',
});

for (const r of results) {
  // r.supersessionChain is always present in trajectory mode — the prior
  // versions of r in chronological order (oldest first), each with its own
  // citations. Empty array means no predecessors. Absent in snapshot mode.
  console.log(r.supersessionChain?.map((a) => a.id));
}
```

Trajectory mode follows `supersedes_id` chains only — it does **not**
traverse links. For accumulation/layering relationships use
`expandLinks: true` together with `getEntityHistory()`.

Quick reference for the four "history-shaped" calls:

- `mode: 'trajectory'` — replacement history of _retrieved_ results.
- `expandLinks: true` — assertions related to a result via links.
- `getEntityHistory(ns, entityId)` — every assertion ever written for an entity.
- `getEntityTrajectory(ns, entityId)` — supersession chain(s) for an entity.

### Choosing supersession vs links

When new information arrives about an entity, decide first whether it
_replaces_ an earlier assertion or _layers on top of_ it:

- **Replacement** — a status flips, a goal is met, an arrangement ends.
  Write the successor with `supersedesId: <prior>`. The predecessor is
  atomically closed and drops out of snapshot retrieval.
- **Accumulation** — a theme deepens, a contradictory belief coexists, a new
  measurement extends a series. Write the new assertion with no
  `supersedesId`. Both remain valid. Connect them with `writeLink({
linkType: 'deepens' | 'qualifies' | 'contextualizes' | 'contradicts' |
'measures' })`.

Setting `supersedesId` is a strong replacement signal — when in doubt, prefer
`writeLink` and keep both assertions valid.

## Citations

Every assertion must carry at least one citation. Citations are the source
references that make retrieval results traceable.

```typescript
await store.writeAssertion({
  id: 'a-1',
  // ...other fields...
  citations: [
    {
      id: 'cit-1',
      episodeId: 'ep-1',
      sourceRef: 'chunk:3', // caller-defined; opaque to library
      excerpt: 'verbatim source text', // strongly recommended; null permitted
      excerptStart: '0:08:14', // optional positional anchors
      excerptEnd: '0:08:51',
      metadata: { confidence: 0.95 }, // optional caller data
    },
  ],
});
```

For basic single-assertion ingest, `selfCitation()` builds a minimal citation
while preserving mandatory citations:

```typescript
import { selfCitation } from 'trageti';

await store.writeAssertion({
  id: 'a-1',
  // ...other fields...
  citations: [selfCitation({ assertionId: 'a-1', episodeId: 'ep-1', content: 'verbatim source text' })],
});
```

If you discover a citation after the assertion has been written, add it via
`await store.writeCitation({ ... })`. Citations are populated on every read
path (`getAssertions`, `retrieve`, `getEntityHistory`, etc.).

`null` excerpts are permitted but emit a `TRGT_CITATION_EXCERPT_MISSING`
warning at write time. Construct `DefaultAssertionValidator` with
`{ requireCitationExcerpt: true }` to promote that to a hard validation
error instead.

## Embedding providers

An `EmbeddingProvider` lets the store derive embeddings from text (for
indexing and for provider-derived query embeddings):

```typescript
interface EmbeddingProvider {
  readonly name: string;
  readonly dimension: number;
  embed(texts: readonly string[], options?: EmbedOptions): Promise<Float32Array[]>;
}
```

Core ships two providers:

- `MockEmbeddingProvider` — deterministic hashed embeddings for tests and
  quickstarts only (not suitable for real semantic retrieval).
- `RawVectorProvider` — for callers that already have embeddings on hand.

```typescript
import { MockEmbeddingProvider } from 'trageti';

const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'ns',
  embeddingDimension: 384,
  embeddingProvider: new MockEmbeddingProvider({ dimension: 384 }),
});
```

For real embeddings from a local model server, use the companion package
[`trageti-embed-openai-compatible`](packages/trageti-embed-openai-compatible/README.md).
It implements `EmbeddingProvider` against any server that exposes
`POST /v1/embeddings` in the OpenAI wire format, such as llama.cpp
`llama-server --embedding`. It accepts loopback hosts only unless a host is
explicitly allow-listed, and its errors never contain text, vectors or
credentials. The core package itself performs no network I/O.

## Context assembly

`assembleContext` runs `retrieve` and formats the results for a prompt:

```typescript
const ctx = await store.assembleContext({
  namespace: 'my-namespace',
  queryEmbedding: embedding,
  temporalAnchor: 10,
  tokenBudget: 4000,
  formatter: new JsonFormatter(), // or ProseFormatter / StructuredFormatter
});
// ctx.text     — formatted string ready for prompt injection
// ctx.truncated — true if token budget was exceeded
// ctx.coverage  — { totalAssertions, fetchedAssertions, includedAssertions, positionRange }
```

`coverage.totalAssertions` is the count matching the retrieval filters before
ranking/truncation. `coverage.fetchedAssertions` is the retrieval page assembled
for the formatter, and `coverage.includedAssertions` is what fit in
`tokenBudget`.

By default `assembleContext()` keeps a 100-result floor and expands the fetch
limit from `tokenBudget` using a 64-token-per-assertion estimate, capped at 1000. Override with `retrievalLimit`, tune with `retrievalExpansion`, or pass
`retrievalLimit: false` / `null` to use the 100-row floor without expansion.

`tokenBudget` is an estimate, not a model-guaranteed tokenizer count. Built-in
formatters default to a character heuristic; leave headroom before sending the
assembled text to a model API. For model-specific counting, pass
`tokenCounter` to `assembleContext()` or construct a formatter with
`new ProseFormatter({ tokenCounter })`.

### Formatters

| Class                 | Output                                                   |
| --------------------- | -------------------------------------------------------- |
| `ProseFormatter`      | Narrative text, one paragraph per assertion + provenance |
| `StructuredFormatter` | Grouped by entityType then position                      |
| `JsonFormatter`       | JSON array of assertion objects                          |

## Graph traversal

```typescript
// Find assertions connected to a-1 within 2 hops
const connected = await store.getConnected({
  namespace: 'my-namespace',
  fromAssertionId: 'a-1',
  maxDepth: 2,
  linkTypes: ['related', 'sequential'], // optional filter
  temporalAnchor: 10,
});

// Find shortest path between two assertions
const path = await store.findPath({
  namespace: 'my-namespace',
  fromAssertionId: 'a-1',
  toAssertionId: 'a-5',
  maxDepth: 5,
  temporalAnchor: 10,
});
```

Links carry their own `validFrom` / `validUntil` — expired links are automatically excluded.

A link cannot be valid before both of its endpoints exist. `writeLink()` and
links inside `writeEpisodeBundle()` reject a link whose `validFrom` is earlier
than the later of its two endpoints' `validFrom`. The `ValidationError`
message names both endpoint values; set the link's `validFrom` to the later
one. Links stored by earlier versions are never rewritten.

Traversal checks the assertions at both ends of every hop, including the
origin. An assertion that is not yet valid at `temporalAnchor` is never
traversed from or into. An expired assertion is excluded too, unless
`includeSuperseded: true` is set, which relaxes expiry only. A custom
`GraphQueryAdapter` must apply the same rule.
Cross-namespace links are permitted when explicitly written; the store logs
`TRGT_CROSS_NAMESPACE_LINK`, validates that both endpoints exist, and traversal
can cross into the linked namespace. After a hop into another namespace, the
default adapter continues traversal using that destination assertion's
namespace.

`maxDepth` is optional: it defaults to `3` for `getConnected` and `5` for `findPath`. `getConnected` returns its neighborhood in a deterministic order (traversal depth, then link `createdAt`, then `id`), so repeated calls are reproducible.

The default `CTEGraphAdapter` uses recursive SQLite CTEs and visited-path JSON
arrays. This is appropriate for small and moderate graph fanout. For dense,
high-depth, or graph-heavy workloads, provide a custom `GraphQueryAdapter` and
preserve Trageti's temporal validity and namespace traversal rules.

## Temporal snapshots

Get all assertions valid at a specific past position:

```typescript
const snapshot = await store.getTemporalSnapshot({
  namespace: 'my-namespace',
  atPosition: 5,
  assertionTypes: ['fact', 'update'], // optional
  entityTypes: ['concept'], // optional
});
```

By default `getTemporalSnapshot` returns the single version of each assertion valid _at_ `atPosition`. Pass `includeSuperseded: true` to also get versions that were already closed by `atPosition` (every assertion with `validFrom <= atPosition`).

## Logging and metrics

Pass a `Logger` to capture structured records, and a `Metrics` sink for
counters/observations:

```typescript
const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'ns',
  embeddingDimension: 1536,
  logger: {
    debug: () => {},
    info: (code, fields) => myObservability.info(code, fields),
    warn: (code, fields) => myObservability.warn(code, fields),
    error: (code, fields) => myObservability.error(code, fields),
  },
});
```

The default logger (`ConsoleLogger`) writes `warn`/`error` records to stderr.
`NoopLogger` silences the library. `Metrics` has no default implementation —
emission is a guarded no-op when unset.

## Schema extensions

Store construction does not mutate the process-default logger used by
standalone helper classes. Pass `logger` to each store that should emit to a
specific sink.

Add custom columns or tables without breaking migrations:

```typescript
const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'my-namespace',
  embeddingDimension: 1536,
  schemaExtensions: {
    columns: [{ table: 'trageti_assertions', column: 'source_url', definition: 'TEXT' }],
    tables: [
      {
        tableName: 'my_custom_metadata',
        createSQL: `
          CREATE TABLE IF NOT EXISTS my_custom_metadata (
            assertion_id TEXT NOT NULL REFERENCES trageti_assertions(id),
            tag          TEXT
          )
        `,
        referencesNamespace: false,
      },
    ],
  },
});
```

Extension column values appear under the returned object's `extensions` bag for
assertions, episodes, and links. Missing extension columns are represented as
an empty object, so read results always have a stable `extensions` shape.

### Writing and filtering on extension columns

`writeAssertion()` and `writeEpisodeBundle()` accept values for declared
assertion extension columns. They are validated against the declared columns
and written in the same transaction as the assertion:

```typescript
await store.writeAssertion({
  // ...the usual assertion fields
  extensions: { category: 'symptom', priority: 5 },
});
```

`retrieve()`, `explain()` and `assembleContext()` accept `where`, a set of
predicates on declared assertion extension columns:

```typescript
const { results, meta } = await store.retrieve({
  namespace: 'my-namespace',
  queryText: 'sleep',
  temporalAnchor: 10,
  where: {
    category: 'symptom', // equality; null means IS NULL
    source: { in: ['intake', 'session'] }, // membership, at most 500 values
    priority: { gte: 3, lt: 9 }, // numeric range: gt, gte, lt, lte
  },
});
```

Predicates are AND-combined. They are applied together with the temporal
filter, before ranking, in both the vector and the keyword branch. `limit` is
therefore filled from matching assertions, and `meta.matchedCount` counts only
them. A column that is not a declared extension column on `trageti_assertions`
throws `RETRIEVAL_INVALID_FILTER`. Column names come from your declaration and
values are bound parameters, so nothing from the query is interpolated into
SQL. Error messages never contain filter values.

### Gating retrieval on a host table

To retrieve only assertions that a host-owned table marks in some way (for
example, facts a reviewer has approved), declare the table with an
`assertionIdColumn` and filter with `existsIn`:

```typescript
const store = await TragetiStore.create({
  database: db,
  namespace: 'my-namespace',
  schemaExtensions: {
    tables: [
      {
        tableName: 'approvals',
        createSQL: `CREATE TABLE IF NOT EXISTS approvals (
          assertion_id TEXT NOT NULL, ns TEXT NOT NULL, status TEXT NOT NULL,
          PRIMARY KEY (assertion_id, ns))`,
        referencesNamespace: true,
        namespaceColumn: 'ns',
        assertionIdColumn: 'assertion_id',
      },
    ],
  },
});

const { results } = await store.retrieve({
  namespace: 'my-namespace',
  queryText: 'sleep',
  temporalAnchor: 10,
  limit: 20,
  existsIn: [{ table: 'approvals', equals: { status: 'approved' } }],
});
```

The gate is applied before ranking: the 20 results are the best 20 approved
assertions. Filtering in an `after` middleware cannot do this, because it
removes results after `limit` was already applied. When the table declares a
`namespaceColumn`, a row counts only if it is filed under the assertion's own
namespace. The host owns the table's contents; a status change takes effect on
the next retrieval.

Constraints:

- Column names must not shadow library columns or start with `trageti_`.
  SQLite reserved words are allowed, because every identifier is quoted.
- Table names must not use the library table prefix
- Extension tables that reference a namespace must declare `namespaceColumn`,
  validated against `PRAGMA table_info` at `init()` time
- Extensions are applied idempotently on every `init()`
- `ColumnExtension.definition` is validated against a conservative
  `ALTER TABLE ADD COLUMN` subset. Use extension SQL only from trusted code;
  reject user-authored schema fragments before passing them to Trageti.

## Middleware

```typescript
const loggingMiddleware: RetrievalMiddleware = {
  before: (query) => {
    console.log('retrieving at anchor', query.temporalAnchor);
    return query;
  },
  after: (results) => {
    console.log('got', results.length, 'results');
    return results;
  },
};

const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'my-namespace',
  embeddingDimension: 1536,
  middleware: [loggingMiddleware],
});
```

Middleware runs: global `before` (registration order) → per-call `before` →
retrieval core → per-call `after` (reverse) → global `after` (reverse).
`after` hooks transform the `results` array; the `meta` envelope is preserved.

## Custom scorer

Middleware before-hooks run before provider-derived query embeddings are
created, so rewrites to `queryText`, `queryEmbedding`, filters, or strategy are
reflected in retrieval.

```typescript
import type { RetrievalScorer, ScoredCandidate, ScoringContext } from 'trageti';

class MyScorer implements RetrievalScorer {
  scoreBatch(candidates: ScoredCandidate[], ctx: ScoringContext): number[] {
    const min = ctx.namespacePositionRange.min ?? 0;
    const max = ctx.namespacePositionRange.max ?? min;
    const range = max - min || 1;
    return candidates.map((candidate) => (candidate.position - min) / range);
  }
}

const store = await TragetiStore.create({
  database: 'my-store.db',
  namespace: 'my-namespace',
  embeddingDimension: 1536,
  scorer: new MyScorer(),
});
```

`ScoredCandidate.semanticDistance` and `bm25Score` are each `number | null`:
`semanticDistance` is null for a BM25-only candidate, `bm25Score` is null for
a vector-only candidate. `RetrievalScorer` is batch-only in v0.3 rev2: the
pipeline always calls `scoreBatch()` and validates the returned array length.
`RRFScorer` is the default scorer; use `LinearScorer` for the previous
weighted-linear behavior.
Both built-in scorers also support opt-in anchor-distance recency:
`new RRFScorer({ recencyMode: 'anchor-distance' })` and
`new LinearScorer({ recencyMode: 'anchor-distance' })`. Use
`LinearScorer.scoreBatch()` for pipeline-equivalent BM25 scoring; direct
`score()` is retained only for cases that do not need batch normalization.

## Migrations

`trageti` manages its own schema via an internal migration runner. Migrations
are applied automatically on `init()` and are idempotent.

```typescript
const version = await store.getCurrentSchemaVersion();
```

## Reindexing and FTS maintenance

`reindexNamespace` rebuilds a namespace's vector index (for example, when
changing embedding dimensions) using a staging-swap: it builds a fresh index
and atomically swaps it in, so a provider failure leaves the previous index
intact.
While reindexing, Trageti records a database-backed namespace lock. Writes,
indexing, namespace deletion, and vector upgrades for that namespace fail fast
until the lock is released. Locks older than 24 hours are treated as stale and
cleared with a warning; remove fresher rows from `trageti_namespace_locks` only
after confirming no reindex is running.

```typescript
await store.reindexNamespace('my-namespace', {
  newDimension: 3072,
  embeddingProvider: myEmbeddingProvider,
});
```

`rebuildFts` drops and recreates the full-text index — useful to change the
tokenizer or repair the index — preserving the rowid join used for BM25:

```typescript
await store.rebuildFts({ tokenizer: { tokenizer: 'porter', tokenizerArgs: ['unicode61'] } });
```

`getPendingIndexing(namespace)` lists assertions that have no embedding yet.
Vector-only retrieval against a vector-configured namespace whose vec0 table is
missing throws `RETRIEVAL_VECTOR_INDEX_NOT_READY`; hybrid retrieval falls back
to BM25 with `TRGT_RETRIEVE_VECTOR_SKIPPED`.

`writeEpisodeBundle()` applies the same assertion validators and guarded
supersession close behavior as `writeAssertion()`, including rejection of
duplicate `supersedesId` claims.

`prepareDatabase({ pragmas })` and `fts5Tokenizer` are validated before
SQLite interpolation. `trustedCustomTokenizer` permits a custom tokenizer name,
but tokenizer args still must be safe SQL tokens.

## Multiple namespaces

A single database can host multiple namespaces, each with isolated data and
its own embedding table:

```typescript
await store.initNamespace('team-b', { embeddingDimension: 768 });
```

When namespaces separate tenants or data subjects, make the separation
explicit:

- `crossNamespaceLinks: 'reject'` makes `writeLink()` and bundle links fail
  unless the link, its source assertion and its target assertion are all in
  the same namespace. The default, `'warn'`, writes the link and logs
  `TRGT_CROSS_NAMESPACE_LINK`.
- `validation: { idPolicy: 'namespace-prefix' }` keeps IDs from colliding
  across namespaces (see "Choosing IDs").

## Multiple processes

Several processes on one host can write the same database file, provided the
journal mode is WAL (the default `prepareDatabase()` sets it) and the file is
on a local filesystem.

- Every mutating method writes inside an immediate transaction. It takes
  SQLite's write lock before it reads anything, so its checks and its writes
  are atomic with respect to other processes. Readers are never blocked.
- If another connection holds the write lock for longer than the connection's
  `busy_timeout` (default 5000 ms, set through `prepareDatabase`), the call
  fails with `StoreBusyError`, code `STORE_BUSY`. Nothing was written, and the
  call is safe to retry. No untyped `SQLITE_BUSY` escapes a public method.
- A mutation called while your own transaction is open on the same connection
  joins that transaction as a savepoint. It commits or rolls back with yours.
- trageti never holds a write transaction across your code: embedding
  providers and rerankers run outside it.
- `reindexNamespace()` takes a per-namespace operation lock that other
  processes respect: their writes to that namespace fail with
  `NAMESPACE_OPERATION_LOCKED` until it finishes. The lock has a time-based
  heartbeat. If the process holding it dies, the lock is cleared once its
  heartbeat has been silent for the stale threshold. Configure both with
  `operationLocks: { heartbeatMs, staleAfterMs }` (defaults 30 seconds and 15
  minutes; the threshold must be at least five heartbeats) and use the same
  values in every process. A reindex that finds its lock gone stops with
  `REINDEX_LOCK_LOST` before it swaps the index.

Network filesystems and writers on more than one host are not supported:
WAL needs shared memory.

## Erasing a namespace

`deleteNamespace()` removes everything trageti stores for a namespace:
episodes, assertions, citations, links (including links from other namespaces
that point into it), full-text rows, the vector table and operation-lock rows.
With `cascade: true` it also removes the namespace's rows from declared
extension tables: those with `referencesNamespace: true`, and those that
declare an `assertionIdColumn`. It returns counts of what it deleted.

```typescript
const result = await store.deleteNamespace('subject-42', { cascade: true });
// { namespace, deleted: { episodes, assertions, citations, links, extensionRows },
//   physicalCleanupPending: true }

const purge = await store.purgeErasedData(); // outside any transaction
if (!purge.complete) {
  // another connection was using the write-ahead log; retry when it is idle
}
```

Deleting rows is not the same as removing their bytes. `deleteNamespace()`
zeroes the database pages of the rows it deletes, but copies of the content
remain in the full-text index and in the write-ahead log. `purgeErasedData()`
removes those: it merges the full-text index and then checkpoints and
truncates the log. Both steps act on the whole database file, which you may
share with your own tables, so trageti does not run them for you; call the
helper when it suits your application, outside any transaction.

- `purgeErasedData()` returns `complete: false` if the log could not be
  truncated because another connection was reading or writing. Retry later.
  The checkpoint waits up to the connection's `busy_timeout`.
- `purgeErasedData({ vacuum: true })` also rebuilds the database file. Use it
  to scrub content that was deleted without secure deletion, for example by
  your own SQL. It rewrites the whole file and needs free disk space of about
  the database size.
- A held namespace operation lock (for example a running reindex) blocks
  `deleteNamespace()` like any other change.
- Backups and copies of the database taken before the erasure still contain
  the erased data. Their retention is your responsibility.
- The guarantee covers the database file and its log. It does not cover
  storage-level remnants such as filesystem journals, snapshots or SSD wear
  levelling.

## Known limitations

- **Multi-process writes need WAL on a local disk** — see "Multiple processes". Network filesystems and writers on different hosts are not supported.
- **Graph traversal at scale** — the default `CTEGraphAdapter` uses recursive CTEs which can be slow on dense graphs. Implement a custom `GraphQueryAdapter` for large-scale graph workloads.
- **`findPath` finds one path** — it returns the first shortest path found by BFS. It does not enumerate all paths.

## Sponsorship

If `trageti` is useful to your work, you can support ongoing development
through [GitHub Sponsors](https://github.com/sponsors/qwandery).

## License

MIT
