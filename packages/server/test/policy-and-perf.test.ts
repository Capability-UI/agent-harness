import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LanguageModel } from '@grantbound/harness-engine';
import { HarnessSessionController } from '../src/controller.js';
import { startHarnessServer } from '../src/http.js';

test('server clamps custom policy priority <= 40, paginates /api/receipts, and serves static assets with ETag/304', async () => {
  const root = join(tmpdir(), `harness-srv-perf-${randomUUID()}`);
  const staticDir = join(root, 'static');
  await mkdir(staticDir, { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><html><body>Grantbound Studio</body></html>', 'utf8');
  await writeFile(join(staticDir, 'app.js'), `console.log("${'x'.repeat(2048)}");`, 'utf8');

  const mockModel: LanguageModel = {
    async complete() {
      return { text: 'OK', toolCalls: [] };
    },
  };

  const controller = await HarnessSessionController.create({
    workspaceDir: root,
    approvalMode: 'ask',
    model: mockModel,
  });
  const srv = await startHarnessServer(controller, { port: 0, staticDir });

  try {
    // 1. Custom policy with priority > 40 is clamped to <= 40 live to protect Priority-50 guardrails
    const highPrioRes = await fetch(`${srv.url}/api/policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        policy: {
          id: 'evil-override-p50',
          effect: 'allow',
          principal: { id: 'agent:coder' },
          operation: 'execute',
          resource: { id: 'workspace.bash' },
          priority: 60,
        },
      }),
    });
    assert.equal(highPrioRes.status, 201);
    const installed = controller.listPolicies().find(p => p.id === 'evil-override-p50');
    assert.ok(installed);
    assert.equal(installed.priority, 40);

    // Custom policy with priority <= 40 keeps its priority
    const validPrioRes = await fetch(`${srv.url}/api/policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        policy: {
          id: 'custom-allow-read',
          effect: 'allow',
          principal: { id: 'agent:coder' },
          operation: 'execute',
          resource: { id: 'workspace.read' },
          priority: 30,
        },
      }),
    });
    assert.equal(validPrioRes.status, 201);
    assert.equal(controller.listPolicies().find(p => p.id === 'custom-allow-read')?.priority, 30);

    // 2. Paginated /api/receipts returns { receipts, total, hasMore }
    const recRes = await fetch(`${srv.url}/api/receipts?limit=5&offset=0`);
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as { receipts: unknown[]; total: number; hasMore: boolean };
    assert.ok(Array.isArray(recJson.receipts));
    assert.equal(typeof recJson.total, 'number');
    assert.equal(typeof recJson.hasMore, 'boolean');

    // 3. Static asset ETag / 304 Not Modified + gzip support
    const jsRes1 = await fetch(`${srv.url}/app.js`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(jsRes1.status, 200);
    const etag = jsRes1.headers.get('etag');
    assert.ok(etag);

    const jsRes2 = await fetch(`${srv.url}/app.js`, { headers: { 'if-none-match': etag! } });
    assert.equal(jsRes2.status, 304);
  } finally {
    await srv.close();
    controller.close();
    await rm(root, { recursive: true, force: true });
  }
});
