import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleEmbeddingError, OpenAICompatibleEmbeddingProvider } from '../src/index.js';
import type { OpenAICompatibleEmbeddingErrorCode, OpenAICompatibleEmbeddingOptions } from '../src/index.js';
import { echoHandler, jsonResponse, startFakeServer, vectorFor, type FakeServer } from './fake-server.js';

const DIM = 4;
let server: FakeServer;

beforeEach(async () => {
  server = await startFakeServer(echoHandler(DIM));
});
afterEach(async () => {
  await server.close();
});

function make(overrides: Partial<OpenAICompatibleEmbeddingOptions> = {}): OpenAICompatibleEmbeddingProvider {
  return new OpenAICompatibleEmbeddingProvider({
    baseUrl: server.url,
    model: 'test-model',
    dimension: DIM,
    backoffMs: () => 0,
    ...overrides,
  });
}

async function codeOf(promise: Promise<unknown>): Promise<OpenAICompatibleEmbeddingError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(OpenAICompatibleEmbeddingError);
    return error as OpenAICompatibleEmbeddingError;
  }
  throw new Error('expected rejection');
}

async function expectCode(promise: Promise<unknown>, code: OpenAICompatibleEmbeddingErrorCode) {
  const error = await codeOf(promise);
  expect(error.code).toBe(code);
  return error;
}

describe('happy path', () => {
  it('posts the OpenAI wire format and returns Float32Arrays', async () => {
    const provider = make();
    const out = await provider.embed(['alpha', 'be']);
    expect(server.requests).toHaveLength(1);
    const req = server.requests[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/v1/embeddings');
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.body).toEqual({ model: 'test-model', input: ['alpha', 'be'], encoding_format: 'float' });
    expect(out).toHaveLength(2);
    expect(out[0]).toBeInstanceOf(Float32Array);
    expect(Array.from(out[0]!)).toEqual(vectorFor('alpha', DIM));
    expect(Array.from(out[1]!)).toEqual(vectorFor('be', DIM));
  });

  it('exposes name and dimension', () => {
    expect(make().name).toBe('openai-compatible:test-model');
    expect(make({ name: 'custom' }).name).toBe('custom');
    expect(make().dimension).toBe(DIM);
  });

  it('returns [] for empty input without a request', async () => {
    expect(await make().embed([])).toEqual([]);
    expect(server.requests).toHaveLength(0);
  });

  it('keeps a base path and strips a trailing slash', async () => {
    const provider = make({ baseUrl: `${server.url}/proxy/` });
    await provider.embed(['x']);
    expect(server.requests[0]!.url).toBe('/proxy/v1/embeddings');
  });

  it('uses the default fetch and default backoff when not overridden', async () => {
    const provider = new OpenAICompatibleEmbeddingProvider({ baseUrl: server.url, model: 'm', dimension: DIM });
    expect(await provider.embed(['x'])).toHaveLength(1);
  });

  it('uses an injected fetch', async () => {
    const fetchSpy = vi.fn(globalThis.fetch);
    await make({ fetch: fetchSpy }).embed(['x']);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
  });
});

describe('ordering', () => {
  it('orders results by the index field, not array position', async () => {
    server.setHandler((req, res) => {
      const items = req.body.input.map((text, index) => ({ index, embedding: vectorFor(text, DIM) }));
      jsonResponse(res, 200, { data: items.reverse() });
    });
    const out = await make().embed(['a', 'bb', 'ccc']);
    expect(out.map((v) => v[0])).toEqual([1, 2, 3]);
  });
});

describe('batching', () => {
  const texts = (n: number): string[] => Array.from({ length: n }, (_, i) => 'x'.repeat(i + 1));

  it.each([
    [0, 0],
    [1, 1],
    [3, 1],
    [4, 2],
    [6, 2],
    [7, 3],
  ])('maxBatchSize 3 with %i inputs makes %i requests, in order', async (n, requests) => {
    const out = await make({ maxBatchSize: 3 }).embed(texts(n));
    expect(server.requests).toHaveLength(requests);
    expect(out.map((v) => v[0])).toEqual(texts(n).map((t) => t.length));
    for (const req of server.requests) expect(req.body.input.length).toBeLessThanOrEqual(3);
  });

  it('defaults to 64 per request', async () => {
    await make().embed(texts(65));
    expect(server.requests.map((r) => r.body.input.length)).toEqual([64, 1]);
  });

  it('reports the failing batch index and counts', async () => {
    server.setHandler((req, res, call) => (call === 2 ? jsonResponse(res, 400, {}) : echoHandler(DIM)(req, res, call)));
    const error = await expectCode(make({ maxBatchSize: 2 }).embed(texts(5)), 'EMBED_HTTP_ERROR');
    expect(error).toMatchObject({ batchIndex: 1, batchCount: 3, inputCount: 2, status: 400 });
  });
});

describe('prefixes', () => {
  const prefixes = { query: 'Q: ', assertion: 'D: ' };

  it('applies the query prefix', async () => {
    await make({ prefixes }).embed(['hello'], { purpose: 'query' });
    expect(server.requests[0]!.body.input).toEqual(['Q: hello']);
  });

  it.each(['assertion', 'reindex'] as const)('applies the assertion prefix for %s', async (purpose) => {
    await make({ prefixes }).embed(['hello'], { purpose });
    expect(server.requests[0]!.body.input).toEqual(['D: hello']);
  });

  it('applies no prefix without a purpose or without configuration', async () => {
    await make({ prefixes }).embed(['hello']);
    await make().embed(['hello'], { purpose: 'query' });
    await make({ prefixes: { assertion: 'D: ' } }).embed(['hello'], { purpose: 'query' });
    expect(server.requests.map((r) => r.body.input[0])).toEqual(['hello', 'hello', 'hello']);
  });
});

describe('apiKey', () => {
  it('sends a bearer token when supplied', async () => {
    await make({ apiKey: 'sk-test-123' }).embed(['x']);
    expect(server.requests[0]!.headers['authorization']).toBe('Bearer sk-test-123');
  });

  it('sends no Authorization header when absent', async () => {
    await make().embed(['x']);
    expect(server.requests[0]!.headers['authorization']).toBeUndefined();
  });
});

describe('retries', () => {
  it.each([500, 502, 503, 504, 429, 408])('retries HTTP %i then succeeds', async (status) => {
    server.setHandler((req, res, call) =>
      call < 3 ? jsonResponse(res, status, {}) : echoHandler(DIM)(req, res, call),
    );
    const out = await make().embed(['x']);
    expect(out).toHaveLength(1);
    expect(server.requests).toHaveLength(3);
  });

  it('does not retry HTTP 400', async () => {
    server.setHandler((_req, res) => jsonResponse(res, 400, {}));
    const error = await expectCode(make().embed(['x']), 'EMBED_HTTP_ERROR');
    expect(error.status).toBe(400);
    expect(error.attempts).toBe(1);
    expect(server.requests).toHaveLength(1);
  });

  it('gives up after maxRetries and reports attempts', async () => {
    server.setHandler((_req, res) => jsonResponse(res, 503, {}));
    const error = await expectCode(make({ maxRetries: 2 }).embed(['x']), 'EMBED_HTTP_ERROR');
    expect(error).toMatchObject({ status: 503, attempts: 3 });
    expect(server.requests).toHaveLength(3);
  });

  it('maxRetries 0 disables retries', async () => {
    server.setHandler((_req, res) => jsonResponse(res, 500, {}));
    await expectCode(make({ maxRetries: 0 }).embed(['x']), 'EMBED_HTTP_ERROR');
    expect(server.requests).toHaveLength(1);
  });

  it('retries network errors then succeeds', async () => {
    server.setHandler((req, res, call) =>
      call < 2 ? req.headers.host && res.destroy() : echoHandler(DIM)(req, res, call),
    );
    expect(await make().embed(['x'])).toHaveLength(1);
    expect(server.requests).toHaveLength(2);
  });

  it('reports EMBED_NETWORK_ERROR when the connection keeps failing', async () => {
    server.setHandler((_req, res) => res.destroy());
    const error = await expectCode(make().embed(['x']), 'EMBED_NETWORK_ERROR');
    expect(error.attempts).toBe(3);
  });

  it('reports EMBED_NETWORK_ERROR when nothing is listening', async () => {
    await server.close();
    const error = await expectCode(make({ maxRetries: 1 }).embed(['x']), 'EMBED_NETWORK_ERROR');
    expect(error.attempts).toBe(2);
    server = await startFakeServer(echoHandler(DIM));
  });

  it('does not retry invalid responses', async () => {
    server.setHandler((_req, res) => jsonResponse(res, 200, { data: [] }));
    await expectCode(make().embed(['x']), 'EMBED_INVALID_RESPONSE');
    expect(server.requests).toHaveLength(1);
  });

  it('does not retry timeouts', async () => {
    server.setHandler(() => undefined);
    await expectCode(make({ timeoutMs: 50 }).embed(['x']), 'EMBED_TIMEOUT');
    expect(server.requests).toHaveLength(1);
  });

  it('waits the configured backoff between attempts', async () => {
    server.setHandler((req, res, call) => (call < 3 ? jsonResponse(res, 500, {}) : echoHandler(DIM)(req, res, call)));
    const backoff = vi.fn((_retry: number) => 5);
    await make({ backoffMs: backoff }).embed(['x']);
    expect(backoff.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  it('uses a bounded jittered default backoff', async () => {
    server.setHandler((req, res, call) => (call < 2 ? jsonResponse(res, 500, {}) : echoHandler(DIM)(req, res, call)));
    const provider = new OpenAICompatibleEmbeddingProvider({ baseUrl: server.url, model: 'm', dimension: DIM });
    const started = Date.now();
    await provider.embed(['x']);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(server.requests).toHaveLength(2);
  });
});

describe('timeout and abort', () => {
  it('times out a server that never answers', async () => {
    server.setHandler(() => undefined);
    const started = Date.now();
    const error = await expectCode(make({ timeoutMs: 80 }).embed(['x']), 'EMBED_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(error.attempts).toBe(1);
  });

  it('times out a body that stalls after the headers', async () => {
    server.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"data":');
    });
    await expectCode(make({ timeoutMs: 80 }).embed(['x']), 'EMBED_TIMEOUT');
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const error = await expectCode(make().embed(['x'], { signal: AbortSignal.abort() }), 'EMBED_ABORTED');
    expect(error.batchCount).toBe(1);
    expect(server.requests).toHaveLength(0);
  });

  it('rejects promptly when aborted during a request, without retrying', async () => {
    server.setHandler(() => undefined);
    const controller = new AbortController();
    const pending = make().embed(['x'], { signal: controller.signal });
    setTimeout(() => controller.abort(), 40);
    const started = Date.now();
    await expectCode(pending, 'EMBED_ABORTED');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(server.requests).toHaveLength(1);
  });

  it('stops during retry backoff when aborted', async () => {
    server.setHandler((_req, res) => jsonResponse(res, 500, {}));
    const controller = new AbortController();
    const pending = make({ backoffMs: () => 60_000 }).embed(['x'], { signal: controller.signal });
    setTimeout(() => controller.abort(), 60);
    await expectCode(pending, 'EMBED_ABORTED');
    expect(server.requests).toHaveLength(1);
  });

  it('aborts during a later batch and returns no partial result', async () => {
    const controller = new AbortController();
    server.setHandler((req, res, call) => {
      if (call === 2) controller.abort();
      else echoHandler(DIM)(req, res, call);
    });
    const error = await expectCode(
      make({ maxBatchSize: 1 }).embed(['a', 'b', 'c'], { signal: controller.signal }),
      'EMBED_ABORTED',
    );
    expect(error.batchIndex).toBe(1);
    expect(server.requests).toHaveLength(2);
  });

  it('removes its abort listeners after success', async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    await make().embed(['x'], { signal: controller.signal });
    expect(add).toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
  });

  it('honours abort even when a custom fetch ignores the signal', async () => {
    const hanging = (() => new Promise<Response>(() => undefined)) as typeof fetch;
    const controller = new AbortController();
    const pending = make({ fetch: hanging }).embed(['x'], { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expectCode(pending, 'EMBED_ABORTED');
  });
});

describe('response validation', () => {
  const raw = (body: string, status = 200) =>
    server.setHandler((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
    });
  const good = [1, 2, 3, 4];

  it.each([
    ['not JSON', 'nope'],
    ['empty body', ''],
    ['JSON null', 'null'],
    ['JSON array', '[]'],
    ['no data field', '{}'],
    ['data not array', '{"data":{}}'],
    ['too few items', '{"data":[]}'],
    [
      'too many items',
      JSON.stringify({
        data: [
          { index: 0, embedding: good },
          { index: 1, embedding: good },
        ],
      }),
    ],
    ['item not an object', '{"data":[1]}'],
    ['missing index', JSON.stringify({ data: [{ embedding: good }] })],
    ['string index', JSON.stringify({ data: [{ index: '0', embedding: good }] })],
    ['fractional index', JSON.stringify({ data: [{ index: 0.5, embedding: good }] })],
    ['negative index', JSON.stringify({ data: [{ index: -1, embedding: good }] })],
    ['out-of-range index', JSON.stringify({ data: [{ index: 1, embedding: good }] })],
    ['embedding missing', JSON.stringify({ data: [{ index: 0 }] })],
    ['embedding is a string', JSON.stringify({ data: [{ index: 0, embedding: 'AAAA' }] })],
    ['string element', JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3, '4'] }] })],
    ['null element', JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3, null] }] })],
    ['overflowing element (Infinity)', '{"data":[{"index":0,"embedding":[1,2,3,1e999]}]}'],
    ['negative overflow (-Infinity)', '{"data":[{"index":0,"embedding":[1,2,3,-1e999]}]}'],
  ])('rejects %s as EMBED_INVALID_RESPONSE', async (_label, body) => {
    raw(body);
    const error = await expectCode(make().embed(['x']), 'EMBED_INVALID_RESPONSE');
    expect(error).toMatchObject({ batchIndex: 0, batchCount: 1, inputCount: 1 });
  });

  it('rejects duplicate indexes', async () => {
    raw(
      JSON.stringify({
        data: [
          { index: 0, embedding: good },
          { index: 0, embedding: good },
        ],
      }),
    );
    await expectCode(make().embed(['x', 'y']), 'EMBED_INVALID_RESPONSE');
  });

  it.each([
    ['too short', [1, 2, 3]],
    ['too long', [1, 2, 3, 4, 5]],
    ['empty', []],
  ])('rejects an embedding that is %s as EMBED_DIMENSION_MISMATCH', async (_label, embedding) => {
    raw(JSON.stringify({ data: [{ index: 0, embedding }] }));
    await expectCode(make().embed(['x']), 'EMBED_DIMENSION_MISMATCH');
  });

  it('reports a redirect as EMBED_REDIRECT_REFUSED without following it', async () => {
    const target = await startFakeServer(echoHandler(DIM));
    try {
      server.setHandler((_req, res) => {
        res.writeHead(307, { location: `${target.url}/v1/embeddings` });
        res.end();
      });
      const error = await expectCode(make().embed(['x']), 'EMBED_REDIRECT_REFUSED');
      expect(error.status).toBe(307);
      expect(target.requests).toHaveLength(0);
      expect(server.requests).toHaveLength(1);
    } finally {
      await target.close();
    }
  });

  it('rejects non-string inputs', async () => {
    const error = await expectCode(make().embed(['ok', 5 as unknown as string]), 'EMBED_INVALID_INPUT');
    expect(error.message).toContain('Input 1');
    expect(server.requests).toHaveLength(0);
  });
});

describe('error type', () => {
  it('records attempts and keeps counts', () => {
    const error = new OpenAICompatibleEmbeddingError('EMBED_HTTP_ERROR', 'm', {
      status: 500,
      batchIndex: 1,
      batchCount: 2,
      inputCount: 3,
    });
    const copy = error.withAttempts(4);
    expect(copy).toMatchObject({
      code: 'EMBED_HTTP_ERROR',
      status: 500,
      batchIndex: 1,
      batchCount: 2,
      inputCount: 3,
      attempts: 4,
    });
    expect(copy.name).toBe('OpenAICompatibleEmbeddingError');
    expect(new OpenAICompatibleEmbeddingError('EMBED_ABORTED', 'm').withAttempts(1).status).toBeUndefined();
  });
});
