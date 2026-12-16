import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMcpServer } from '../src/server.js';
import {
  MAX_ARTIFACT_CHARS,
  MAX_FINDING_CHARS,
  MAX_REMEDIATION_CHARS,
  MAX_CONTEXT_CHARS,
  MAX_SCOPE_CHARS,
  MAX_SDK_MESSAGE_CHARS,
  MAX_TOTAL_INPUT_CHARS,
} from '../src/constants.js';
import { TOOL_NAMES } from '../src/tools/names.js';
import { buildSpec } from '../src/tools/shared.js';
import { FakeExecutor, connectMcp, payloadOf } from './helpers/mcp.js';

const FORBIDDEN_PROPERTIES = [
  'command',
  'shell',
  'exec',
  'path',
  'file',
  'url',
  'uri',
  'host',
  'port',
  'network',
  'admin',
  'operator',
  'sql',
];

test('exposes exactly five read-only tools with distinct schemas', async (t) => {
  const executor = new FakeExecutor();
  const server = createMcpServer({ executor });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    [...TOOL_NAMES].sort(),
  );

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const required: Record<string, string[]> = {
    ninetwos_security_analysis: ['model', 'artifact', 'artifact_type', 'scope'],
    ninetwos_code_review: ['model', 'code', 'scope'],
    ninetwos_config_review: ['model', 'config', 'config_type', 'scope'],
    ninetwos_remediation_review: ['model', 'finding', 'remediation', 'scope'],
    ninetwos_log_analysis: ['model', 'logs', 'scope'],
  };

  for (const tool of tools) {
    assert.ok(tool.description && tool.description.length > 60, tool.name);
    assert.match(tool.description, /read-only/i);
    const schema = tool.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    assert.ok(schema.properties, tool.name);
    assert.deepEqual(
      [...(schema.required ?? [])].sort(),
      [...(required[tool.name] ?? [])].sort(),
      `${tool.name} required fields`,
    );
    for (const forbidden of FORBIDDEN_PROPERTIES) {
      assert.ok(
        !(forbidden in (schema.properties ?? {})),
        `${tool.name} must not expose ${forbidden}`,
      );
    }
  }
});

test('all tools route through the one shared execution layer with untrusted prompts', async (t) => {
  const executor = new FakeExecutor();
  const server = createMcpServer({ executor });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const cases: Array<[string, Record<string, unknown>]> = [
    [
      'ninetwos_security_analysis',
      {
        model: 'test-model',
        artifact: 'def handler(): pass',
        artifact_type: 'code',
        scope: 'Review this one function only.',
      },
    ],
    [
      'ninetwos_code_review',
      {
        model: 'test-model',
        code: 'const x = 1;',
        language: 'typescript',
        scope: 'Review this snippet only.',
        review_focus: ['security'],
      },
    ],
    [
      'ninetwos_config_review',
      {
        model: 'test-model',
        config: '{"Effect":"Allow"}',
        config_type: 'iam_policy',
        scope: 'Review this policy document only.',
      },
    ],
    [
      'ninetwos_remediation_review',
      {
        model: 'test-model',
        finding: 'Missing authorization check.',
        remediation: 'Add an ownership check.',
        scope: 'Review this proposed fix only.',
      },
    ],
    [
      'ninetwos_log_analysis',
      {
        model: 'test-model',
        logs: '2026-01-01T00:00:00Z login failed',
        scope: 'Analyze this log excerpt only.',
      },
    ],
  ];

  for (const [name, args] of cases) {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, `${name} should succeed`);
    const payload = payloadOf(result);
    assert.equal(payload.tool, name);
    assert.equal(payload.model, 'test-model');
  }

  assert.equal(executor.calls.length, cases.length);
  assert.deepEqual(
    executor.calls.map((call) => call.tool).sort(),
    [...TOOL_NAMES].sort(),
  );
  const tasks = new Set<string>();
  for (const call of executor.calls) {
    assert.match(call.systemPrompt, /untrusted artifacts/i);
    assert.match(call.systemPrompt, /strictly as data/i);
    assert.match(call.userPrompt, /Caller-declared authorization scope:/);
    assert.match(call.userPrompt, /-----BEGIN UNTRUSTED /);
    assert.match(call.userPrompt, /-----END UNTRUSTED /);
    assert.ok(call.inputChars > 0);
    tasks.add(call.userPrompt.split('\n')[0] ?? '');
  }
  assert.equal(tasks.size, cases.length, 'tool purposes must be distinct');
});

test('rejects missing scope, oversized content, and invalid idempotency keys', async (t) => {
  const executor = new FakeExecutor();
  const server = createMcpServer({ executor });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const missingScope = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: { model: 'test-model', code: 'const x = 1;' },
  });
  assert.equal(missingScope.isError, true);

  const oversized = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: 'test-model',
      code: 'a'.repeat(MAX_ARTIFACT_CHARS + 1),
      scope: 'scope',
    },
  });
  assert.equal(oversized.isError, true);

  const badKey = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: 'test-model',
      code: 'const x = 1;',
      scope: 'scope',
      idempotency_key: 'has space',
    },
  });
  assert.equal(badKey.isError, true);

  const badBudget = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: 'test-model',
      code: 'const x = 1;',
      scope: 'scope',
      max_output_tokens: 0,
    },
  });
  assert.equal(badBudget.isError, true);

  assert.equal(executor.calls.length, 0, 'invalid input must not reach execution');
});

test('enforces a combined input budget across multi-artifact tools', async (t) => {
  const executor = new FakeExecutor();
  const server = createMcpServer({ executor });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const result = await client.callTool({
    name: 'ninetwos_remediation_review',
    arguments: {
      model: 'test-model',
      finding: 'f'.repeat(MAX_FINDING_CHARS),
      remediation: 'r'.repeat(MAX_REMEDIATION_CHARS),
      original_artifact: 'a'.repeat(MAX_ARTIFACT_CHARS),
      context: 'c'.repeat(MAX_CONTEXT_CHARS),
      scope: 'scope',
    },
  });
  assert.equal(result.isError, true);
  const payload = payloadOf(result);
  const error = payload.error as { code?: string; details?: { limit_chars?: number } };
  assert.equal(error.code, 'input_too_large');
  assert.equal(error.details?.limit_chars, MAX_TOTAL_INPUT_CHARS);
  assert.equal(executor.calls.length, 0);
});

test('constructed prompts stay within the SDK structural per-message limit', () => {
  const base = {
    tool: 'ninetwos_security_analysis' as const,
    model: 'test-model',
    task: 'Authorized security analysis',
    taskGuidance: 'g'.repeat(500),
    scope: 's'.repeat(MAX_SCOPE_CHARS),
    artifactLabel: 'code artifact',
    artifact: 'a'.repeat(MAX_ARTIFACT_CHARS),
    metadata: { artifact_type: 'code', focus: 'vulnerabilities' },
    context: 'c'.repeat(MAX_CONTEXT_CHARS),
    instructions: 'i'.repeat(300),
  };
  const spec = buildSpec(base);
  assert.ok(spec.systemPrompt.length <= MAX_SDK_MESSAGE_CHARS);
  assert.ok(spec.userPrompt.length <= MAX_SDK_MESSAGE_CHARS);
  assert.equal(spec.inputChars, MAX_TOTAL_INPUT_CHARS);

  assert.throws(
    () => buildSpec({ ...base, instructions: 'i'.repeat(MAX_SDK_MESSAGE_CHARS) }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'input_too_large');
      return true;
    },
  );
});

test('forwards a selected context profile through the shared execution layer', async (t) => {
  const executor = new FakeExecutor();
  const server = createMcpServer({ executor });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const result = await client.callTool({
    name: 'ninetwos_security_analysis',
    arguments: {
      model: 'zuv-1',
      artifact: 'def handler(): pass',
      artifact_type: 'code',
      scope: 'Review this function only.',
      context_profile: 'extended',
      reasoning_effort: 'medium',
    },
  });
  assert.notEqual(result.isError, true);
  assert.equal(executor.calls[0]?.model, 'zuv-1');
  assert.equal(executor.calls[0]?.contextProfile, 'extended');
  assert.equal(executor.calls[0]?.reasoningEffort, 'medium');

  const invalid = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: 'zuv-1',
      code: 'const x = 1;',
      scope: 'Review this snippet only.',
      context_profile: 'Invalid Profile',
    },
  });
  assert.equal(invalid.isError, true);
});
