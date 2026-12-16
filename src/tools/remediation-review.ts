import { z } from 'zod';
import {
  MAX_ARTIFACT_CHARS,
  MAX_FINDING_CHARS,
  MAX_REMEDIATION_CHARS,
} from '../constants.js';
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
  finding: z
    .string()
    .min(1)
    .max(MAX_FINDING_CHARS)
    .describe('The security finding or defect being remediated.'),
  remediation: z
    .string()
    .min(1)
    .max(MAX_REMEDIATION_CHARS)
    .describe('Proposed patch, configuration change, or remediation plan.'),
  original_artifact: z
    .string()
    .min(1)
    .max(MAX_ARTIFACT_CHARS)
    .optional()
    .describe('Optional original code/configuration for comparison.'),
  scope: scopeField,
  context: contextField,
  max_output_tokens: maxOutputTokensField,
  context_profile: contextProfileField,
  reasoning_effort: reasoningEffortField,
  idempotency_key: idempotencyKeyField,
} as const;

const inputSchema = z.object(shape).strict();

export const remediationReviewTool: ToolDefinition = {
  name: 'ninetwos_remediation_review',
  title: 'Read-only remediation review',
  description:
    'Read-only review of a proposed remediation against a finding and optional original artifact. Assesses whether the fix addresses the root cause, residual risk, and regressions within an explicit scope. Does not apply patches or execute verification.',
  inputSchema: shape,
  parse(args: unknown): AnalysisSpec {
    const input = inputSchema.parse(args);
    const artifact = [
      `Finding:\n${input.finding}`,
      `Proposed remediation:\n${input.remediation}`,
      ...(input.original_artifact
        ? [`Original artifact:\n${input.original_artifact}`]
        : []),
    ].join('\n\n');
    return buildSpec({
      tool: 'ninetwos_remediation_review',
      model: input.model,
      task: 'Read-only remediation review',
      taskGuidance:
        'Assess whether the proposed remediation addresses the stated finding and root cause. Identify residual risk, bypasses, regressions, and missing defense-in-depth. Return a verdict of addressed, partially_addressed, not_addressed, or unclear, with evidence. Do not apply changes or claim to have executed verification.',
      scope: input.scope,
      artifactLabel: 'finding and remediation',
      artifact,
      metadata: {
        has_original_artifact: input.original_artifact ? 'yes' : 'no',
      },
      ...(input.context !== undefined ? { context: input.context } : {}),
      instructions:
        'Return a verdict, reasoning tied to the supplied evidence, residual risks, and recommended defensive next steps.',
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