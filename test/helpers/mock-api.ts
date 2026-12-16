import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export const TEST_MODEL = 'test-model';
export const TEST_USAGE = {
  prompt_tokens: 11,
  completion_tokens: 7,
  total_tokens: 18,
};

/** Deliberately not 4096/8192/512: proves limits are dynamic. */
export const TEST_CAPABILITIES = {
  version: '1' as const,
  limits: {
    context_window: { profile: 7777, serving: 9999, effective: 7777 },
    max_output_tokens: { profile: 3333, serving: 5555, effective: 3333, recommended: 3333 },
  },
  features: {
    streaming: true,
    cancellation: true,
    execution_lookup: true as boolean | null,
    tool_calls: false,
    reasoning_effort: null,
  },
};

export interface RecordedRequest {
  method: string;
  path: string;
  idempotencyKey?: string;
  authorization?: string;
  body?: string;
}

export type FinalState = 'completed' | 'failed' | 'cancelled' | 'requires_review';

export type Behavior =
  | { kind: 'normal'; content?: string; usage?: typeof TEST_USAGE }
  | { kind: 'http-error'; status: number; body: unknown; headers?: Record<string, string> }
  | {
      kind: 'post-admission-error';
      status: number;
      body: unknown;
      finalState?: FinalState;
      completeAfterMs?: number;
    }
  | { kind: 'rate-limit-then-normal'; failures: number; content?: string }
  | { kind: 'drop-before-headers'; completeAfterMs?: number; content?: string }
  | { kind: 'hang' };

interface StoredOperation {
  key: string;
  canonicalPayload: string;
  requestId: string;
  model: string;
  status: 'processing' | FinalState;
  response?: Record<string, unknown>;
  content: string;
  usage: typeof TEST_USAGE;
  finishReason: string;
  requestCount: number;
  dispatchCount: number;
  completionTimer?: ReturnType<typeof setTimeout>;
}

function canonicalize(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (Array.isArray(input)) return input.map(normalize);
    const record = input as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) out[key] = normalize(record[key]);
    }
    return out;
  };
  return JSON.stringify(normalize(value));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'private, no-store',
    ...headers,
  });
  res.end(payload);
}

export class MockApi {
  readonly requests: RecordedRequest[] = [];
  readonly behaviors = new Map<string, Behavior>();
  modelCapabilities: typeof TEST_CAPABILITIES = TEST_CAPABILITIES;
  /** Null means the discovery projection omits reasoning_efforts entirely. */
  modelReasoningEfforts: string[] | null = null;
  /** Simulates a model/serving outage; durable replay must still work. */
  servingAvailable = true;
  private readonly operations = new Map<string, StoredOperation>();
  private readonly byRequestId = new Map<string, StoredOperation>();
  private readonly rateLimitAttempts = new Map<string, number>();
  private readonly server = createServer((req, res) => {
    void this.handle(req, res).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: { code: 'test_server_error', message: String(error) },
        });
      } else {
        res.destroy();
      }
    });
  });
  private port = 0;

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    for (const op of this.operations.values()) {
      if (op.completionTimer) clearTimeout(op.completionTimer);
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    for (const op of this.operations.values()) {
      if (op.completionTimer) clearTimeout(op.completionTimer);
    }
    this.operations.clear();
    this.byRequestId.clear();
    this.behaviors.clear();
    this.rateLimitAttempts.clear();
    this.requests.length = 0;
    this.modelCapabilities = TEST_CAPABILITIES;
    this.modelReasoningEfforts = null;
    this.servingAvailable = true;
  }

  setBehavior(key: string, behavior: Behavior): void {
    this.behaviors.set(key, behavior);
  }

  operation(key: string) {
    const op = this.operations.get(key);
    return op
      ? {
          requestId: op.requestId,
          status: op.status,
          dispatchCount: op.dispatchCount,
          requestCount: op.requestCount,
        }
      : undefined;
  }

  dispatchCount(key?: string): number {
    if (key) return this.operations.get(key)?.dispatchCount ?? 0;
    return [...this.operations.values()].reduce(
      (sum, op) => sum + op.dispatchCount,
      0,
    );
  }

  private authorized(req: IncomingMessage): boolean {
    return /^Bearer ntw_[A-Za-z0-9_-]+$/.test(String(req.headers.authorization ?? ''));
  }

  private completionFor(op: StoredOperation): Record<string, unknown> {
    return {
      id: op.requestId,
      object: 'chat.completion',
      created: 1_700_000_000,
      model: op.model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: op.content },
          finish_reason: op.finishReason,
        },
      ],
      usage: op.usage,
    };
  }

  private finish(op: StoredOperation, state: FinalState): void {
    if (op.status !== 'processing' && op.status !== 'requires_review') return;
    op.status = state;
    op.response = this.completionFor(op);
  }

  private scheduleCompletion(
    op: StoredOperation,
    delayMs: number,
    state: FinalState,
  ): void {
    op.completionTimer = setTimeout(() => this.finish(op, state), delayMs);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin);
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      ...(req.headers['idempotency-key']
        ? { idempotencyKey: String(req.headers['idempotency-key']) }
        : {}),
      ...(req.headers.authorization
        ? { authorization: String(req.headers.authorization) }
        : {}),
    };
    this.requests.push(recorded);

    if (url.pathname === '/v1/models' && req.method === 'GET') {
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      sendJson(res, 200, {
        object: 'list',
        data: [
          {
            id: TEST_MODEL,
            object: 'model',
            owned_by: 'NineTwo\'s Test',
            capabilities: this.modelCapabilities,
            pricing: {
              currency: 'USD',
              input_per_million_tokens: '1.00',
              output_per_million_tokens: '6.00',
            },
            context_profiles: [
              {
                id: 'standard',
                display_name: 'Standard',
                context_window: 262144,
                max_output_tokens: 3333,
                default: true,
                qualification: 'qualified',
                pricing: {
                  currency: 'USD',
                  input_per_million_tokens: '1.00',
                  output_per_million_tokens: '6.00',
                },
              },
              {
                id: 'extended',
                display_name: 'Extended',
                context_window: 1048576,
                max_output_tokens: 6666,
                default: false,
                qualification: 'qualified',
                pricing: {
                  currency: 'USD',
                  input_per_million_tokens: '2.00',
                  output_per_million_tokens: '8.00',
                },
              },
            ],
            ...(this.modelReasoningEfforts !== null
              ? { reasoning_efforts: this.modelReasoningEfforts }
              : {}),
          },
        ],
      });
      return;
    }

    const requestMatch = /^\/v1\/requests\/([0-9a-f-]{36})$/i.exec(url.pathname);
    if (requestMatch && req.method === 'GET') {
      if (!this.authorized(req)) {
        sendJson(res, 401, { error: { code: 'invalid_key', message: 'Invalid API key.' } });
        return;
      }
      const op = this.byRequestId.get(requestMatch[1] as string);
      if (!op) {
        sendJson(res, 404, { error: { code: 'not_found', message: 'Request not found.' } });
        return;
      }
      const completed = op.status === 'completed';
      sendJson(res, 200, {
        id: op.requestId,
        status: op.status,
        status_detail:
          op.status === 'completed'
            ? 'The request completed.'
            : op.status === 'processing'
              ? 'The request is being processed.'
              : op.status === 'requires_review'
                ? 'The outcome is being verified before billing is finalised.'
                : 'The request reached a terminal state.',
        input_tokens: completed ? op.usage.prompt_tokens : null,
        output_tokens: completed ? op.usage.completion_tokens : null,
        finish_reason: completed ? op.finishReason : null,
        dispatched_at: new Date().toISOString(),
        first_token_at: null,
        completed_at: completed ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
      });
      return;
    }

    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const raw = await readBody(req);
      recorded.body = raw;
      if (!this.authorized(req)) {
        sendJson(res, 401, {
          error: { code: 'invalid_key', message: 'Invalid API key ntw_test_key.' },
        });
        return;
      }
      const key = String(req.headers['idempotency-key'] ?? '');
      if (key.length === 0 || /[\p{Cc}\s]/u.test(key) || key.length > 200) {
        sendJson(res, 400, {
          error: {
            code: 'idempotency_key_required',
            message: 'Supply a valid Idempotency-Key header.',
          },
        });
        return;
      }
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        sendJson(res, 400, { error: { code: 'invalid_json', message: 'Invalid JSON.' } });
        return;
      }
      const canonical = canonicalize(body);
      const existing = this.operations.get(key);
      if (existing) {
        existing.requestCount += 1;
        if (existing.canonicalPayload !== canonical) {
          sendJson(
            res,
            409,
            { error: { code: 'idempotency_conflict', message: 'Same key, different payload.' } },
            { 'X-Request-Id': existing.requestId },
          );
          return;
        }
        if (existing.status === 'processing' || existing.status === 'requires_review') {
          sendJson(
            res,
            409,
            {
              error: {
                code: 'execution_in_progress',
                message: 'This idempotent request is already executing.',
              },
            },
            { 'X-Request-Id': existing.requestId },
          );
          return;
        }
        if (existing.status === 'completed' && existing.response) {
          sendJson(res, 200, existing.response, { 'X-Request-Id': existing.requestId });
          return;
        }
        sendJson(
          res,
          409,
          { error: { code: 'terminal_outcome', message: 'Terminal outcome.' } },
          { 'X-Request-Id': existing.requestId },
        );
        return;
      }

      const behavior = this.behaviors.get(key) ?? { kind: 'normal' };
      if (behavior.kind === 'http-error') {
        sendJson(res, behavior.status, behavior.body, behavior.headers);
        return;
      }
      // Durable replay is resolved above, before serving dependencies. New
      // work is rejected during an outage; completed same-key replay is not.
      if (!this.servingAvailable && behavior.kind !== 'post-admission-error') {
        sendJson(res, 503, {
          error: {
            code: 'model_unavailable',
            message: 'The model is unavailable for new work; durable replay remains available.',
          },
        });
        return;
      }
      if (behavior.kind === 'rate-limit-then-normal') {
        const attempts = (this.rateLimitAttempts.get(key) ?? 0) + 1;
        this.rateLimitAttempts.set(key, attempts);
        if (attempts <= behavior.failures) {
          sendJson(
            res,
            429,
            { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded.' } },
            { 'Retry-After': '0' },
          );
          return;
        }
      }

      const op: StoredOperation = {
        key,
        canonicalPayload: canonical,
        requestId: randomUUID(),
        model: typeof body.model === 'string' ? body.model : '',
        status: 'processing',
        content:
          behavior.kind === 'normal' ||
            behavior.kind === 'rate-limit-then-normal' ||
            behavior.kind === 'drop-before-headers'
            ? (behavior.content ?? 'Mock analysis result.')
            : 'Mock analysis result.',
        usage:
          behavior.kind === 'normal' && behavior.usage
            ? behavior.usage
            : TEST_USAGE,
        finishReason: 'stop',
        requestCount: 1,
        dispatchCount: 1,
      };
      this.operations.set(key, op);
      this.byRequestId.set(op.requestId, op);

      if (behavior.kind === 'post-admission-error') {
        this.scheduleCompletion(op, behavior.completeAfterMs ?? 0, behavior.finalState ?? 'failed');
        sendJson(res, behavior.status, behavior.body, {
          'X-Request-Id': op.requestId,
        });
        return;
      }

      if (behavior.kind === 'drop-before-headers') {
        this.scheduleCompletion(op, behavior.completeAfterMs ?? 25, 'completed');
        req.socket.destroy();
        return;
      }

      if (behavior.kind === 'hang') {
        // Intentionally never respond; callers abort locally.
        return;
      }

      this.finish(op, 'completed');
      sendJson(res, 200, op.response, { 'X-Request-Id': op.requestId });
      return;
    }

    sendJson(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
  }
}
