#!/usr/bin/env node
/**
 * Build, pack, and clean-install test.
 *
 * Installs the packed MCP tarball together with the locally packed SDK
 * tarball, then exercises the installed artifact over an in-memory MCP
 * transport. The SDK is supplied from the exact source or tarball selected
 * by the caller so the installed artifact is tested in isolation.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'ninetwos-mcp-pack-'));
const installDir = join(temp, 'consumer');
mkdirSync(installDir);

function run(command, args, cwd = root) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function findSdkTarball() {
  const explicit = process.env.NINETWOS_SDK_TARBALL ?? process.argv[2];
  if (explicit) return explicit;
  const cache = join(root, '.ninetwos-mcp');
  if (existsSync(cache)) {
    const candidates = readdirSync(cache).filter((name) =>
      /^ninetwos--sdk-.*\.tgz$/.test(name),
    );
    if (candidates.length === 1) return join(cache, candidates[0]);
  }
  throw new Error(
    'Provide NINETWOS_SDK_TARBALL or run `npm run link:sdk` so .ninetwos-mcp contains exactly one SDK tarball.',
  );
}

try {
  const sdkTarball = findSdkTarball();
  run('npm', ['run', 'build']);
  const packOutput = run('npm', ['pack', '--json', '--pack-destination', temp]);
  const [pack] = JSON.parse(packOutput);
  assert.ok(pack.filename.endsWith('.tgz'));
  assert.equal(pack.filename, 'ninetwos--mcp-0.1.0.tgz');
  const files = pack.files.map((file) => file.path);
  for (const required of [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/cli.js',
    'package.json',
    'README.md',
    'DISCLOSURE',
    'LICENSE',
  ]) {
    assert.ok(files.includes(required), `package must include ${required}`);
  }
  for (const forbidden of ['src/', 'test/', 'test-built/', 'scripts/', '.github/', '.env']) {
    assert.ok(
      !files.some((file) => file.startsWith(forbidden)),
      `package must not include ${forbidden}`,
    );
  }

  const mcpTarball = join(temp, pack.filename);
  const manifest = run('tar', ['-xOf', mcpTarball, 'package/package.json']);
  assert.doesNotMatch(manifest, /ghp_[A-Za-z0-9]+/);
  assert.doesNotMatch(manifest, /ntw_[A-Za-z0-9_-]+/);
  const packedPkg = JSON.parse(manifest);
  assert.equal(packedPkg.name, '@ninetwos-/mcp');
  assert.equal(packedPkg.license, 'MIT');
  assert.deepEqual(packedPkg.contentPolicy, { class: 'dual-use' });
  assert.equal(packedPkg.dependencies['@ninetwos-/sdk'], '0.1.0');
  assert.equal(packedPkg.bin['ninetwos-mcp'], './dist/cli.js');
  const mcpCli = pack.files.find((file) => file.path === 'dist/cli.js');
  if (process.platform !== 'win32') {
    assert.ok(mcpCli && (mcpCli.mode & 0o111) !== 0, 'MCP bin must be executable in the tarball');
  }

  writeFileSync(
    join(installDir, 'package.json'),
    JSON.stringify({ name: 'mcp-consumer', private: true, type: 'module' }, null, 2),
  );
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      sdkTarball,
      mcpTarball,
    ],
    installDir,
  );

  const installedPkg = JSON.parse(
    readFileSync(join(installDir, 'node_modules', '@ninetwos-', 'mcp', 'package.json'), 'utf8'),
  );
  assert.equal(installedPkg.version, '0.1.0');
  assert.equal(installedPkg.type, 'module');
  assert.equal(installedPkg.dependencies['@ninetwos-/sdk'], '0.1.0');
  const installedSdk = JSON.parse(
    readFileSync(join(installDir, 'node_modules', '@ninetwos-', 'sdk', 'package.json'), 'utf8'),
  );
  assert.equal(installedSdk.version, '0.1.0');

  const smoke = `
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, TOOL_NAMES, MAX_ARTIFACT_CHARS } from '@ninetwos-/mcp';

const calls = [];
const server = createMcpServer({
  executor: {
    async execute(spec) {
      calls.push(spec);
      return {
        tool: spec.tool,
        request_id: '11111111-1111-4111-8111-111111111111',
        model: spec.model,
        content: 'installed result',
        finish_reason: 'stop',
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        capabilities: { version: '1', limits: {}, features: {} },
        pricing: null,
        idempotency: { key: spec.idempotencyKey ?? 'generated', operation_id: 'op', payload_digest: 'digest', request_id: '11111111-1111-4111-8111-111111111111' },
        settlement: { status: 'completed', request_id: '11111111-1111-4111-8111-111111111111', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, pricing: null, charge: { computed: false, note: 'test' }, request_state: null },
        warnings: [],
      };
    },
  },
});
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'pack-test', version: '1.0.0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
try {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
  const ok = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: { model: 'test-model', code: 'const x = 1;', scope: 'pack test' },
  });
  assert.notEqual(ok.isError, true);
  assert.equal(ok.structuredContent.content, 'installed result');
  assert.equal(calls.length, 1);
  const bad = await client.callTool({
    name: 'ninetwos_code_review',
    arguments: { model: 'test-model', code: 'a'.repeat(MAX_ARTIFACT_CHARS + 1), scope: 'pack test' },
  });
  assert.equal(bad.isError, true);
  console.log('Installed MCP artifact smoke test passed.');
} finally {
  await client.close();
  await server.close();
}
`;
  writeFileSync(join(installDir, 'smoke.mjs'), smoke);
  process.stdout.write(run(process.execPath, ['smoke.mjs'], installDir));

  const cli = spawnSync(
    process.execPath,
    [join(installDir, 'node_modules', '@ninetwos-', 'mcp', 'dist', 'cli.js')],
    {
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NINETWOS_API_KEY: '' },
      encoding: 'utf8',
    },
  );
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /NINETWOS_API_KEY/);
  assert.doesNotMatch(cli.stderr, /ntw_[A-Za-z0-9_-]+/);

  console.log(
    `Pack/install verification passed (${files.length} packaged files, clean install, stdio CLI guard).`,
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}