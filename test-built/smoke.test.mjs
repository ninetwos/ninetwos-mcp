import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  createMcpServer,
  redactSecrets,
  TOOL_NAMES,
} from '../dist/index.js';

const capabilities = {
  version: '1',
  limits: {
    context_window: { profile: 7777, serving: 9999, effective: 7777 },
    max_output_tokens: { profile: 3333, serving: 5555, effective: 3333, recommended: 3333 },
  },
  features: {
    streaming: true,
    cancellation: true,
    execution_lookup: true,
    tool_calls: false,
    reasoning_effort: null,
  },
};

function fakeResult(spec) {
  return {
    tool: spec.tool,
    request_id: '11111111-1111-4111-8111-111111111111',
    model: spec.model,
    content: 'built artifact result',
    finish_reason: 'stop',
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    capabilities,
    pricing: null,
    idempotency: {
      key: spec.idempotencyKey ?? 'generated',
      operation_id: 'op',
      payload_digest: 'digest',
      request_id: '11111111-1111-4111-8111-111111111111',
    },
    settlement: {
      status: 'completed',
      request_id: '11111111-1111-4111-8111-111111111111',
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      pricing: null,
      charge: { computed: false, note: 'test' },
      request_state: null,
    },
    warnings: [],
  };
}

test('built ESM artifact exposes the five tools and executes through the shared layer', async () => {
  const calls = [];
  const server = createMcpServer({
    executor: {
      async execute(spec) {
        calls.push(spec);
        return fakeResult(spec);
      },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'built-test', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
    const result = await client.callTool({
      name: 'ninetwos_code_review',
      arguments: {
        model: 'test-model',
        code: 'const x = 1;',
        scope: 'built test',
      },
    });
    assert.notEqual(result.isError, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].tool, 'ninetwos_code_review');
    assert.match(calls[0].systemPrompt, /untrusted artifacts/i);
    assert.equal(result.structuredContent.content, 'built artifact result');
  } finally {
    await client.close();
    await server.close();
  }
});

test('built redaction helper removes credentials', () => {
  const output = redactSecrets('ntw_secret ghp_abcdefghijklmnopqrstuvwxyz', ['ntw_secret']);
  assert.doesNotMatch(output, /ntw_secret/);
  assert.doesNotMatch(output, /ghp_abcdefghijklmnopqrstuvwxyz/);
});

test('CLI refuses to start without an API key and does not leak one', () => {
  const result = spawnSync(process.execPath, ['dist/cli.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NINETWOS_API_KEY: '',
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NINETWOS_API_KEY/);
  assert.doesNotMatch(result.stderr, /ntw_[A-Za-z0-9_-]+/);
});
