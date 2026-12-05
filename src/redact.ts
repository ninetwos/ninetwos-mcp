const REDACTED = '[REDACTED]';

/**
 * Defence-in-depth redaction for values that must never appear in tool output.
 * The configured API key is replaced exactly; common credential shapes are
 * replaced as a backstop for accidental echoes in errors or model output.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bntw_[A-Za-z0-9_-]{4,}\b/g,
  /\bghp_[A-Za-z0-9]{10,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/g,
];

export function redactExactSecrets(
  input: string,
  secrets: readonly string[] = [],
): string {
  let output = input;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      output = output.split(secret).join(REDACTED);
    }
  }
  return output;
}

export function redactSecrets(input: string, secrets: readonly string[] = []): string {
  let output = redactExactSecrets(input, secrets);
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, REDACTED);
  }
  return output;
}

/**
 * Recursively redact exact configured secrets from structured output without
 * altering caller-controlled idempotency keys that merely resemble tokens.
 */
export function redactValue<T>(value: T, secrets: readonly string[] = []): T {
  if (typeof value === 'string') {
    return redactExactSecrets(value, secrets) as T;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, secrets)) as T;
  }
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      output[key] = redactValue(entry, secrets);
    }
    return output as T;
  }
  return value;
}

export type Redactor = (input: string) => string;

export function createRedactor(secrets: readonly string[] = []): Redactor {
  return (input: string) => redactSecrets(input, secrets);
}