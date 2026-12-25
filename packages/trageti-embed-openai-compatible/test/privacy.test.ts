import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleEmbeddingProvider } from '../src/index.js';
import { echoHandler, jsonResponse, startFakeServer, type FakeServer, type Handler } from './fake-server.js';

const DIM = 4;
const CANARY_TEXT = 'CANARY-PATIENT-TEXT-9f3a1c';
const CANARY_KEY = 'sk-CANARY-KEY-77be21';
const CANARY_VEC = [3141.5926, 2718.2818, 1618.0339, 1414.2136];
const CANARY_BODY = 'CANARY-RESPONSE-BODY-c04d';

let server: FakeServer;
beforeEach(async () => {
  server = await startFakeServer(echoHandler(DIM));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
});

/** Collects every string reachable from an error: message, stack, own enumerable props, the cause chain. */
function harvest(error: unknown, seen = new Set<unknown>()): string[] {
  if (seen.has(error)) return [];
  seen.add(error);
  if (typeof error === 'string') return [error];
  if (typeof error === 'number') return [String(error)];
  if (typeof error !== 'object' || error === null) return [];
  const out: string[] = [];
  if (error instanceof Error) out.push(error.name, error.message, error.stack ?? '');
  for (const key of Object.keys(error)) out.push(key, ...harvest((error as Record<string, unknown>)[key], seen));
  if (error instanceof Error && error.cause !== undefined) out.push(...harvest(error.cause, seen));
  out.push(JSON.stringify(error) ?? '');
  return out;
}

const FORBIDDEN = [CANARY_TEXT, CANARY_KEY, CANARY_BODY, ...CANARY_VEC.map(String), '3141', '2718.28'];

function spyOnConsole(): { output: () => string } {
  const calls: unknown[][] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      calls.push(args);
    });
  }
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return {
    output: () => JSON.stringify(calls) + JSON.stringify(stdout.mock.calls) + JSON.stringify(stderr.mock.calls),
  };
}

const scenarios: [string, Handler, Record<string, unknown>][] = [
  ['HTTP 400 echoing the request', (req, res) => jsonResponse(res, 400, { error: req.rawBody + CANARY_BODY }), {}],
  ['HTTP 500 retries exhausted', (_req, res) => jsonResponse(res, 500, { error: CANARY_BODY + CANARY_TEXT }), {}],
  [
    'HTTP 401 echoing credentials',
    (req, res) => jsonResponse(res, 401, { error: String(req.headers.authorization) }),
    {},
  ],
  ['non-JSON body', (_req, res) => res.end(`${CANARY_BODY} ${CANARY_TEXT} ${CANARY_VEC.join(',')}`), {}],
  [
    'wrong dimension',
    (_req, res) => jsonResponse(res, 200, { data: [{ index: 0, embedding: CANARY_VEC.slice(0, 3) }] }),
    {},
  ],
  [
    'non-finite value',
    (_req, res) => res.end(`{"data":[{"index":0,"embedding":[3141.5926,2718.2818,1618.0339,1e999]}]}`),
    {},
  ],
  [
    'string element',
    (_req, res) =>
      jsonResponse(res, 200, { data: [{ index: 0, embedding: [...CANARY_VEC.slice(0, 3), CANARY_BODY] }] }),
    {},
  ],
  [
    'bad index',
    (_req, res) => jsonResponse(res, 200, { data: [{ index: 9, embedding: CANARY_VEC, note: CANARY_BODY }] }),
    {},
  ],
  ['dropped connection', (_req, res) => res.destroy(), {}],
  ['timeout', () => undefined, { timeoutMs: 60 }],
  [
    'redirect',
    (_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:1/${CANARY_BODY}` });
      res.end();
    },
    {},
  ],
];

describe('privacy (TRG-T2-026)', () => {
  it.each(scenarios)('leaks no content in errors or console output: %s', async (_label, handler, extra) => {
    server.setHandler(handler);
    const consoleSpy = spyOnConsole();
    const provider = new OpenAICompatibleEmbeddingProvider({
      baseUrl: server.url,
      model: 'm',
      dimension: DIM,
      apiKey: CANARY_KEY,
      backoffMs: () => 0,
      ...extra,
    });

    let caught: unknown;
    try {
      await provider.embed([CANARY_TEXT], { purpose: 'query' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const haystack = harvest(caught).join('\n');
    for (const needle of FORBIDDEN) expect(haystack).not.toContain(needle);
    expect((caught as Error).cause).toBeUndefined();
    const logged = consoleSpy.output();
    for (const needle of FORBIDDEN) expect(logged).not.toContain(needle);
  });

  it('leaks nothing on constructor errors', () => {
    for (const baseUrl of [`http://user:${CANARY_KEY}@example.com`, `http://${CANARY_TEXT}.example.com`]) {
      try {
        new OpenAICompatibleEmbeddingProvider({ baseUrl, model: 'm', dimension: DIM, apiKey: CANARY_KEY });
        expect.unreachable();
      } catch (error) {
        const haystack = harvest(error).join('\n');
        expect(haystack).not.toContain(CANARY_KEY);
      }
    }
  });

  it('writes nothing to the console on success', async () => {
    const consoleSpy = spyOnConsole();
    const provider = new OpenAICompatibleEmbeddingProvider({
      baseUrl: server.url,
      model: 'm',
      dimension: DIM,
      apiKey: CANARY_KEY,
    });
    await provider.embed([CANARY_TEXT]);
    expect(consoleSpy.output()).toBe('[][][]');
  });
});
