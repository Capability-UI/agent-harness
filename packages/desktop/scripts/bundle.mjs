#!/usr/bin/env node
/**
 * Bundles Grantbound Studio Desktop's Electron main process (ESM) and sandboxed preload (CJS)
 * so the packaged .dmg / .exe / .AppImage / .deb requires zero runtime workspace symlinks.
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkgDir = resolve(import.meta.dirname, '..');
const outDir = resolve(pkgDir, 'dist');

let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  console.error('esbuild not found. Run `npm install` from the repo root first.');
  process.exit(1);
}

await mkdir(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [resolve(pkgDir, 'src', 'main.ts')],
  outfile: resolve(outDir, 'main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['electron', 'node:*'],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  banner: {
    js: 'import { createRequire as __gbCreateRequire } from "node:module";\nconst require = __gbCreateRequire(import.meta.url);\n',
  },
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [resolve(pkgDir, 'src', 'preload.ts')],
  outfile: resolve(outDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron', 'node:*'],
  logLevel: 'info',
});
