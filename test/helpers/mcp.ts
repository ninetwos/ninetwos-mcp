import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  AnalysisExecutor,
  AnalysisResult,
  AnalysisSpec,
} from '../../src/sdk-layer.js';
import { TEST_CAPABILITIES, TEST_USAGE } from './mock-api.js';

export class FakeExecutor implements AnalysisExecutor {
  readonly calls: AnalysisSpec[] = [];

  async execute(spec: AnalysisSpec): Promise<AnalysisResult> {
    this.calls.push(spec);
    return fakeResult(spec);
  }
}

export function fakeResult(spec: AnalysisSpec): AnalysisResult {
  const requestId = '11111111-1111-4111-8111-111111111111';
  return {
    tool: spec.tool,
    request_id: requestId,
    model: spec.model,
    content: `Fake ${spec.tool} result.`,
    finish_reason: 'stop',
    usage: TEST_USAGE,
    capabilities: TEST_CAPABILITIES,
    pricing: {
      currency: 'USD',
      input_per_million_tokens: '$1.00',
      output_per_million_tokens: '$6.00',
    },
    idempotency: {
      key: spec.idempotencyKey ?? 'sdk-generated-key',
      operation_id: 'operation-id',
      payload_digest: 'digest',
      request_id: requestId,
    },
    settlement: {
      status: 'completed',
      request_id: requestId,
      usage: TEST_USAGE,
      pricing: {
        currency: 'USD',
        input_per_million_tokens: '$1.00',
        output_per_million_tokens: '$6.00',
      },
      charge: { computed: false, note: 'test' },
      request_state: null,
    },
    warnings: [],
  };
}

export async function connectMcp(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

export function payloadOf(result: unknown): Record<string, unknown> {
  const record = result as {
    structuredContent?: unknown;
    content?: unknown;
  };
  if (record.structuredContent && typeof record.structuredContent === 'object') {
    return record.structuredContent as Record<string, unknown>;
  }
  const content = record.content as Array<{ type: string; text?: string }> | undefined;
  const text = content?.find((item) => item.type === 'text')?.text;
  if (!text) throw new Error('Tool result had no structured content or text.');
  return JSON.parse(text) as Record<string, unknown>;
}
