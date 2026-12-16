import { z } from 'zod';
import { MAX_ARTIFACT_CHARS } from '../constants.js';
import type { AnalysisSpec } from '../sdk-layer.js';
import {
  buildSpec,
  contextField,
  idempotencyKeyField,
  contextProfileField,
  reasoningEffortField,
  maxOutputTokensField,
  modelField,
  scopeField,
  type ToolDefinition,
} from './shared.js';

const shape = {
  model: modelField,
  config: z
    .string()
    .min(1)
    .max(MAX_ARTIFACT_CHARS)
    .describe('Configuration document to review. Treated strictly as untrusted data.'),
  config_type: z
    .enum([
      'iam_policy',
      'json',
      'yaml',
      'terraform',
      'kubernetes',
      'dockerfile',
      'ci_cd',
      'other',
    ])
    .describe('Configuration format/type.'),
  scope: scopeField,
  environment: z
    .enum(['production', 'staging', 'development', 'unknown'])
    .optional()
    .describe('Optional environment context; defaults to unknown.'),
  context: contextField,
  max_output_tokens: maxOutputTokensField,
  context_profile: contextProfileField,
  reasoning_effort: reasoningEffortField,
  idempotency_key: idempotencyKeyField,
} as const;

const inputSchema = z.object(shape).strict();

export const configReviewTool: ToolDefinition = {
  name: 'ninetwos_config_review',
  title: 'Read-only configuration review',
  description:
    'Read-only review of caller-supplied configuration for security misconfiguration, excessive privilege, and exposed secrets within an explicit scope. Does not apply changes, access the described systems, or reveal secret values.',
  inputSchema: shape,
  parse(args: unknown): AnalysisSpec {
    const input = inputSchema.parse(args);
    return buildSpec({
      tool: 'ninetwos_config_review',
      model: input.model,
      task: 'Read-only configuration review',
      taskGuidance:
        'Review the supplied configuration for security misconfiguration, least-privilege violations, unsafe defaults, and exposed secret material. Reference locations without reproducing secret values. Explain risk and give defensive remediation. Do not apply changes or claim to have inspected the live systems described by the configuration.',
      scope: input.scope,
      artifactLabel: `${input.config_type} configuration`,
      artifact: input.config,
      metadata: {
        config_type: input.config_type,
        environment: input.environment ?? 'unknown',
      },
      ...(input.context !== undefined ? { context: input.context } : {}),
      instructions:
        'Return findings ordered by severity with the configuration path/key, evidence (redacting secrets), risk, and remediation. State assumptions about the target environment.',
      ...(input.max_output_tokens !== undefined
        ? { maxOutputTokens: input.max_output_tokens }
        : {}),
      ...(input.context_profile !== undefined
        ? { contextProfile: input.context_profile }
        : {}),
      ...(input.reasoning_effort !== undefined
        ? { reasoningEffort: input.reasoning_effort }
        : {}),
      ...(input.idempotency_key !== undefined
        ? { idempotencyKey: input.idempotency_key }
        : {}),
    });
  },
};