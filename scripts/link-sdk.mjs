#!/usr/bin/env node
/**
 * Development-only SDK linker.
 *
 * The SDK is installed from a verified tarball. This script:
 *   1. installs this package's registry dependencies without resolving
 *      @ninetwos-/sdk from npm;
 *   2. extracts a locally packed @ninetwos-/sdk tarball into node_modules;
 *   3. copies the tarball into .ninetwos-mcp/ for pack/clean-install tests.
 *
 * It never writes machine-specific paths into package.json or package-lock.
 *
 * Usage:
 *   NINETWOS_SDK_TARBALL=/path/to/ninetwos--sdk-0.1.0.tgz npm run link:sdk
 *   npm run link:sdk -- /path/to/ninetwos--sdk-0.1.0.tgz
 */
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  SDK_BRANCH,
  SDK_COMMIT,
  SDK_REPOSITORY,
  SDK_VERSION,
} from './sdk-source.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tarball = process.env.NINETWOS_SDK_TARBALL ?? process.argv[2];
if (!tarball) {
  console.error(
    'Set NINETWOS_SDK_TARBALL or pass the @ninetwos-/sdk tarball path. Build it from ninetwos-node with `npm run build && npm pack`.',
  );
  process.exit(1);
}

const packageJsonPath = join(root, 'package.json');
const originalPackageJson = readFileSync(packageJsonPath, 'utf8');
const pkg = JSON.parse(originalPackageJson);
const expectedVersion = pkg.dependencies?.['@ninetwos-/sdk'];
if (!expectedVersion) {
  console.error('package.json must declare the intended @ninetwos-/sdk dependency.');
  process.exit(1);
}
if (expectedVersion !== SDK_VERSION) {
  console.error(
    `package.json @ninetwos-/sdk ${expectedVersion} does not match the qualified SDK pin ${SDK_VERSION} (${SDK_REPOSITORY}@${SDK_COMMIT}).`,
  );
  process.exit(1);
}

const devPkg = {
  ...pkg,
  dependencies: { ...pkg.dependencies },
};
delete devPkg.dependencies['@ninetwos-/sdk'];

try {
  writeFileSync(packageJsonPath, `${JSON.stringify(devPkg, null, 2)}\n`);
  execFileSync(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
    ],
    { cwd: root, stdio: 'inherit' },
  );
} finally {
  writeFileSync(packageJsonPath, originalPackageJson);
}

const temp = mkdtempSync(join(tmpdir(), 'ninetwos-mcp-sdk-link-'));
try {
  execFileSync('tar', ['-xzf', tarball, '-C', temp]);
  const unpacked = join(temp, 'package');
  const sdkPkg = JSON.parse(readFileSync(join(unpacked, 'package.json'), 'utf8'));
  if (sdkPkg.name !== '@ninetwos-/sdk') {
    throw new Error(`Expected @ninetwos-/sdk tarball, received ${sdkPkg.name}.`);
  }
  if (sdkPkg.version !== expectedVersion) {
    throw new Error(
      `SDK tarball version ${sdkPkg.version} does not match package.json dependency ${expectedVersion}.`,
    );
  }
  console.log(
    `Qualified SDK source: ${SDK_REPOSITORY}@${SDK_COMMIT} (${SDK_BRANCH}).`,
  );
  const destination = join(root, 'node_modules', '@ninetwos-', 'sdk');
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(unpacked, destination, { recursive: true });

  const cacheDir = join(root, '.ninetwos-mcp');
  mkdirSync(cacheDir, { recursive: true });
  copyFileSync(tarball, join(cacheDir, basename(tarball)));
  console.log(`Linked @ninetwos-/sdk@${sdkPkg.version} from ${basename(tarball)}.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}