import { describe, expect, it } from 'vitest';
import { OpenAICompatibleEmbeddingError, OpenAICompatibleEmbeddingProvider } from '../src/index.js';
import type { OpenAICompatibleEmbeddingErrorCode, OpenAICompatibleEmbeddingOptions } from '../src/index.js';
import { echoHandler, startFakeServer } from './fake-server.js';

function build(overrides: Partial<OpenAICompatibleEmbeddingOptions>): OpenAICompatibleEmbeddingProvider {
  return new OpenAICompatibleEmbeddingProvider({
    baseUrl: 'http://127.0.0.1:8080',
    model: 'm',
    dimension: 4,
    ...overrides,
  });
}

function codeOfThrow(fn: () => unknown): OpenAICompatibleEmbeddingErrorCode {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OpenAICompatibleEmbeddingError);
    return (error as OpenAICompatibleEmbeddingError).code;
  }
  throw new Error('expected constructor to throw');
}

describe('host allow-listing (TRG-T2-025)', () => {
  it.each([
    'http://127.0.0.1:8080',
    'http://127.1.2.3',
    'http://127.255.255.254:9',
    'http://localhost:8080',
    'http://LOCALHOST',
    'http://[::1]:8080',
    'https://127.0.0.1',
    'http://127.0.0.1:8080/base/',
  ])('accepts loopback %s', (baseUrl) => {
    expect(() => build({ baseUrl })).not.toThrow();
  });

  it.each([
    'http://192.168.1.10:8080',
    'http://10.0.0.1',
    'http://128.0.0.1',
    'http://0.0.0.0',
    'http://example.com',
    'https://api.openai.com',
    'http://localhost.evil.com',
    'http://127.0.0.1.evil.com',
    'http://[::2]',
    'http://[::ffff:127.0.0.1]',
    'http://embeddings.internal',
  ])('refuses non-loopback %s', (baseUrl) => {
    expect(codeOfThrow(() => build({ baseUrl }))).toBe('EMBED_HOST_NOT_ALLOWED');
  });

  it('accepts an exactly listed host and nothing else', () => {
    const allowedHosts = ['embeddings.lan', '192.168.1.10'];
    expect(() => build({ baseUrl: 'http://embeddings.lan:8080', allowedHosts })).not.toThrow();
    expect(() => build({ baseUrl: 'http://EMBEDDINGS.lan', allowedHosts })).not.toThrow();
    expect(() => build({ baseUrl: 'http://192.168.1.10', allowedHosts })).not.toThrow();
    expect(codeOfThrow(() => build({ baseUrl: 'http://other.lan', allowedHosts }))).toBe('EMBED_HOST_NOT_ALLOWED');
    expect(codeOfThrow(() => build({ baseUrl: 'http://sub.embeddings.lan', allowedHosts }))).toBe(
      'EMBED_HOST_NOT_ALLOWED',
    );
    expect(codeOfThrow(() => build({ baseUrl: 'http://192.168.1.11', allowedHosts }))).toBe('EMBED_HOST_NOT_ALLOWED');
  });

  it('allows host:port entries only for that port', () => {
    const allowedHosts = ['embeddings.lan:9000'];
    expect(() => build({ baseUrl: 'http://embeddings.lan:9000', allowedHosts })).not.toThrow();
    expect(codeOfThrow(() => build({ baseUrl: 'http://embeddings.lan:9001', allowedHosts }))).toBe(
      'EMBED_HOST_NOT_ALLOWED',
    );
  });

  it('accepts a bracketed IPv6 allow-list entry', () => {
    expect(() => build({ baseUrl: 'http://[fd00::1]:8080', allowedHosts: ['[fd00::1]'] })).not.toThrow();
  });

  it.each(['ftp://127.0.0.1', 'file:///etc/passwd', 'ws://127.0.0.1', 'javascript:alert(1)'])(
    'refuses scheme of %s',
    (baseUrl) => {
      expect(codeOfThrow(() => build({ baseUrl }))).toBe('EMBED_HOST_NOT_ALLOWED');
    },
  );

  it('refuses embedded credentials, even on loopback, without echoing them', () => {
    for (const baseUrl of ['http://user:pa55word@127.0.0.1', 'http://user@127.0.0.1']) {
      try {
        build({ baseUrl });
        expect.unreachable();
      } catch (error) {
        expect((error as OpenAICompatibleEmbeddingError).code).toBe('EMBED_HOST_NOT_ALLOWED');
        expect((error as Error).message).not.toContain('pa55word');
      }
    }
  });

  it('does not send anything when the host is refused', async () => {
    const server = await startFakeServer(echoHandler(4));
    try {
      expect(() => build({ baseUrl: 'http://192.0.2.1' })).toThrow();
      expect(server.requests).toHaveLength(0);
    } finally {
      await server.close();
    }
  });
});

describe('option validation', () => {
  it.each([
    ['unparseable baseUrl', { baseUrl: 'not a url' }],
    ['baseUrl with query', { baseUrl: 'http://127.0.0.1?x=1' }],
    ['baseUrl with fragment', { baseUrl: 'http://127.0.0.1#x' }],
    ['empty model', { model: '' }],
    ['zero dimension', { dimension: 0 }],
    ['fractional dimension', { dimension: 1.5 }],
    ['zero maxBatchSize', { maxBatchSize: 0 }],
    ['zero timeoutMs', { timeoutMs: 0 }],
    ['negative maxRetries', { maxRetries: -1 }],
    ['fractional maxRetries', { maxRetries: 0.5 }],
    ['empty apiKey', { apiKey: '' }],
    ['apiKey with newline', { apiKey: 'a\nb' }],
  ] as const)('rejects %s', (_label, overrides) => {
    expect(codeOfThrow(() => build(overrides))).toBe('EMBED_INVALID_OPTIONS');
  });
});
