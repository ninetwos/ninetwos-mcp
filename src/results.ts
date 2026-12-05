import { redactValue, type Redactor } from './redact.js';
import type { SafeError } from './errors.js';
import type { AnalysisResult } from './sdk-layer.js';

export interface McpToolResponse {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

function textResponse(
  payload: Record<string, unknown>,
  isError: boolean,
): McpToolResponse {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Success payload. Model text is redacted as a backstop; idempotency metadata
 * is preserved exactly so callers can safely retry the same logical operation.
 */
export function toSuccessResult(
  result: AnalysisResult,
  redact: Redactor,
  secrets: readonly string[] = [],
): McpToolResponse {
  const payload: Record<string, unknown> = {
    ...result,
    content: redact(result.content),
    warnings: result.warnings.map((warning) => redact(warning)),
  };
  return textResponse(redactValue(payload, secrets), false);
}

export function toErrorResult(
  tool: string,
  error: SafeError,
  secrets: readonly string[] = [],
): McpToolResponse {
  const payload: Record<string, unknown> = {
    tool,
    error,
  };
  return textResponse(redactValue(payload, secrets), true);
}
