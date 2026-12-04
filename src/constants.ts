/** Package identity. Kept in sync with package.json by the release process. */
export const SERVER_NAME = '@ninetwos/mcp';
export const SERVER_VERSION = '0.1.0-pre.0';

/** Default API origin; override with NINETWOS_BASE_URL. */
export const DEFAULT_BASE_URL = 'https://api.ninetwos.com';

/**
 * Input bounds. These are transport/consumption limits, not model limits.
 * Model context/output limits always come from the dynamic capability
 * projection returned by GET /v1/models.
 */
export const MAX_MODEL_ID_CHARS = 200;
export const MAX_ARTIFACT_CHARS = 100_000;
export const MAX_SCOPE_CHARS = 2_000;
export const MAX_CONTEXT_CHARS = 20_000;
export const MAX_FINDING_CHARS = 20_000;
export const MAX_REMEDIATION_CHARS = 40_000;
export const MAX_SHORT_FIELD_CHARS = 200;
export const MAX_TOTAL_INPUT_CHARS = 150_000;
export const MAX_IDEMPOTENCY_KEY_CHARS = 200;
export const MAX_FOCUS_ITEMS = 8;

/** Environment variable names. No configuration file is read. */
export const ENV_API_KEY = 'NINETWOS_API_KEY';
export const ENV_BASE_URL = 'NINETWOS_BASE_URL';
export const ENV_TIMEOUT_MS = 'NINETWOS_MCP_TIMEOUT_MS';
export const ENV_RECOVERY_TIMEOUT_MS = 'NINETWOS_MCP_RECOVERY_TIMEOUT_MS';
export const ENV_MAX_RETRIES = 'NINETWOS_MCP_MAX_RETRIES';