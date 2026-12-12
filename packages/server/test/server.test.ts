import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LanguageModel } from '@grantbound/harness-engine';
import { HarnessSessionController } from '../src/controller.js';
import { startHarnessServer } from '../src/http.js';

test('headless server handles AuthorizedView, approval pause/resume, receipt undo, mode switch, and MCP', async () => {
  const root = join(tmpdir(), `harness-srv-${randomUUID()}`);
  await mkdir(root, { recursive: true });

  let calls = 0;
  const mockModel: LanguageModel = {
    async complete() {
      calls++;
      if (calls === 1) {
        return {
          text: 'Writing demo.txt...',
          toolCalls: [{ id: 'c1', name: 'workspace.write', arguments: JSON.stringify({ path: 'demo.txt', content: 'hello grantbound' }) }],
        };
      }
      return { text: 'Done!', toolCalls: [] };
    },
  };

  const controller = await HarnessSessionController.create({
    workspaceDir: root,
    approvalMode: 'ask',
    model: mockModel,
  });
  const srv = await startHarnessServer(controller, { port: 0 });

  try {
    // 1. Health & AuthorizedView
    const health = await (await fetch(`${srv.url}/api/health`)).json() as { ok: boolean; mode: string };
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'ask');

    const view = await (await fetch(`${srv.url}/api/view`)).json() as { capabilities: Array<{ id: string }> };
    assert.ok(view.capabilities.some(c => c.id === 'workspace.write'));

    // 2. Start session -> pauses on approval_required -> approve via HTTP -> finishes
    const approvalPromise = new Promise<string>(resolve => {
      const unsub = controller.subscribe(ev => {
        if (ev.type === 'approval_required') {
          unsub();
          resolve(ev.approval.requestId);
        }
      });
    });
    const finishPromise = new Promise<void>(resolve => {
      const unsub = controller.subscribe(ev => {
        if (ev.type === 'run_finished') {
          unsub();
          resolve();
        }
      });
    });

    const startRes = await fetch(`${srv.url}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'create demo.txt' }),
    });
    assert.equal(startRes.status, 202);

    const requestId = await approvalPromise;
    const approveRes = await fetch(`${srv.url}/api/approvals/${requestId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approved: true }),
    });
    assert.equal(approveRes.status, 200);
    await finishPromise;

    assert.equal(await controller.workspace.readText('demo.txt'), 'hello grantbound');

    // 3. Receipts + Reverse (Undo)
    const { receipts } = await (await fetch(`${srv.url}/api/receipts`)).json() as { receipts: Array<{ id: string; capability: string; status: string }> };
    const writeReceipt = receipts.find(r => r.capability === 'workspace.write' && r.status === 'succeeded');
    assert.ok(writeReceipt);

    const revRes = await (await fetch(`${srv.url}/api/receipts/${writeReceipt.id}/reverse`, { method: 'POST' })).json() as { receipt: { status: string } };
    assert.equal(revRes.receipt.status, 'succeeded');
    await assert.rejects(() => controller.workspace.readText('demo.txt'));

    // 4. Switch approval mode to turbo
    const modeRes = await (await fetch(`${srv.url}/api/policies/mode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'turbo' }),
    })).json() as { mode: string };
    assert.equal(modeRes.mode, 'turbo');

    // 5. MCP JSON-RPC tools/list
    const mcpRes = await (await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })).json() as { result: { tools: Array<{ name: string }> } };
    assert.ok(mcpRes.result.tools.some(t => t.name === 'workspace.read'));
  } finally {
    await srv.close();
    controller.close();
  }
});
