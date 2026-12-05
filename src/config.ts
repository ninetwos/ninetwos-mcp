import {
  DEFAULT_BASE_URL,
  ENV_API_KEY,
  ENV_BASE_URL,
  ENV_MAX_RETRIES,
  ENV_RECOVERY_TIMEOUT_MS,
  ENV_TIMEOUT_MS,
} from './constants.js';

export interface McpConfig {
  /** Customer API key. Never log or return this value. */
  apiKey: string;
  baseUrl: string;
  requestTimeoutMs: number;
  recoveryTimeoutMs: number;
  maxRetries: number;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly code = 'invalid_configuration';
}

function optionalInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

/**
 * Load configuration from the environment only. The MCP server never reads
 * arbitrary files, shell profiles, or remote configuration.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const apiKey = env[ENV_API_KEY];
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new ConfigError(
      `${ENV_API_KEY} is required. Set it in the MCP client environment or a secure secret store; never pass it as a tool argument.`,
    );
  }
  if (/[\s\p{Cc}]/u.test(apiKey)) {
    throw new ConfigError(`${ENV_API_KEY} must not contain whitespace or control characters.`);
  }

  const baseUrl = (env[ENV_BASE_URL]?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ConfigError(`${ENV_BASE_URL} must be a valid absolute URL.`);
  }
  if (parsed.username || parsed.password) {
    throw new ConfigError(`${ENV_BASE_URL} must not contain credentials.`);
  }

  return {
    apiKey,
    baseUrl,
    requestTimeoutMs: optionalInteger(env, ENV_TIMEOUT_MS, 600_000, 1_000, 600_000),
    recoveryTimeoutMs: optionalInteger(
      env,
      ENV_RECOVERY_TIMEOUT_MS,
      30_000,
      1_000,
      120_000,
    ),
    maxRetries: optionalInteger(env, ENV_MAX_RETRIES, 2, 0, 5),
  };
}

/** Safe diagnostic view: never includes the API key. */
export function publicConfig(config: McpConfig): Record<string, unknown> {
  return {
    base_url: config.baseUrl,
    request_timeout_ms: config.requestTimeoutMs,
    recovery_timeout_ms: config.recoveryTimeoutMs,
    max_retries: config.maxRetries,
    api_key: '[REDACTED]',
  };
}
