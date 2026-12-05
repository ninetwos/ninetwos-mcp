#!/usr/bin/env node
/**
 * Verify the runtime dependency allowlist, the SDK's zero-dependency contract,
 * and permissive licenses for every installed package.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const allowedRuntime = new Set([
  '@modelcontextprotocol/sdk',
  '@ninetwos-/sdk',
  'zod',
]);
const allowedLicenses = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
  'Python-2.0.1',
]);

function licenseAllowed(license) {
  const normalized = license.trim().replace(/^\(/, '').replace(/\)$/, '');
  if (allowedLicenses.has(normalized)) return true;
  if (normalized.includes(' OR ')) {
    return normalized.split(' OR ').some((part) => licenseAllowed(part));
  }
  if (normalized.includes(' AND ')) {
    return normalized.split(' AND ').every((part) => licenseAllowed(part));
  }
  return false;
}

function licenseOf(entry) {
  if (typeof entry.license === 'string') return entry.license;
  if (entry.license && typeof entry.license.type === 'string') return entry.license.type;
  if (Array.isArray(entry.licenses)) {
    return entry.licenses
      .map((item) => (typeof item === 'string' ? item : item?.type))
      .filter(Boolean)
      .join(' OR ');
  }
  return undefined;
}

const failures = [];
const runtimeDeps = Object.keys(pkg.dependencies ?? {}).sort();
for (const dep of runtimeDeps) {
  if (!allowedRuntime.has(dep)) failures.push(`unexpected runtime dependency: ${dep}`);
}
for (const dep of allowedRuntime) {
  if (!runtimeDeps.includes(dep)) failures.push(`missing runtime dependency: ${dep}`);
}
if (pkg.dependencies['@ninetwos-/sdk'] !== '0.1.0-pre.0') {
  failures.push('package.json must declare @ninetwos-/sdk 0.1.0-pre.0 for release');
}

const sdkPkgPath = join(root, 'node_modules', '@ninetwos-', 'sdk', 'package.json');
if (!existsSync(sdkPkgPath)) {
  failures.push('@ninetwos-/sdk is not installed; run npm run link:sdk first');
} else {
  const sdkPkg = JSON.parse(readFileSync(sdkPkgPath, 'utf8'));
  if (sdkPkg.version !== pkg.dependencies['@ninetwos-/sdk']) {
    failures.push(
      `installed SDK ${sdkPkg.version} != declared ${pkg.dependencies['@ninetwos-/sdk']}`,
    );
  }
  const sdkDeps = Object.keys(sdkPkg.dependencies ?? {});
  if (sdkDeps.length > 0) {
    failures.push(`@ninetwos-/sdk must have zero runtime dependencies: ${sdkDeps.join(', ')}`);
  }
}

let checked = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.name.startsWith('@')) {
      walk(path);
      continue;
    }
    const packagePath = join(path, 'package.json');
    if (existsSync(packagePath)) {
      const installed = JSON.parse(readFileSync(packagePath, 'utf8'));
      checked += 1;
      const license = licenseOf(installed);
      if (!license) {
        failures.push(`${installed.name}@${installed.version} has no declared license`);
      } else if (!licenseAllowed(license)) {
        failures.push(`${installed.name}@${installed.version} has unapproved license ${license}`);
      }
    }
    const nested = join(path, 'node_modules');
    if (existsSync(nested)) walk(nested);
  }
}
walk(join(root, 'node_modules'));

if (failures.length > 0) {
  console.error('Dependency verification failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `Dependency verification passed: ${runtimeDeps.length} allowlisted runtime dependencies, ${checked} installed packages with approved licenses, SDK has zero runtime dependencies.`,
);
