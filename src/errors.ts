import {
  APIError,
  NinetwosError,
  ReconciliationRequiredError,
} from '@ninetwos-/sdk';
import type { PendingOperation } from '@ninetwos-/sdk';
import { redactSecrets } from './redact.js';

/** Caller input failed local validation. */
export class ToolInputError extends Error {
  override readonly name = 'ToolInputError';
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export interface RecoveryState {
  operation_id: string;
  idempotency_key: string;
  payload_digest: string;
  request_id: string | null;
  created_at: string;
  reason: string;
  last_status: string | null;
  retry: {
    same_idempotency_key: true;
    instruction: string;
  };
}

export interface SafeError {
  name: string;
  code: string;
  message: string;
  status: number | null;
  request_id: string | null;
  retryable: boolean;
  ambiguous: boolean;
  retry_class: string | null;
  recovery: RecoveryState | null;
  details?: Record<string, unknown>;
}

/**
 * Recovery state is intentionally metadata-only. The canonical payload is not
 * echoed because it contains the reviewed artifact. Retrying the same tool
 * with the same idempotency key and identical input reconstructs the exact
 * canonical payload, which the SDK verifies by digest before replay.
 */
export function recoveryFromOperation(operation: PendingOperation): RecoveryState {
  return {
    operation_id: operation.id,
    idempotency_key: operation.idempotencyKey,
    payload_digest: operation.payloadDigest,
    request_id: operation.requestId ?? null,
    created_at: operation.createdAt,
    reason: operation.reason,
    last_status: operation.lastStatus ?? null,
    retry: {
      same_idempotency_key: true,
      instruction:
        'Retry the same tool with the same idempotency_key and identical input. Do not generate a new key; the SDK reuses the same logical operation and never blindly restarts a stream.',
    },
  };
}

function safeDetails(
  details: Record<string, unknown> | undefined,
  secrets: readonly string[],
): Record<string, unknown> | undefined {
  if (!details) return undefined;
  try {
    const serialized = JSON.stringify(details);
    const redacted = redactSecrets(serialized, secrets);
    return JSON.parse(redacted) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Convert any thrown value into a typed, secret-free tool error. */
export function toSafeError(
  error: unknown,
  secrets: readonly string[] = [],
): SafeError {
  if (error instanceof ToolInputError) {
    return {
      name: error.name,
      code: error.code,
      message: redactSecrets(error.message, secrets),
      status: null,
      request_id: null,
      retryable: false,
      ambiguous: false,
      retry_class: null,
      recovery: null,
      ...(error.details ? { details: safeDetails(error.details, secrets) } : {}),
    };
  }

  if (error instanceof NinetwosError) {
    const retryClass =
      error instanceof APIError ? (error.retryClass ?? null) : null;
    const operation = error.operation;
    return {
      name: error.name,
      code: error.code,
      message: redactSecrets(error.message, secrets),
      status: error.status ?? null,
      request_id: error.requestId ?? operation?.requestId ?? null,
      retryable: error.retryable,
      ambiguous: error.ambiguous,
      retry_class: retryClass,
      recovery: operation ? recoveryFromOperation(operation) : null,
      ...(error.details ? { details: safeDetails(error.details, secrets) } : {}),
    };
  }

  if (error instanceof Error) {
    const isValidation =
      error instanceof TypeError || error.name === 'ZodError';
    return {
      name: error.name,
      code: isValidation ? 'invalid_request' : 'unknown_error',
      message: redactSecrets(error.message, secrets),
      status: null,
      request_id: null,
      retryable: false,
      ambiguous: false,
      retry_class: null,
      recovery: null,
    };
  }

  return {
    name: 'Error',
    code: 'unknown_error',
    message: 'An unknown error occurred.',
    status: null,
    request_id: null,
    retryable: false,
    ambiguous: false,
    retry_class: null,
    recovery: null,
  };
}

export function isReconciliationRequired(error: unknown): boolean {
  return error instanceof ReconciliationRequiredError;
}