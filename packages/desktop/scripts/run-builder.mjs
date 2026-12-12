#!/usr/bin/env node
/**
 * Invokes electron-builder with explicit electronVersion resolved from the workspace root
 * (avoids hoisted node_modules detection failures) and --publish never.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pkgDir = resolve(import.meta.dirname, '..');

let electronVersion;
try {
  electronVersion = require('electron/package.json').version;
} catch {
  console.error(
    'Electron is not installed. Run:\n  npm install --no-save -w @grantbound/harness-desktop electron@^35.0.0 electron-builder@^25.1.8',
  );
  process.exit(1);
}

let builderBin;
try {
  const builderPkgPath = require.resolve('electron-builder/package.json');
  const builderPkg = require(builderPkgPath);
  const relBin = typeof builderPkg.bin === 'string' ? builderPkg.bin : builderPkg.bin['electron-builder'];
  builderBin = resolve(dirname(builderPkgPath), relBin);
} catch {
  console.error(
    'electron-builder is not installed. Run:\n  npm install --no-save -w @grantbound/harness-desktop electron@^35.0.0 electron-builder@^25.1.8',
  );
  process.exit(1);
}

const extraArgs = process.argv.slice(2);
const args = [
  builderBin,
  '--publish',
  'never',
  `-c.electronVersion=${electronVersion}`,
  ...extraArgs,
];

const res = spawnSync(process.execPath, args, {
  cwd: pkgDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'false',
  },
});

process.exit(res.status ?? 1);
