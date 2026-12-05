import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SERVER_NAME, SERVER_VERSION } from './constants.js';
import { toSafeError } from './errors.js';
import { createRedactor, type Redactor } from './redact.js';
import { toErrorResult, toSuccessResult } from './results.js';
import type { AnalysisExecutor } from './sdk-layer.js';
import { toolDefinitions } from './tools/index.js';

export interface McpServerOptions {
  executor: AnalysisExecutor;
  /** Secrets to redact from tool output (the configured API key). */
  secrets?: readonly string[];
}

/**
 * Build the local stdio MCP server. It exposes exactly the five read-only
 * analysis tools; there are no shell, filesystem, network, admin, or operator
 * tools, and no remote transport is configured.
 */
export function createMcpServer(options: McpServerOptions): McpServer {
  const redact: Redactor = createRedactor(options.secrets ?? []);
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  for (const tool of toolDefinitions) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
      },
      async (args: unknown) => {
        try {
          const spec = tool.parse(args);
          const result = await options.executor.execute(spec);
          return toSuccessResult(result, redact, options.secrets ?? []);
        } catch (error) {
          return toErrorResult(
            tool.name,
            toSafeError(error, options.secrets ?? []),
            options.secrets ?? [],
          );
        }
      },
    );
  }

  return server;
}
