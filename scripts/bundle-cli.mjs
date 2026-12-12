#!/usr/bin/env node
/**
 * Bundles the entire Grantbound CLI (src/bin.ts + engine + server + tui + @grantbound/core)
 * into a single self-contained file under dist/bundle/ alongside the built Studio GUI assets.
 * Output can be published directly to npm as a zero-workspace CLI or compiled into a Node 22 SEA binary.
 */
import { cp, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'dist', 'bundle');
const entry = resolve(root, 'dist', 'src', 'bin.js');

if (!existsSync(entry)) {
  console.error('Missing dist/src/bin.js — run `npm run build:all` first.');
  process.exit(1);
}

let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  console.error('esbuild not found. Install devDependencies (`npm install`) first.');
  process.exit(1);
}

await mkdir(outDir, { recursive: true });

// 1. Standalone ESM bundle (supports ink/yoga-layout top-level await & Node 22+ SEA)
const esmOut = resolve(outDir, 'grantbound.mjs');
const stubDevtoolsPlugin = {
  name: 'stub-react-devtools',
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: 'react-devtools-core',
      namespace: 'stub-devtools',
    }));
    build.onLoad({ filter: /.*/, namespace: 'stub-devtools' }, () => ({
      contents: 'export default { connectToDevTools() {} };',
      loader: 'js',
    }));
  },
};

await esbuild.build({
  entryPoints: [entry],
  outfile: esmOut,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['node:*'],
  plugins: [stubDevtoolsPlugin],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  banner: {
    js: 'import { createRequire as __gbCreateRequire } from "node:module";\nconst require = __gbCreateRequire(import.meta.url);\n',
  },
  logLevel: 'info',
});
await chmod(esmOut, 0o755);

// 2. Copy built Studio GUI bundle next to the bundled CLI so `grantbound ui` / `serve` finds it
const guiDist = resolve(root, 'packages', 'gui', 'dist');
const bundleGuiDir = resolve(outDir, 'gui');
if (existsSync(guiDist)) {
  await cp(guiDist, bundleGuiDir, { recursive: true, force: true });
}

console.log(`Bundled CLI ready:\n  CLI: ${esmOut}\n  GUI: ${existsSync(bundleGuiDir) ? bundleGuiDir : '(not built)'}`);
