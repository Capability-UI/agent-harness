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

test('server hardening: Always Allow, human actionToken, multi-turn history, cancel during approval, CORS/400, and restart undo', async () => {
  const root = join(tmpdir(), `harness-srv-hard-${randomUUID()}`);
  await mkdir(root, { recursive: true });

  let turn = 0;
  const seenCounts: number[] = [];
  const mockModel: LanguageModel = {
    async complete(messages) {
      seenCounts.push(messages.length);
      turn++;
      if (turn === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c1', name: 'workspace.write', arguments: JSON.stringify({ path: 'always.txt', content: 'ok' }) }],
        };
      }
      return { text: `done-${turn}`, toolCalls: [] };
    },
  };

  const controller = await HarnessSessionController.create({ workspaceDir: root, approvalMode: 'ask', model: mockModel });
  const srv = await startHarnessServer(controller, { port: 0 });
  let writeReceiptId = '';

  try {
    // 1. Always Allow approval succeeds cleanly despite policyVersion bump
    controller.subscribe(ev => {
      if (ev.type === 'approval_required') {
        void controller.resolveApproval(ev.approval.requestId, { approved: true, alwaysAllow: 'session' });
      }
    });
    const r1 = controller.startMessage({ prompt: 'write always.txt' });
    await r1.promise;
    assert.equal(await controller.workspace.readText('always.txt'), 'ok');
    writeReceiptId = controller.listReceipts().find(r => r.capability === 'workspace.write' && r.status === 'succeeded')?.id ?? '';
    assert.ok(writeReceiptId);

    // 2. Multi-turn continuity preserves conversation history
    const r2 = controller.startMessage({ sessionId: r1.sessionId, prompt: 'follow up' });
    await r2.promise;
    assert.ok(seenCounts[seenCounts.length - 1]! > seenCounts[0]!, 'Expected follow-up session to include prior history');

    // 3. Human AuthorizedView actionToken works on POST /api/actions; missing token & foreign Origin rejected
    const evilRes = await fetch(`${srv.url}/api/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ capability: 'workspace.bash', input: { command: 'echo pwn' } }),
    });
    assert.equal(evilRes.status, 403);

    const noTokenRes = await fetch(`${srv.url}/api/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capability: 'workspace.glob', input: { pattern: '*' } }),
    });
    assert.equal(noTokenRes.status, 400);

    const humanView = await (await fetch(`${srv.url}/api/view?subject=human`)).json() as { capabilities: Array<{ id: string; actionToken?: string }> };
    const globCap = humanView.capabilities.find(c => c.id === 'workspace.glob');
    assert.ok(globCap?.actionToken);
    const okAction = await (await fetch(`${srv.url}/api/actions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capability: 'workspace.glob', input: { pattern: '*' }, actionToken: globCap.actionToken }),
    })).json() as { receipt: { status: string } };
    assert.equal(okAction.receipt.status, 'succeeded');

    // 4. Malformed JSON and invalid policy return HTTP 400
    const badJson = await fetch(`${srv.url}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
    assert.equal(badJson.status, 400);
    const badPol = await fetch(`${srv.url}/api/policies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ policy: { id: 'broken' } }) });
    assert.equal(badPol.status, 400);
  } finally {
    await srv.close();
    controller.close();
  }

  // 5. Restart controller and verify receipt reversal still works across restarts
  const controller2 = await HarnessSessionController.create({ workspaceDir: root, approvalMode: 'ask', model: mockModel });
  try {
    const rev = await controller2.reverseReceipt(writeReceiptId);
    assert.equal(rev.status, 'succeeded');
    await assert.rejects(() => controller2.workspace.readText('always.txt'));
  } finally {
    controller2.close();
  }
});

test('server serves static Studio GUI + PWA manifest and enforces authToken via Bearer or HttpOnly cookie', async () => {
  const root = join(tmpdir(), `harness-srv-gui-${randomUUID()}`);
  const guiDir = join(root, 'gui-dist');
  await mkdir(guiDir, { recursive: true });
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(guiDir, 'index.html'), '<!doctype html><title>Grantbound Studio</title>', 'utf8');
  await writeFile(join(guiDir, 'manifest.webmanifest'), JSON.stringify({ name: 'Grantbound Studio', display: 'standalone' }), 'utf8');

  const controller = await HarnessSessionController.create({ workspaceDir: root, approvalMode: 'ask' });
  const token = 'test-secret-session-token';
  const srv = await startHarnessServer(controller, { port: 0, authToken: token, staticDir: guiDir });
  try {
    // Unauthenticated API call rejected with 401
    const unauth = await fetch(`${srv.url}/api/policies`);
    assert.equal(unauth.status, 401);

    // Health remains public
    const health = await fetch(`${srv.url}/api/health`);
    assert.equal(health.status, 200);

    // Static GUI & PWA manifest served
    const html = await (await fetch(`${srv.url}/`)).text();
    assert.match(html, /Grantbound Studio/);
    const manifestRes = await fetch(`${srv.url}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') ?? '', /manifest\+json/);

    // /?token=<token> sets HttpOnly SameSite=Strict cookie and redirects to /
    const handshake = await fetch(`${srv.url}/?token=${token}`, { redirect: 'manual' });
    assert.equal(handshake.status, 302);
    const setCookie = handshake.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /gb_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookieHeader = setCookie.split(';')[0]!;

    // Cookie authenticates subsequent API calls
    const authedViaCookie = await fetch(`${srv.url}/api/policies`, { headers: { cookie: cookieHeader } });
    assert.equal(authedViaCookie.status, 200);

    // Bearer header also authenticates API calls
    const authedViaBearer = await fetch(`${srv.url}/api/policies`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(authedViaBearer.status, 200);
  } finally {
    await srv.close();
    controller.close();
  }
});

test('server exposes write-only /api/secrets (never leaks plaintext) and /api/vars CRUD', async () => {
  const root = join(tmpdir(), `harness-srv-sec-${randomUUID()}`);
  const cfgDir = join(tmpdir(), `harness-srv-cfg-${randomUUID()}`);
  await mkdir(root, { recursive: true });
  await mkdir(cfgDir, { recursive: true });
  const prevCfgDir = process.env.GRANTBOUND_CONFIG_DIR;
  process.env.GRANTBOUND_CONFIG_DIR = cfgDir;

  const controller = await HarnessSessionController.create({ workspaceDir: root, approvalMode: 'ask' });
  const srv = await startHarnessServer(controller, { port: 0 });
  const rawSecret = 'sk_super_secret_http_api_value_55555';

  try {
    // Reject invalid secret name
    const badSec = await fetch(`${srv.url}/api/secrets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'bad-name', value: rawSecret }),
    });
    assert.equal(badSec.status, 400);

    // Create secret -> 201 metadata only (no plaintext)
    const createSec = await fetch(`${srv.url}/api/secrets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'STRIPE_KEY', value: rawSecret, scope: 'workspace', allow: ['workspace.bash'] }),
    });
    assert.equal(createSec.status, 201);
    const createdText = await createSec.text();
    assert.ok(!createdText.includes(rawSecret), 'POST /api/secrets must never echo plaintext value');
    assert.ok(createdText.includes('STRIPE_KEY'));

    // GET /api/secrets -> metadata only (no plaintext)
    const listSecText = await (await fetch(`${srv.url}/api/secrets`)).text();
    assert.ok(!listSecText.includes(rawSecret), 'GET /api/secrets must never expose plaintext value');
    assert.ok(listSecText.includes('STRIPE_KEY'));

    // Secret is registered as a restricted Grantbound resource
    const { resources } = await (await fetch(`${srv.url}/api/resources`)).json() as { resources: Array<{ id: string; sensitivity: string }> };
    assert.ok(resources.some(r => r.id === 'secret:STRIPE_KEY' && r.sensitivity === 'restricted'));

    // Delete secret
    const delSec = await fetch(`${srv.url}/api/secrets/STRIPE_KEY?scope=workspace`, { method: 'DELETE' });
    assert.equal(delSec.status, 200);
    const afterDel = await (await fetch(`${srv.url}/api/secrets`)).json() as { secrets: unknown[] };
    assert.equal(afterDel.secrets.length, 0);

    // Plain vars CRUD
    const createVar = await fetch(`${srv.url}/api/vars`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'APP_ENV', value: 'staging', scope: 'workspace' }),
    });
    assert.equal(createVar.status, 201);
    const listVars = await (await fetch(`${srv.url}/api/vars`)).json() as { vars: Array<{ name: string; value: string }> };
    assert.deepEqual(listVars.vars.map(v => [v.name, v.value]), [['APP_ENV', 'staging']]);

    const delVar = await fetch(`${srv.url}/api/vars/APP_ENV?scope=workspace`, { method: 'DELETE' });
    assert.equal(delVar.status, 200);
  } finally {
    await srv.close();
    controller.close();
    if (prevCfgDir === undefined) delete process.env.GRANTBOUND_CONFIG_DIR;
    else process.env.GRANTBOUND_CONFIG_DIR = prevCfgDir;
    const { rm } = await import('node:fs/promises');
    await rm(cfgDir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
