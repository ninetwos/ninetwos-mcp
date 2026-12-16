import { z } from 'zod';
import {
  MAX_CONTEXT_CHARS,
  MAX_FOCUS_ITEMS,
  MAX_IDEMPOTENCY_KEY_CHARS,
  MAX_MODEL_ID_CHARS,
  MAX_SCOPE_CHARS,
  MAX_SDK_MESSAGE_CHARS,
  MAX_SHORT_FIELD_CHARS,
  MAX_TOTAL_INPUT_CHARS,
} from '../constants.js';
import { ToolInputError } from '../errors.js';
import { buildSystemPrompt, buildUntrustedPrompt } from '../prompts.js';
import type { AnalysisSpec } from '../sdk-layer.js';
import type { ToolName } from './names.js';

export const modelField = z
  .string()
  .min(1)
  .max(MAX_MODEL_ID_CHARS)
  .describe(
    'Caller-selected model id from GET /v1/models. Required; MCP never substitutes a model identity.',
  );

export const scopeField = z
  .string()
  .min(1)
  .max(MAX_SCOPE_CHARS)
  .describe(
    'Required explicit authorization/input scope: what you are authorized to review and what is in bounds.',
  );

export const contextField = z
  .string()
  .max(MAX_CONTEXT_CHARS)
  .optional()
  .describe('Optional additional context. Treated as untrusted data.');

export const idempotencyKeyField = z
  .string()
  .min(1)
  .max(MAX_IDEMPOTENCY_KEY_CHARS)
  .regex(/^[^\p{Cc}\s]+$/u, 'Must be printable, non-whitespace characters.')
  .optional()
  .describe(
    'Optional caller-controlled idempotency key (1-200 printable, non-whitespace characters). Reuse the same key with identical input to safely retry/recover.',
  );

export const maxOutputTokensField = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    'Optional output cap. Must not exceed the model\'s dynamic recommended max_output_tokens capability.',
  );

export const contextProfileField = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,49}$/)
  .optional()
  .describe(
    'Optional context budget id from the model\'s context_profiles. Extended context is a profile of the same model, not another model id.',
  );

export const reasoningEffortField = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^(?!default$)[a-z][a-z0-9_-]{0,63}$/, 'Must be a model-defined lowercase reasoning identifier (default is UI-only).')
  .optional()
  .describe(
    'Optional model-defined reasoning effort. Must be listed in the model discovery reasoning_efforts set; no default is assumed.',
  );

export function shortField(description: string) {
  return z.string().min(1).max(MAX_SHORT_FIELD_CHARS).describe(description);
}

export function focusList<T extends z.ZodType<string>>(item: T) {
  return z.array(item).max(MAX_FOCUS_ITEMS).optional();
}

export function assertTotalInputBudget(
  fields: Readonly<Record<string, string | undefined>>,
): number {
  let total = 0;
  for (const value of Object.values(fields)) {
    if (typeof value === 'string') total += value.length;
  }
  if (total > MAX_TOTAL_INPUT_CHARS) {
    throw new ToolInputError(
      'input_too_large',
      `Combined input is ${total} characters; the bounded limit is ${MAX_TOTAL_INPUT_CHARS}.`,
      { total_chars: total, limit_chars: MAX_TOTAL_INPUT_CHARS },
    );
  }
  return total;
}

export interface ToolDefinition {
  name: ToolName;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  parse(args: unknown): AnalysisSpec;
}

export interface SpecParts {
  tool: ToolName;
  model: string;
  task: string;
  taskGuidance: string;
  scope: string;
  artifactLabel: string;
  artifact: string;
  metadata?: Readonly<Record<string, string | undefined>>;
  context?: string;
  instructions: string;
  maxOutputTokens?: number;
  contextProfile?: string;
  reasoningEffort?: string;
  idempotencyKey?: string;
}

export function buildSpec(parts: SpecParts): AnalysisSpec {
  const inputChars = assertTotalInputBudget({
    scope: parts.scope,
    artifact: parts.artifact,
    context: parts.context,
  });
  const { prompt } = buildUntrustedPrompt({
    task: parts.task,
    scope: parts.scope,
    artifactLabel: parts.artifactLabel,
    artifact: parts.artifact,
    ...(parts.metadata ? { metadata: parts.metadata } : {}),
    ...(parts.context !== undefined ? { context: parts.context } : {}),
    instructions: parts.instructions,
  });
  const systemPrompt = buildSystemPrompt(parts.taskGuidance);
  if (
    systemPrompt.length > MAX_SDK_MESSAGE_CHARS ||
    prompt.length > MAX_SDK_MESSAGE_CHARS
  ) {
    throw new ToolInputError(
      'input_too_large',
      `Constructed prompt exceeds the SDK structural per-message limit of ${MAX_SDK_MESSAGE_CHARS} characters.`,
      {
        system_chars: systemPrompt.length,
        user_chars: prompt.length,
        limit_chars: MAX_SDK_MESSAGE_CHARS,
      },
    );
  }
  return {
    tool: parts.tool,
    model: parts.model,
    systemPrompt,
    userPrompt: prompt,
    inputChars,
    ...(parts.maxOutputTokens !== undefined
      ? { maxOutputTokens: parts.maxOutputTokens }
      : {}),
    ...(parts.contextProfile !== undefined
      ? { contextProfile: parts.contextProfile }
      : {}),
    ...(parts.reasoningEffort !== undefined
      ? { reasoningEffort: parts.reasoningEffort }
      : {}),
    ...(parts.idempotencyKey !== undefined
      ? { idempotencyKey: parts.idempotencyKey }
      : {}),
  };
}
