import type { ToolDefinition } from './shared.js';
import { securityAnalysisTool } from './security-analysis.js';
import { codeReviewTool } from './code-review.js';
import { configReviewTool } from './config-review.js';
import { remediationReviewTool } from './remediation-review.js';
import { logAnalysisTool } from './log-analysis.js';

/** The complete customer-facing tool surface. No operator tools are exposed. */
export const toolDefinitions: readonly ToolDefinition[] = [
  securityAnalysisTool,
  codeReviewTool,
  configReviewTool,
  remediationReviewTool,
  logAnalysisTool,
];

export { TOOL_NAMES, type ToolName } from './names.js';
export type { ToolDefinition } from './shared.js';