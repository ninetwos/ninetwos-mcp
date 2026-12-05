export const TOOL_NAMES = [
  'ninetwos_security_analysis',
  'ninetwos_code_review',
  'ninetwos_config_review',
  'ninetwos_remediation_review',
  'ninetwos_log_analysis',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];