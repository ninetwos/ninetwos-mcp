import { z } from 'zod';
import { MAX_ARTIFACT_CHARS } from '../constants.js';
import type { AnalysisSpec } from '../sdk-layer.js';
import {
  buildSpec,
  contextField,
  focusList,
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
  artifact: z
    .string()
    .min(1)
    .max(MAX_ARTIFACT_CHARS)
    .describe('Code, configuration, API specification, or other artifact to analyze.'),
  artifact_type: z
    .enum(['code', 'configuration', 'infrastructure', 'api_spec', 'other'])
    .describe('The kind of artifact supplied.'),
  scope: scopeField,
  focus: focusList(
    z.enum([
      'vulnerabilities',
      'attack_surface',
      'authentication',
      'authorization',
      'data_exposure',
      'supply_chain',
      'secrets',
      'other',
    ]),
  ).describe('Optional security focus areas (bounded list).'),
  context: contextField,
  max_output_tokens: maxOutputTokensField,
  context_profile: contextProfileField,
  reasoning_effort: reasoningEffortField,
  idempotency_key: idempotencyKeyField,
} as const;

const inputSchema = z.object(shape).strict();

export const securityAnalysisTool: ToolDefinition = {
  name: 'ninetwos_security_analysis',
  title: 'Authorized security analysis',
  description:
    'Read-only security analysis of a caller-supplied artifact for an explicitly authorized scope. Identifies vulnerabilities, attack surface, and weaknesses with evidence and remediation. Does not execute code, access systems, or perform network reconnaissance.',
  inputSchema: shape,
  parse(args: unknown): AnalysisSpec {
    const input = inputSchema.parse(args);
    return buildSpec({
      tool: 'ninetwos_security_analysis',
      model: input.model,
      task: 'Authorized security analysis',
      taskGuidance:
        'Identify security vulnerabilities, attack surface, and weaknesses in the supplied artifact. Stay within the caller-declared scope. For each finding give severity, evidence from the artifact, impact, and defensive remediation. Do not provide exploit weaponization, persistence, evasion, or unauthorized-access instructions.',
      scope: input.scope,
      artifactLabel: `${input.artifact_type} artifact`,
      artifact: input.artifact,
      metadata: {
        artifact_type: input.artifact_type,
        focus: input.focus?.join(', '),
      },
      ...(input.context !== undefined ? { context: input.context } : {}),
      instructions:
        'Return a concise structured assessment with findings ordered by severity, evidence references, and remediation. If the artifact is insufficient, say so.',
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