#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, publicConfig } from './config.js';
import { createSdkClient } from './sdk-client.js';
import { SdkExecutionLayer } from './sdk-layer.js';
import { createMcpServer } from './server.js';
import { SERVER_NAME, SERVER_VERSION } from './constants.js';
import { redactSecrets } from './redact.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const client = createSdkClient(config);
  const executor = new SdkExecutionLayer(client, [config.apiKey]);
  const server = createMcpServer({ executor, secrets: [config.apiKey] });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout belongs to the MCP protocol. Diagnostics go to stderr only.
  console.error(
    `${SERVER_NAME}/${SERVER_VERSION} ready on stdio (${JSON.stringify(publicConfig(config))})`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${SERVER_NAME} failed to start: ${redactSecrets(message)}`);
  process.exit(1);
});