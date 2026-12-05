import { NinetwosClient } from '@ninetwos-/sdk';
import { SERVER_NAME, SERVER_VERSION } from './constants.js';
import type { McpConfig } from './config.js';

/**
 * Defence-in-depth egress guard. The SDK is the only component that performs
 * HTTP, and this wrapper rejects any origin other than the configured API
 * origin. The SDK additionally uses redirect: "error", so a redirect cannot
 * forward the Authorization header elsewhere.
 */
export function createGuardedFetch(
  allowedOrigin: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new TypeError('Blocked a non-absolute network request.');
    }
    if (url.origin !== allowedOrigin) {
      throw new Error(
        `Blocked network egress to untrusted origin: ${url.origin}`,
      );
    }
    return fetchImpl(input, init);
  };
}

export function createSdkClient(
  config: McpConfig,
  fetchImpl?: typeof globalThis.fetch,
): NinetwosClient {
  const allowedOrigin = new URL(config.baseUrl).origin;
  return new NinetwosClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    fetch: createGuardedFetch(allowedOrigin, fetchImpl ?? globalThis.fetch),
    timeoutMs: config.requestTimeoutMs,
    retry: { maxRetries: config.maxRetries },
    recovery: { mode: 'automatic', timeoutMs: config.recoveryTimeoutMs },
    userAgent: `${SERVER_NAME}/${SERVER_VERSION} node/${process.versions.node}`,
  });
}
