#!/usr/bin/env node
/**
 * Compiles dist/bundle/grantbound.cjs into a zero-dependency native executable
 * using Node.js >= 22 Single Executable Applications (SEA) + postject.
 */
import { spawnSync } from 'node:child_process';
import { copyFile, chmod, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const bundleFile = resolve(root, 'dist', 'bundle', 'grantbound.mjs');
if (!existsSync(bundleFile)) {
  console.error('Missing dist/bundle/grantbound.mjs — run `npm run build:all && npm run bundle:cli` first.');
  process.exit(1);
}

const seaDir = resolve(root, 'dist', 'sea');
await mkdir(seaDir, { recursive: true });

const seaConfigPath = resolve(seaDir, 'sea-config.json');
const blobPath = resolve(seaDir, 'sea-prep.blob');
const binName = process.platform === 'win32' ? 'grantbound.exe' : 'grantbound';
const outBin = resolve(seaDir, binName);

await writeFile(
  seaConfigPath,
  `${JSON.stringify({
    main: bundleFile,
    mainFormat: 'module',
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
  }, null, 2)}\n`,
  'utf8',
);

const prep = spawnSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });
if (prep.status !== 0) process.exit(prep.status ?? 1);

await copyFile(process.execPath, outBin);
if (process.platform === 'darwin') {
  spawnSync('codesign', ['--remove-signature', outBin], { stdio: 'inherit' });
}

const postjectArgs = [
  'postject',
  outBin,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : []),
];
const inject = spawnSync('npx', ['--yes', ...postjectArgs], { stdio: 'inherit' });
if (inject.status !== 0) {
  console.error('postject injection failed. Install postject (`npm i -g postject`) and re-run.');
  process.exit(inject.status ?? 1);
}

if (process.platform === 'darwin') {
  spawnSync('codesign', ['--sign', '-', outBin], { stdio: 'inherit' });
}
if (process.platform !== 'win32') {
  await chmod(outBin, 0o755);
}

console.log(`Built standalone SEA binary: ${outBin}`);
