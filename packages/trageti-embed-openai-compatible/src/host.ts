import { OpenAICompatibleEmbeddingError } from './errors.js';

const IPV4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function normaliseHost(host: string): string {
  const lower = host.trim().toLowerCase();
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
}

/** True for `localhost`, `127.0.0.0/8` and `::1`. `hostname` is as reported by `URL`. */
export function isLoopbackHost(hostname: string): boolean {
  const host = normaliseHost(hostname);
  return host === 'localhost' || host === '::1' || IPV4_LOOPBACK.test(host);
}

/**
 * Validates `baseUrl` and returns it without a trailing slash. Throws
 * `EMBED_HOST_NOT_ALLOWED` for non-http(s) schemes, embedded credentials, or a
 * host that is neither loopback nor exactly listed in `allowedHosts`.
 */
export function resolveBaseUrl(baseUrl: string, allowedHosts: readonly string[]): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_OPTIONS', 'baseUrl is not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OpenAICompatibleEmbeddingError('EMBED_HOST_NOT_ALLOWED', 'baseUrl must use the http or https scheme');
  }
  if (url.username !== '' || url.password !== '') {
    throw new OpenAICompatibleEmbeddingError('EMBED_HOST_NOT_ALLOWED', 'baseUrl must not contain embedded credentials');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new OpenAICompatibleEmbeddingError('EMBED_INVALID_OPTIONS', 'baseUrl must not contain a query or fragment');
  }
  const hostname = normaliseHost(url.hostname);
  const host = normaliseHost(url.host);
  const allowed = allowedHosts.map(normaliseHost);
  if (!isLoopbackHost(hostname) && !allowed.includes(hostname) && !allowed.includes(host)) {
    throw new OpenAICompatibleEmbeddingError(
      'EMBED_HOST_NOT_ALLOWED',
      `Host "${hostname}" is not loopback and is not listed in allowedHosts`,
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
