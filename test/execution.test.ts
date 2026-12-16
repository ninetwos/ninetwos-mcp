import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NinetwosClient } from '@ninetwos-/sdk';
import { createMcpServer } from '../src/server.js';
import { SdkExecutionLayer } from '../src/sdk-layer.js';
import { MAX_SDK_MESSAGE_CHARS } from '../src/constants.js';
import {
  MockApi,
  TEST_CAPABILITIES,
  TEST_MODEL,
  TEST_USAGE,
} from './helpers/mock-api.js';
import { connectMcp, payloadOf } from './helpers/mcp.js';

const API_KEY = 'ntw_test_key';

async function setup(t: {
  after: (fn: () => void | Promise<void>) => void;
}, options: { maxRetries?: number } = {}) {
  const mock = new MockApi();
  await mock.start();
  const sdk = new NinetwosClient({
    apiKey: API_KEY,
    baseUrl: mock.origin,
    retry: { maxRetries: options.maxRetries ?? 0 },
    recovery: {
      mode: 'automatic',
      timeoutMs: 3_000,
      pollIntervalMs: 10,
      maxPollIntervalMs: 50,
    },
  });
  const executor = new SdkExecutionLayer(sdk, [API_KEY]);
  const server = createMcpServer({ executor, secrets: [API_KEY] });
  const client = await connectMcp(server);
  t.after(async () => {
    await client.close();
    await server.close();
    await mock.stop();
  });
  return { mock, sdk, client, executor };
}

function chatPosts(mock: MockApi, key?: string) {
  return mock.requests.filter(
    (request) =>
      request.method === 'POST' &&
      request.path === '/v1/chat/completions' &&
      (key === undefined || request.idempotencyKey === key),
  );
}

test('returns request id, usage, settlement, pricing, and dynamic capabilities', async (t) => {
  const { mock, client } = await setup(t);
  const result = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const value = 1;',
      scope: 'Review this snippet.',
      idempotency_key: 'idem-success',
    },
  });
  assert.notEqual(result.isError, true);
  const payload = payloadOf(result);
  const operation = mock.operation('idem-success');
  assert.ok(operation);
  assert.equal(payload.request_id, operation.requestId);
  assert.deepEqual(payload.usage, TEST_USAGE);
  assert.equal(payload.model, TEST_MODEL);
  assert.equal(payload.finish_reason, 'stop');
  assert.match(String(payload.content), /Mock analysis result/);

  const capabilities = payload.capabilities as typeof TEST_CAPABILITIES;
  assert.equal(capabilities.limits.max_output_tokens.recommended, 3333);
  assert.equal(capabilities.limits.context_window.effective, 7777);

  const idempotency = payload.idempotency as Record<string, unknown>;
  assert.equal(idempotency.key, 'idem-success');
  assert.equal(idempotency.request_id, operation.requestId);
  assert.equal(typeof idempotency.payload_digest, 'string');

  const settlement = payload.settlement as Record<string, unknown>;
  assert.equal(settlement.status, 'completed');
  assert.deepEqual(settlement.usage, TEST_USAGE);
  assert.deepEqual(settlement.pricing, {
    currency: 'USD',
    input_per_million_tokens: '$1.00',
    output_per_million_tokens: '$6.00',
  });
  const charge = settlement.charge as { computed: boolean; note: string };
  assert.equal(charge.computed, false);
  assert.match(charge.note, /does not compute charges/);
  const state = settlement.request_state as Record<string, unknown>;
  assert.equal(state.status, 'completed');
  assert.equal(state.input_tokens, TEST_USAGE.prompt_tokens);
  assert.equal(state.output_tokens, TEST_USAGE.completion_tokens);

  const posts = chatPosts(mock, 'idem-success');
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.model, TEST_MODEL);
  assert.equal(body.max_completion_tokens, 3333);
  assert.equal(body.stream, false);
  assert.deepEqual(
    (body.messages as Array<{ role: string }>).map((message) => message.role),
    ['system', 'user'],
  );
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /4096|8192|512/);
});

test('bounds caller output tokens by dynamic model capabilities', async (t) => {
  const { mock, client } = await setup(t);
  const accepted = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const value = 1;',
      scope: 'Review this snippet.',
      max_output_tokens: 1000,
      idempotency_key: 'idem-budget-ok',
    },
  });
  assert.notEqual(accepted.isError, true);
  const body = JSON.parse(chatPosts(mock, 'idem-budget-ok')[0]?.body ?? '{}') as Record<
    string,
    unknown
  >;
  assert.equal(body.max_completion_tokens, 1000);

  const rejected = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const value = 1;',
      scope: 'Review this snippet.',
      max_output_tokens: 3334,
      idempotency_key: 'idem-budget-bad',
    },
  });
  assert.equal(rejected.isError, true);
  const error = (payloadOf(rejected).error ?? {}) as {
    code?: string;
    details?: { maximum?: number };
  };
  assert.equal(error.code, 'max_output_tokens_exceeded');
  assert.equal(error.details?.maximum, 3333);
  assert.equal(chatPosts(mock, 'idem-budget-bad').length, 0);
});

test('same key + identical input replays; same key + different input conflicts locally', async (t) => {
  const { mock, client } = await setup(t);
  const args = {
    model: TEST_MODEL,
    code: 'const value = 1;',
    scope: 'Review this snippet.',
    idempotency_key: 'idem-replay',
  };
  const first = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  const second = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  assert.notEqual(first.isError, true);
  assert.notEqual(second.isError, true);
  assert.equal(payloadOf(first).request_id, payloadOf(second).request_id);
  assert.equal(mock.dispatchCount('idem-replay'), 1);
  assert.equal(chatPosts(mock, 'idem-replay').length, 2);

  const conflict = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: { ...args, code: 'const value = 2;' },
  });
  assert.equal(conflict.isError, true);
  const error = (payloadOf(conflict).error ?? {}) as {
    code?: string;
    recovery?: { idempotency_key?: string };
  };
  assert.equal(error.code, 'idempotency_conflict');
  assert.equal(error.recovery?.idempotency_key, 'idem-replay');
  assert.equal(mock.dispatchCount('idem-replay'), 1);
});

test('recovers ambiguous post-dispatch outcomes with the same identity', async (t) => {
  const { mock, client } = await setup(t);
  mock.setBehavior('idem-recover', {
    kind: 'post-admission-error',
    status: 503,
    body: {
      error: { code: 'inference_outcome_unknown', message: 'Outcome unknown.' },
    },
    finalState: 'completed',
    completeAfterMs: 30,
  });

  const result = await client.callTool({
    name: 'ninetwos_security_analysis',
    arguments: {
      model: TEST_MODEL,
      artifact: 'resource "x" "y" {}',
      artifact_type: 'infrastructure',
      scope: 'Review this resource.',
      idempotency_key: 'idem-recover',
    },
  });
  assert.notEqual(result.isError, true);
  const payload = payloadOf(result);
  const operation = mock.operation('idem-recover');
  assert.ok(operation);
  assert.equal(payload.request_id, operation.requestId);
  assert.equal(operation.dispatchCount, 1, 'recovery must not dispatch a new operation');
  const posts = chatPosts(mock, 'idem-recover');
  assert.ok(posts.length >= 2, 'recovery uses same-key replay');
  for (const post of posts) {
    assert.equal(post.idempotencyKey, 'idem-recover');
    const body = JSON.parse(post.body ?? '{}') as Record<string, unknown>;
    assert.equal(body.stream, false, 'no blind stream restart');
  }
});

test('recovers a dropped connection without a new idempotency key', async (t) => {
  const { mock, client } = await setup(t);
  mock.setBehavior('idem-drop', {
    kind: 'drop-before-headers',
    completeAfterMs: 30,
    content: 'Recovered after drop.',
  });
  const result = await client.callTool({
    name: 'ninetwos_log_analysis',
    arguments: {
      model: TEST_MODEL,
      logs: '2026-01-01T00:00:00Z event',
      scope: 'Analyze this excerpt.',
      idempotency_key: 'idem-drop',
    },
  });
  assert.notEqual(result.isError, true);
  assert.match(String(payloadOf(result).content), /Recovered after drop/);
  assert.equal(mock.dispatchCount('idem-drop'), 1);
  for (const post of chatPosts(mock, 'idem-drop')) {
    assert.equal(post.idempotencyKey, 'idem-drop');
  }
});

test('surfaces requires_review as typed reconciliation state, not a generic failure', async (t) => {
  const { mock, client } = await setup(t);
  mock.setBehavior('idem-review', {
    kind: 'post-admission-error',
    status: 503,
    body: {
      error: { code: 'inference_outcome_unknown', message: 'Outcome unknown.' },
    },
    finalState: 'requires_review',
    completeAfterMs: 0,
  });
  const result = await client.callTool({
    name: 'ninetwos_config_review',
    arguments: {
      model: TEST_MODEL,
      config: 'key: value',
      config_type: 'yaml',
      scope: 'Review this config.',
      idempotency_key: 'idem-review',
    },
  });
  assert.equal(result.isError, true);
  const error = (payloadOf(result).error ?? {}) as {
    code?: string;
    name?: string;
    request_id?: string;
    ambiguous?: boolean;
    recovery?: {
      idempotency_key?: string;
      request_id?: string;
      last_status?: string;
      retry?: { same_idempotency_key?: boolean; instruction?: string };
    };
  };
  assert.equal(error.code, 'reconciliation_required');
  assert.equal(error.name, 'ReconciliationRequiredError');
  assert.equal(error.ambiguous, true);
  assert.ok(error.request_id);
  assert.equal(error.recovery?.idempotency_key, 'idem-review');
  assert.equal(error.recovery?.request_id, error.request_id);
  assert.equal(error.recovery?.last_status, 'requires_review');
  assert.equal(error.recovery?.retry?.same_idempotency_key, true);
  assert.match(String(error.recovery?.retry?.instruction), /same idempotency_key/);
  assert.equal(mock.dispatchCount('idem-review'), 1);
});

test('maps HTTP errors to typed errors and redacts credentials', async (t) => {
  const { mock, client } = await setup(t);
  mock.setBehavior('idem-401', {
    kind: 'http-error',
    status: 401,
    body: { error: { code: 'invalid_key', message: `Bad key ${API_KEY}` } },
  });
  const unauthorized = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-401',
    },
  });
  assert.equal(unauthorized.isError, true);
  const authError = (payloadOf(unauthorized).error ?? {}) as {
    name?: string;
    code?: string;
    status?: number;
    message?: string;
  };
  assert.equal(authError.name, 'AuthenticationError');
  assert.equal(authError.code, 'invalid_key');
  assert.equal(authError.status, 401);
  assert.doesNotMatch(String(authError.message), /ntw_test_key/);

  mock.setBehavior('idem-402', {
    kind: 'http-error',
    status: 402,
    body: { error: { code: 'insufficient_funds', message: 'Insufficient funds.' } },
  });
  const funds = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-402',
    },
  });
  const fundsError = (payloadOf(funds).error ?? {}) as { code?: string; status?: number };
  assert.equal(fundsError.code, 'insufficient_funds');
  assert.equal(fundsError.status, 402);

  mock.setBehavior('idem-400', {
    kind: 'http-error',
    status: 400,
    body: { error: { code: 'invalid_model', message: 'Unknown model.' } },
    headers: { 'X-Request-Id': '22222222-2222-4222-8222-222222222222' },
  });
  const badRequest = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-400',
    },
  });
  const badRequestError = (payloadOf(badRequest).error ?? {}) as {
    code?: string;
    request_id?: string;
  };
  assert.equal(badRequestError.code, 'invalid_model');
  assert.equal(badRequestError.request_id, '22222222-2222-4222-8222-222222222222');
});

test('retries rate limits with the same key and never substitutes a model', async (t) => {
  const { mock, client } = await setup(t, { maxRetries: 2 });
  mock.setBehavior('idem-429', {
    kind: 'rate-limit-then-normal',
    failures: 1,
    content: 'After rate limit.',
  });
  const result = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-429',
    },
  });
  assert.notEqual(result.isError, true);
  assert.match(String(payloadOf(result).content), /After rate limit/);
  assert.equal(mock.dispatchCount('idem-429'), 1);
  for (const post of chatPosts(mock, 'idem-429')) {
    assert.equal(post.idempotencyKey, 'idem-429');
  }

  const missing = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: 'not-the-test-model',
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-missing-model',
    },
  });
  assert.equal(missing.isError, true);
  const error = (payloadOf(missing).error ?? {}) as { code?: string };
  assert.equal(error.code, 'not_found');
  assert.equal(chatPosts(mock, 'idem-missing-model').length, 0);
});

test('omits request state when execution_lookup is not advertised', async (t) => {
  const { mock, client } = await setup(t);
  mock.modelCapabilities = {
    ...TEST_CAPABILITIES,
    features: { ...TEST_CAPABILITIES.features, execution_lookup: false },
  };
  const result = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'x',
      scope: 'scope',
      idempotency_key: 'idem-no-lookup',
    },
  });
  assert.notEqual(result.isError, true);
  const payload = payloadOf(result);
  const settlement = payload.settlement as Record<string, unknown>;
  assert.equal(settlement.request_state, null);
  assert.match(String(settlement.request_state_note), /execution_lookup/);
  assert.ok((payload.warnings as string[]).length > 0);
});

test('maps SDK strict structural validation failures without network dispatch', async (t) => {
  const { mock, executor } = await setup(t);
  await assert.rejects(
    () =>
      executor.execute({
        tool: 'ninetwos_code_review',
        model: TEST_MODEL,
        systemPrompt: 'system',
        userPrompt: 'x'.repeat(MAX_SDK_MESSAGE_CHARS + 1),
        inputChars: MAX_SDK_MESSAGE_CHARS + 1,
      }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_message_content');
      return true;
    },
  );
  assert.equal(mock.dispatchCount(), 0);
});

test('durable replay survives a serving outage; new work is not dispatched', async (t) => {
  const { mock, client } = await setup(t);
  const args = {
    model: TEST_MODEL,
    code: 'const value = 1;',
    scope: 'Review this snippet.',
    idempotency_key: 'idem-durable-replay',
  };
  const first = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  assert.notEqual(first.isError, true);
  const requestId = payloadOf(first).request_id;

  mock.servingAvailable = false;
  const replay = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  assert.notEqual(replay.isError, true);
  assert.equal(payloadOf(replay).request_id, requestId);
  assert.equal(mock.dispatchCount('idem-durable-replay'), 1);
  for (const post of chatPosts(mock, 'idem-durable-replay')) {
    const body = JSON.parse(post.body ?? '{}') as Record<string, unknown>;
    assert.equal(body.stream, false, 'MCP uses non-streaming JSON completions');
  }

  const fresh = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      ...args,
      code: 'const value = 2;',
      idempotency_key: 'idem-new-during-outage',
    },
  });
  assert.equal(fresh.isError, true);
  const error = (payloadOf(fresh).error ?? {}) as { code?: string };
  assert.equal(error.code, 'model_unavailable');
  assert.equal(mock.dispatchCount('idem-new-during-outage'), 0);
});

test('forwards the selected context profile in the canonical request', async (t) => {
  const { mock, client } = await setup(t);
  const result = await client.callTool({
    name: 'ninetwos_security_analysis',
    arguments: {
      model: TEST_MODEL,
      artifact: 'def handler(): pass',
      artifact_type: 'code',
      scope: 'Review this function only.',
      context_profile: 'extended',
      idempotency_key: 'idem-context-profile',
    },
  });
  assert.notEqual(result.isError, true);
  const posts = chatPosts(mock, 'idem-context-profile');
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.context_profile, 'extended');
  assert.equal(body.model, TEST_MODEL);
});

test('accepts model-specific reasoning sets, including future identifiers', async () => {
  const { resolveReasoningEffort } = await import('../src/reasoning.js');
  const model = {
    id: 'future-model',
    reasoning_efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'future-tier'],
  };
  for (const effort of model.reasoning_efforts) {
    assert.equal(resolveReasoningEffort(model, effort), effort);
  }
  assert.throws(
    () => resolveReasoningEffort({ id: 'unknown-model' }, 'medium'),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'reasoning_capability_unavailable');
      return true;
    },
  );
  assert.throws(
    () => resolveReasoningEffort({ id: 'limited', reasoning_efforts: ['low', 'high'] }, 'max'),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'unsupported_reasoning_effort');
      return true;
    },
  );
});

test('forwards a discovered reasoning effort through the shared execution layer', async (t) => {
  const { mock, client } = await setup(t);
  mock.modelReasoningEfforts = [
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    'future-tier',
  ];
  const result = await client.callTool({
    name: 'ninetwos_security_analysis',
    arguments: {
      model: TEST_MODEL,
      artifact: 'def handler(): pass',
      artifact_type: 'code',
      scope: 'Review this function only.',
      reasoning_effort: 'future-tier',
      idempotency_key: 'idem-reasoning-future',
    },
  });
  assert.notEqual(result.isError, true);
  const posts = chatPosts(mock, 'idem-reasoning-future');
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
  assert.equal(body.reasoning_effort, 'future-tier');
  assert.equal(body.model, TEST_MODEL);
});

test('rejects unsupported and missing reasoning metadata before dispatch', async (t) => {
  const { mock, client } = await setup(t);
  mock.modelReasoningEfforts = ['low', 'high'];
  const unsupported = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const x = 1;',
      scope: 'Review this snippet only.',
      reasoning_effort: 'medium',
      idempotency_key: 'idem-reasoning-unsupported',
    },
  });
  assert.equal(unsupported.isError, true);
  assert.equal(
    ((payloadOf(unsupported).error ?? {}) as { code?: string }).code,
    'unsupported_reasoning_effort',
  );
  assert.equal(chatPosts(mock, 'idem-reasoning-unsupported').length, 0);

  mock.modelReasoningEfforts = null;
  const missing = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const x = 1;',
      scope: 'Review this snippet only.',
      reasoning_effort: 'low',
      idempotency_key: 'idem-reasoning-missing',
    },
  });
  assert.equal(missing.isError, true);
  assert.equal(
    ((payloadOf(missing).error ?? {}) as { code?: string }).code,
    'reasoning_capability_unavailable',
  );
  assert.equal(chatPosts(mock, 'idem-reasoning-missing').length, 0);
});

test('omitting reasoning_effort never fabricates a model default', async (t) => {
  const { mock, client } = await setup(t);
  mock.modelReasoningEfforts = ['low', 'medium', 'high'];
  const result = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: {
      model: TEST_MODEL,
      code: 'const x = 1;',
      scope: 'Review this snippet only.',
      idempotency_key: 'idem-reasoning-omitted',
    },
  });
  assert.notEqual(result.isError, true);
  const posts = chatPosts(mock, 'idem-reasoning-omitted');
  assert.equal(posts.length, 1);
  const body = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
  assert.equal('reasoning_effort' in body, false);
});

test('reasoning effort participates in the idempotent operation identity', async (t) => {
  const { mock, client } = await setup(t);
  mock.modelReasoningEfforts = ['low', 'max', 'future-tier'];
  const args = {
    model: TEST_MODEL,
    code: 'const x = 1;',
    scope: 'Review this snippet only.',
    reasoning_effort: 'future-tier',
    idempotency_key: 'idem-reasoning-identity',
  };
  const first = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  const replay = await client.callTool({ name: 'ninetwos_code_review', arguments: args });
  assert.notEqual(first.isError, true);
  assert.notEqual(replay.isError, true);
  assert.equal(payloadOf(first).request_id, payloadOf(replay).request_id);
  assert.equal(mock.dispatchCount('idem-reasoning-identity'), 1);

  const conflict = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: { ...args, reasoning_effort: 'low' },
  });
  assert.equal(conflict.isError, true);
  assert.equal(
    ((payloadOf(conflict).error ?? {}) as { code?: string }).code,
    'idempotency_conflict',
  );
  assert.equal(mock.dispatchCount('idem-reasoning-identity'), 1);
});
